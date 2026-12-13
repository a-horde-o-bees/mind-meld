import * as Y from 'yjs'

/**
 * Making a change in a document and taking it back before it is seen.
 *
 * Until a transaction ends nothing of it has left the document: no observer
 * has been told of it, no update encoded, and what it deleted still holds its
 * content, which Yjs drops only as the transaction ends. So a change made in
 * one transaction can be taken back inside it, exactly: every struct it wrote
 * is unlinked and dropped, everything it deleted is marked live again, and
 * the transaction is left with nothing to report. It then ends as one that
 * changed nothing: the state vector is as it was, no update is emitted, no
 * observer fires, and the document holds and encodes byte for byte what it
 * did. Whatever listens to the document's transactions hears one that wrote
 * and deleted nothing.
 *
 * This reaches into Yjs's own structures as they are in yjs 13.6.32, which
 * every package pins exactly (`rollback.test.ts` fails if they change). A
 * transaction that is not one this opened, or that holds anything but what
 * this document's own writing makes, is taken back whole and refused.
 */

type Struct = Y.Item | Y.GC
type Type = Y.AbstractType<unknown>

interface Open {
  doc: Y.Doc
  writer: number
  roots: Set<string>
  pending: Pick<Y.Doc['store'], 'pendingStructs' | 'pendingDs'>
}

/** Where a change wrote: a map's key, or a sequence where the key is null. */
export type Place = [Type, string | null]

/** What a change made inside its transaction, read before it is kept or taken back. */
export interface Made {
  /** Whether it wrote anything new, beside what it deleted. */
  wrote(): boolean
  /** The bytes of the update it sends once kept, or a few more: the merging and collecting Yjs does as the transaction ends only shortens it. */
  bytes(): number
  /** Every place it changed in what was there before and is still there: a value written to any other was written in one of these. */
  places(): Place[]
}

/** A change refused because its transaction is not one this can take back. The document is left as it was. */
export class NotTakenBack extends Error {}

/**
 * Run `run` in a transaction of its own on `doc` and keep what it made only
 * when `keep`, asked inside the same transaction, says so. When `run` or
 * `keep` throws, or `keep` says no, everything it made is taken back before
 * the transaction ends.
 */
export function attempt<T>(doc: Y.Doc, run: () => T, keep: (result: T, made: Made) => boolean): T {
  if (doc._transaction !== null) throw new NotTakenBack('Nothing was changed: a change was asked for inside a transaction already open, which cannot be taken back alone.')
  return doc.transact((tr) => {
    // Read once the transaction has begun: whoever watches transactions may give the document a writer's number then.
    const open: Open = { doc, writer: doc.clientID, roots: new Set(doc.share.keys()), pending: { pendingStructs: doc.store.pendingStructs, pendingDs: doc.store.pendingDs } }
    let result: T
    let kept: boolean
    try {
      result = run()
      refuseUnexpected(tr, open)
      kept = keep(result, madeIn(tr))
    } catch (err) {
      takeBack(tr, open)
      throw err
    }
    if (!kept) takeBack(tr, open)
    return result
  })
}

/** Make `run` whole or not at all: inside a transaction already open as part of it, which whoever opened it makes whole; otherwise in one of its own, taken back if it throws. */
export function atomically(doc: Y.Doc, run: () => void): void {
  if (doc._transaction !== null) run()
  else attempt(doc, run, () => true)
}

const CONTENTS: Function[] = [Y.ContentAny, Y.ContentString, Y.ContentType, Y.ContentFormat, Y.ContentEmbed, Y.ContentJSON, Y.ContentBinary, Y.ContentDeleted]

