import * as Y from 'yjs'

/**
 * Finding the places where combining changes lost something: two people who set the same
 * value without seeing each other's, and a value written into a record or a
 * field that was removed meanwhile.
 *
 * Yjs settles both silently, and a room's document discards what lost, so the
 * losing value is copied out here, while the change is being applied, or it is
 * gone. Free of Worker-runtime imports, so it runs against plain documents in
 * tests.
 */

/** Where a value sits: a key of one entry of a top-level map, or of the map itself when `id` is null. */
export interface Where {
  map: string
  id: string | null
  key: string
}

export interface Written {
  /** The number and clock it was written at; the history names who sent it. */
  client: number
  clock: number
  value: unknown
}

export type Loss =
  | { kind: 'conflict'; where: Where | null; kept: Written | null; dropped: Written }
  | { kind: 'late'; reason: 'removed' | 'no field'; where: Where | null; dropped: Written; trace?: Trace }

/** What a late value pointed at when nothing here could say where that was: the history may still know. */
export interface Trace {
  client: number
  clock: number
  /** The value's own key, when the change said it; otherwise it is the key of what `client`/`clock` names. */
  key: string | null
}

/** The maps that hold a document's structure, as opposed to its records and how they are shown. */
const STRUCTURE_MAPS = new Set(['fields', 'choices', 'tables'])

const RECORDS = 'records'
const FIELDS = 'fields'
/** Record entries keep their bookkeeping under keys with this prefix, which no field id has. */
const BOOKKEEPING = '$'

function rootOf(type: Y.AbstractType<any>): string | null {
  let top = type
  while (top._item) {
    const parent = top._item.parent
    if (!(parent instanceof Y.AbstractType)) return null
    top = parent
  }
  try {
    return Y.findRootTypeKey(top)
  } catch {
    return null
  }
}

/** Whether a transaction changed the document's structure. */
export function changesStructure(tr: Y.Transaction): boolean {
  for (const type of tr.changed.keys()) {
    const root = rootOf(type)
    if (root !== null && STRUCTURE_MAPS.has(root)) return true
  }
  return false
}

export function whereOf(parent: Y.AbstractType<any>, key: string): Where | null {
  const item = parent._item
  if (!item) {
    const map = rootOf(parent)
    return map === null ? null : { map, id: null, key }
  }
  const above = item.parent
  if (item.parentSub === null || !(above instanceof Y.AbstractType) || above._item) return null
  const map = rootOf(above)
  return map === null ? null : { map, id: item.parentSub, key }
}

function valueOf(item: Y.Item): unknown {
  const value: unknown = item.content.getContent()[0]
  if (!(value instanceof Y.AbstractType)) return value ?? null
  try {
    return value.toJSON()
  } catch {
    return null
  }
}

const written = (item: Y.Item): Written => ({ client: item.id.client, clock: item.id.clock, value: valueOf(item) })

const same = (a: Y.ID | null, b: Y.ID | null) => (a === null || b === null ? a === b : Y.compareIDs(a, b))

/** The keyed values a transaction added, grouped by the key they were written to. */
function newValues(tr: Y.Transaction): Map<Y.AbstractType<any>, Map<string, Y.Item[]>> {
  const found = new Map<Y.AbstractType<any>, Map<string, Y.Item[]>>()
  for (const [client, clock] of tr.afterState) {
    const before = tr.beforeState.get(client) ?? 0
    if (clock === before) continue
    const structs = tr.doc.store.clients.get(client) ?? []
    for (let index = structs.length - 1; index >= 0 && structs[index]!.id.clock >= before; index--) {
      const struct = structs[index]
      if (!(struct instanceof Y.Item) || struct.parentSub === null || !(struct.parent instanceof Y.AbstractType)) continue
      const keys = found.get(struct.parent) ?? new Map<string, Y.Item[]>()
      found.set(struct.parent, keys)
      keys.set(struct.parentSub, [...(keys.get(struct.parentSub) ?? []), struct])
    }
  }
  return found
}

/**
 * What combining a transaction's changes lost. Called from `afterTransaction`, the last
 * moment a value that lost is still in the document.
 *
 * Every value written to a key records the value its writer saw there. A new
 * value that names anything but the one that was current is one whose writer
 * had not seen the current one: the two were set at once and Yjs kept one.
 */