function refuseUnexpected(tr: Y.Transaction, { doc, writer, pending }: Open): void {
  const reason = (() => {
    if (doc._transaction !== tr || !tr.local || tr.origin !== null) return 'its transaction changed hands'
    if (doc.clientID !== writer) return 'the document changed its writer’s number'
    if (doc.store.pendingStructs !== pending.pendingStructs || doc.store.pendingDs !== pending.pendingDs) return 'changes from another copy arrived inside it'
    const loose = tr as unknown as { subdocsLoaded: Set<Y.Doc> }
    if (tr.subdocsAdded.size > 0 || tr.subdocsRemoved.size > 0 || loose.subdocsLoaded.size > 0) return 'it holds a document inside the document'
    for (const [client, structs, from] of written(tr)) {
      if (client !== writer) return 'changes from another copy arrived inside it'
      for (let at = from; at < structs.length; at++) {
        const struct = structs[at]!
        if (struct instanceof Y.Item ? !CONTENTS.includes(struct.content.constructor) : !(struct instanceof Y.GC)) return 'it wrote something of a kind it cannot take back'
      }
    }
    return null
  })()
  if (reason !== null) throw new NotTakenBack(`Nothing was changed: the change could not be checked, because ${reason}.`)
}

/** Each writer with structs written in the transaction, and the index of the first of them. */
function written(tr: Y.Transaction): [number, Struct[], number][] {
  const found: [number, Struct[], number][] = []
  for (const [client, structs] of tr.doc.store.clients as Map<number, Struct[]>) {
    const before = tr.beforeState.get(client) ?? 0
    const last = structs[structs.length - 1]
    if (last && last.id.clock + last.length > before) found.push([client, structs, firstFrom(structs, before)])
  }
  return found
}

/** The index of the first struct at or past `clock`. */
function firstFrom(structs: Struct[], clock: number): number {
  let low = 0
  let high = structs.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (structs[middle]!.id.clock < clock) low = middle + 1
    else high = middle
  }
  return low
}

const varUintBytes = (value: number): number => {
  let bytes = 1
  for (; value >= 0x80; value = Math.floor(value / 128)) bytes++
  return bytes
}

function madeIn(tr: Y.Transaction): Made {
  return {
    wrote: () => written(tr).length > 0,
    bytes: () => updateBytes(tr),
    places: () => placesOf(tr),
  }
}

/** What Yjs writes as the transaction's update in its first layout, before merging or collecting anything: its structs, then its deletions. */
function updateBytes(tr: Y.Transaction): number {
  const clients = written(tr)
  if (clients.length === 0 && tr.deleteSet.clients.size === 0) return 0
  const encoder = new Y.UpdateEncoderV1()
  let bytes = varUintBytes(clients.length)
  for (const [client, structs, from] of clients) {
    const clock = Math.max(tr.beforeState.get(client) ?? 0, structs[0]!.id.clock)
    bytes += varUintBytes(structs.length - from) + varUintBytes(client) + varUintBytes(clock)
    structs[from]!.write(encoder, clock - structs[from]!.id.clock)
    for (let at = from + 1; at < structs.length; at++) structs[at]!.write(encoder, 0)
  }
  bytes += encoder.toUint8Array().byteLength
  bytes += varUintBytes(tr.deleteSet.clients.size)
  for (const [client, items] of tr.deleteSet.clients) {
    const ranges = items.map(({ clock, len }) => [clock, len] as [number, number]).sort((a, b) => a[0] - b[0])
    const merged: [number, number][] = []
    for (const [clock, len] of ranges) {
      const last = merged[merged.length - 1]
      if (last && last[0] + last[1] >= clock) last[1] = Math.max(last[1], clock + len - last[0])
      else merged.push([clock, len])
    }
    bytes += varUintBytes(client) + varUintBytes(merged.length)
    for (const [clock, len] of merged) bytes += varUintBytes(clock) + varUintBytes(len)
  }
  return bytes
}

/** Whether a type was there before the transaction and still is: neither it nor anything holding it was made or deleted in it. */
function standing(tr: Y.Transaction, type: Type): boolean {
  for (let item = type._item; item !== null; item = (item.parent as Type)._item) {
    if (item.deleted || item.id.clock >= (tr.beforeState.get(item.id.client) ?? 0)) return false
  }
  return true
}