export function conflictLosses(tr: Y.Transaction): Loss[] {
  const found: Loss[] = []
  for (const [parent, keys] of newValues(tr)) {
    for (const [key, added] of keys) {
      const head = parent._map.get(key)
      if (!head) continue
      const fresh = new Set(added)
      let current: Y.Item | null = null
      for (let item: Y.Item | null = head; item; item = item.left) {
        if (!fresh.has(item)) {
          current = item
          break
        }
      }
      // What its writer had seen, looking past their own earlier values in the same change.
      const seen = (item: Y.Item): Y.ID | null => {
        const earlier = added.find((other) => other !== item && same(other.lastId, item.origin))
        return earlier ? seen(earlier) : item.origin
      }
      // Only the last value each writer wrote here is one they meant to stand.
      const last = added.filter((item) => !added.some((other) => other !== item && same(item.lastId, other.origin)))
      const where = whereOf(parent, key)
      const differs = (a: Y.Item, b: Y.Item) => JSON.stringify(valueOf(a)) !== JSON.stringify(valueOf(b))
      const kept = head.deleted ? null : written(head)

      for (const item of last) {
        if (item === head) continue
        // Deleted by its own writer in the same change, not by losing.
        if (fresh.has(head) && head.id.client === item.id.client) continue
        if (head.deleted || differs(item, head)) found.push({ kind: 'conflict', where, kept, dropped: written(item) })
      }
      if (fresh.has(head) && current && !same(seen(head), current.lastId) && Y.isDeleted(tr.deleteSet, current.id) && differs(head, current)) {
        found.push({ kind: 'conflict', where, kept, dropped: written(current) })
      }
      if (
        fresh.has(head) &&
        !head.deleted &&
        where?.map === RECORDS &&
        where.id !== null &&
        !key.startsWith(BOOKKEEPING) &&
        !tr.doc.getMap(FIELDS).has(key)
      ) {
        found.push({ kind: 'late', reason: 'no field', where, dropped: written(head) })
      }
    }
  }
  return found
}

function known(doc: Y.Doc, id: Y.ID): Y.Item | Y.GC | null {
  if (id.clock >= Y.getState(doc.store, id.client)) return null
  return Y.getItem(doc.store, id) as Y.Item | Y.GC
}

/**
 * The values in an arriving update that are written into something already
 * removed here. A room's document forgets a removed record's contents, so such
 * a value is discarded as it is applied and never reaches anyone: this reads
 * it from the update first.
 */
export function lateValues(doc: Y.Doc, update: Uint8Array): Loss[] {
  let structs: (Y.Item | Y.GC | Y.Skip)[]
  try {
    structs = Y.decodeUpdate(update).structs
  } catch {
    return []
  }
  const found: Loss[] = []
  for (const struct of structs) {
    // Record values are plain values; text typed into a removed field is not looked for.
    if (!(struct instanceof Y.Item) || !(struct.content instanceof Y.ContentAny)) continue
    if (struct.id.clock < Y.getState(doc.store, struct.id.client)) continue
    const dropped: Written = { client: struct.id.client, clock: struct.id.clock, value: struct.content.arr[0] ?? null }
    const parent = struct.parent as unknown
    if (parent instanceof Y.ID) {
      const holder = known(doc, parent)
      if (!holder || !holder.deleted || struct.parentSub === null) continue
      const where = holder instanceof Y.Item && holder.parent instanceof Y.AbstractType && holder.parentSub !== null ? entryWhere(holder, struct.parentSub) : null
      found.push({ kind: 'late', reason: 'removed', where, dropped, ...(where ? {} : { trace: { client: parent.client, clock: parent.clock, key: struct.parentSub } }) })
      continue
    }
    if (parent !== null) continue
    const beside = struct.origin ?? struct.rightOrigin
    const neighbour = beside && known(doc, beside)
    if (!beside || !neighbour) continue
    if (neighbour instanceof Y.Item) {
      const holder = neighbour.parent instanceof Y.AbstractType ? neighbour.parent._item : null
      if (!holder?.deleted || neighbour.parentSub === null) continue
      found.push({ kind: 'late', reason: 'removed', where: entryWhere(holder, neighbour.parentSub), dropped })
    } else {
      found.push({ kind: 'late', reason: 'removed', where: null, dropped, trace: { client: beside.client, clock: beside.clock, key: null } })
    }
  }
  return found
}

function entryWhere(holder: Y.Item, key: string): Where | null {
  if (holder.parentSub === null || !(holder.parent instanceof Y.AbstractType) || holder.parent._item) return null
  const map = rootOf(holder.parent)
  return map === null ? null : { map, id: holder.parentSub, key }
}

/** Where a late value was headed, from a document that still remembers what the room's has forgotten. */
export function traceWhere(doc: Y.Doc, trace: Trace): Where | null {
  const item = known(doc, Y.createID(trace.client, trace.clock))
  if (!(item instanceof Y.Item)) return null
  if (trace.key !== null) return entryWhere(item, trace.key)
  const holder = item.parent instanceof Y.AbstractType ? item.parent._item : null
  return holder && item.parentSub !== null ? entryWhere(holder, item.parentSub) : null
}