function placesOf(tr: Y.Transaction): Place[] {
  const places: Place[] = []
  for (const [type, keys] of tr.changed as Map<Type, Set<string | null>>) {
    if (!standing(tr, type)) continue
    for (const key of keys) places.push([type, key])
  }
  return places
}

function forgetMarkers(type: Type): void {
  if (!type._searchMarker) return
  for (const marker of type._searchMarker) marker.p.marker = false
  type._searchMarker.length = 0
}

/**
 * Put the document back as it was when the transaction began, leaving the
 * transaction nothing to announce. Everything is checked before anything is
 * touched; a transaction this cannot take back whole is kept whole instead,
 * and the error says so.
 */
function takeBack(tr: Y.Transaction, { doc, roots, pending }: Open): void {
  const store = doc.store.clients as Map<number, Struct[]>
  const dropped = written(tr)
  const revived = new Set<Y.Item>()
  const broken = (() => {
    for (const [, structs, from] of dropped) {
      for (let at = from; at < structs.length; at++) {
        const struct = structs[at]!
        if (struct instanceof Y.Item ? !(struct.parent instanceof Y.AbstractType) : !(struct instanceof Y.GC)) return true
      }
    }
    for (const [client, ranges] of tr.deleteSet.clients) {
      const structs = store.get(client)
      const before = tr.beforeState.get(client) ?? 0
      if (!structs) return true
      for (const { clock, len } of ranges) {
        const end = Math.min(clock + len, before)
        // Deleted when it was the whole of an item, and since cut only into pieces of that range, all deleted here.
        for (let at = Math.max(0, firstFrom(structs, clock + 1) - 1); at < structs.length && structs[at]!.id.clock < end; at++) {
          const struct = structs[at]!
          if (struct.id.clock + struct.length <= clock) continue
          if (!(struct instanceof Y.Item) || !struct.deleted || struct.id.clock < clock || struct.id.clock + struct.length > clock + len) return true
          revived.add(struct)
        }
      }
    }
    return false
  })()
  if (broken) throw new NotTakenBack('The change was made whole, because it could not be taken back: the document was not shaped as expected.')

  const touched = new Set<Type>()
  for (const [client, structs, from] of dropped) {
    for (let at = structs.length - 1; at >= from; at--) {
      const item = structs[at]!
      if (!(item instanceof Y.Item)) continue
      const parent = item.parent as Type
      if (item.left !== null) item.left.right = item.right
      else if (item.parentSub === null) parent._start = item.right
      if (item.right !== null) item.right.left = item.left
      if (item.parentSub !== null && parent._map.get(item.parentSub) === item) {
        if (item.left !== null) parent._map.set(item.parentSub, item.left as Y.Item)
        else parent._map.delete(item.parentSub)
      }
      if (item.parentSub === null && item.countable && !item.deleted) parent._length -= item.length
      touched.add(parent)
    }
    if (from === 0) store.delete(client)
    else structs.length = from
  }
  for (const item of revived) {
    const parent = item.parent as Type
    item.deleted = false
    if (item.parentSub === null && item.countable) parent._length += item.length
    touched.add(parent)
  }
  for (const type of touched) forgetMarkers(type)

  tr.deleteSet.clients.clear()
  tr.changed.clear()
  tr.changedParentTypes.clear()
  tr.subdocsAdded.clear()
  tr.subdocsRemoved.clear()
  ;(tr as unknown as { subdocsLoaded: Set<Y.Doc> }).subdocsLoaded.clear()
  ;(tr as unknown as { _needFormattingCleanup: boolean })._needFormattingCleanup = false
  // Pieces of what was there before that the change cut apart are joined again as the transaction ends.
  const rejoined = tr._mergeStructs.filter((struct) => struct.id.clock < (tr.beforeState.get(struct.id.client) ?? 0))
  tr._mergeStructs.length = 0
  tr._mergeStructs.push(...rejoined)
  doc.store.pendingStructs = pending.pendingStructs
  doc.store.pendingDs = pending.pendingDs
  for (const name of [...doc.share.keys()]) if (!roots.has(name)) doc.share.delete(name)
}
