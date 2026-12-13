import * as Y from 'yjs'
import { valueOfEntry } from './conflict-entries'
import { withBelongings } from './records'

/**
 * Putting a document back the way an earlier version had it.
 *
 * Nothing is undone: the live document is changed until it holds what the
 * version held, as one change of this person's on top of everything since.
 * History keeps every version between, and the one restored over.
 */

const RICH_PREFIX = 'rt|'
// A text block's own words, which are text as a formatted field's are and no map.
const BLOCK_TEXT_PREFIX = 'bt|'

/** Whether a document holds what it keeps under this name as text rather than as a map. */
export const isText = (name: string): boolean => name.startsWith(RICH_PREFIX) || name.startsWith(BLOCK_TEXT_PREFIX)

/** Where each restore leaves its mark. It is not part of what a version holds, so restoring never removes one. */
export const RESTORES = 'restores'

export interface Restore {
  /** When the version brought back was made. */
  of: number
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const copyOf = (value: unknown): unknown => (value instanceof Y.AbstractType ? value.clone() : value)

function matchMap(live: Y.Map<unknown>, version: Y.Map<unknown>): void {
  for (const key of [...live.keys()]) if (!version.has(key)) live.delete(key)
  for (const [key, wanted] of version) matchEntry(live, key, wanted)
}

function matchEntry(live: Y.Map<unknown>, key: string, wanted: unknown): void {
  const held = live.get(key)
  if (wanted instanceof Y.Map && held instanceof Y.Map) matchMap(held, wanted)
  else if (wanted instanceof Y.AbstractType ? !(held instanceof Y.AbstractType) || !same(held.toJSON(), wanted.toJSON()) : held instanceof Y.AbstractType || !same(held, wanted)) live.set(key, copyOf(wanted))
}

const cloned = (fragment: Y.XmlFragment) => fragment.toArray().map((node) => node.clone() as Y.XmlElement | Y.XmlText)

function matchText(live: Y.XmlFragment, version: Y.XmlFragment | null): void {
  if (live.toString() === (version?.toString() ?? '')) return
  live.delete(0, live.length)
  if (version) live.insert(0, cloned(version))
}

/**
 * A version taken apart for restoring it whole once it is let go: every
 * top-level map it holds with its keys, the text it holds with anything in
 * it, and its entries in parts, each part an encoded document holding some
 * of them whole. Only one part is opened at a time.
 */
export interface InParts {
  maps: Map<string, string[]>
  texts: Set<string>
  parts: Uint8Array[]
}

/** What a part of a version taken apart holds at most, counted as its entries read as JSON. */
export const PART_BYTES = 256 * 1024

/** Take `version` apart into parts of about `partBytes`. */
export function inParts(version: Y.Doc, partBytes = PART_BYTES): InParts {
  const taken: InParts = { maps: new Map(), texts: new Set(), parts: [] }
  let part = new Y.Doc()
  let bytes = 0
  const close = () => {
    taken.parts.push(Y.encodeStateAsUpdate(part))
    part.destroy()
    part = new Y.Doc()
    bytes = 0
  }
  const added = (size: number) => {
    bytes += size
    if (bytes >= partBytes) close()
  }
  for (const name of [...version.share.keys()]) {
    if (name === RESTORES) continue
    if (isText(name)) {
      const text = version.getXmlFragment(name)
      if (text.length === 0) continue
      taken.texts.add(name)
      part.getXmlFragment(name).insert(0, cloned(text))
      added(text.toString().length)
      continue
    }
    const map = version.getMap<unknown>(name)
    taken.maps.set(name, [...map.keys()])
    for (const [key, value] of map) {
      part.getMap(name).set(key, copyOf(value))
      added(key.length + (JSON.stringify(value instanceof Y.AbstractType ? value.toJSON() : value)?.length ?? 0))
    }
  }
  if (bytes > 0) close()
  part.destroy()
  return taken
}

/** Change `live` until it holds what `version` holds, in one change. Returns whether anything had to change. */
export function restoreInto(live: Y.Doc, version: Y.Doc | InParts, mark: Restore & { id: string }): boolean {
  let changed = false
  live.transact(() => {
    // Measured against the document as the restore finds it: a list of changes may already have changed it in the same transaction.
    const found = Y.snapshot(live)
    if (version instanceof Y.Doc) {
      for (const name of new Set([...live.share.keys(), ...version.share.keys()])) {
        if (name === RESTORES) continue
        if (isText(name)) matchText(live.getXmlFragment(name), version.getXmlFragment(name))
        else matchMap(live.getMap(name), version.getMap(name))
      }
    } else matchParts(live, version)
    changed = !Y.equalSnapshots(found, Y.snapshot(live))
    // In the same change as the restore, so history shows the two as one.
    if (changed) live.getMap<Restore>(RESTORES).set(mark.id, { of: mark.of })
  })
  return changed
}

/** What `restoreInto` does with a whole version, done from its parts: what the version lacks goes first, then each part is matched in turn. */
function matchParts(live: Y.Doc, version: InParts): void {
  for (const name of new Set([...live.share.keys(), ...version.maps.keys(), ...version.texts])) {
    if (name === RESTORES) continue
    if (isText(name)) {
      if (!version.texts.has(name)) matchText(live.getXmlFragment(name), null)
      continue
    }
    const kept = new Set(version.maps.get(name))
    const map = live.getMap<unknown>(name)
    for (const key of [...map.keys()]) if (!kept.has(key)) map.delete(key)
  }
  for (const encoded of version.parts) {
    const part = new Y.Doc()
    Y.applyUpdate(part, encoded)
    for (const name of [...part.share.keys()]) {
      if (isText(name)) matchText(live.getXmlFragment(name), part.getXmlFragment(name))
      else for (const [key, wanted] of part.getMap<unknown>(name)) matchEntry(live.getMap(name), key, wanted)
    }
    part.destroy()
  }
}

/** Where a table's record keeps the id of its table. */
const TABLE = '$field'
/** Maps whose entries belong to one record's field, keyed `field|record` and on. */
const BESIDE = ['links', 'outcomes', 'counts']

const entries = (doc: Y.Doc, name: string) => doc.getMap<unknown>(name)
const recordOf = (doc: Y.Doc, id: string) => entries(doc, 'records').get(id) as Y.Map<unknown> | undefined

function matchKeys(live: Y.Map<unknown>, version: Y.Map<unknown>, mine: (key: string) => boolean): void {
  for (const key of [...live.keys()]) if (mine(key) && !version.has(key)) live.delete(key)
  for (const [key, wanted] of version) {
    if (!mine(key)) continue
    const held = live.get(key)
    if (wanted instanceof Y.AbstractType ? !(held instanceof Y.AbstractType) || !same(held.toJSON(), wanted.toJSON()) : held instanceof Y.AbstractType || !same(held, wanted)) live.set(key, copyOf(wanted))
  }
}

/**
 * Why one field of one record cannot be put back the way a version had it, or
 * null when it can: the record and the field must still be there, the field
 * still the same kind, and whatever the old value points at still exist.
 */
export function fieldBlocked(live: Y.Doc, version: Y.Doc, record: string, field: string): string | null {
  if (!recordOf(live, record)) return 'This record has since been deleted.'
  const now = entries(live, 'fields').get(field) as Y.Map<unknown> | undefined
  const then = entries(version, 'fields').get(field) as Y.Map<unknown> | undefined
  if (!now) return 'This field has since been removed.'
  const kind = now.get('kind')
  if (then && then.get('kind') !== kind) return 'This field has since become a different kind.'
  const value = recordOf(version, record)?.get(field)
  if (kind === 'choice' && typeof value === 'string' && !entries(live, 'choices').has(value)) return 'The choice it held has since been removed.'
  if (kind === 'reference' && typeof value === 'string' && !recordOf(live, value)) return 'The record it pointed at has since been deleted.'
  if (kind === 'reference') {
    for (const key of entries(version, 'links').keys()) {
      const [of, from, to] = key.split('|')
      if (of === field && from === record && to && !recordOf(live, to)) return 'A record it linked to has since been deleted.'
    }
  }
  return null
}

/** Put one field of one record back the way a version had it, as one change that touches nothing else. Returns whether anything had to change. */
export function restoreField(live: Y.Doc, version: Y.Doc, record: string, field: string): boolean {
  const held = recordOf(live, record)
  if (!held || fieldBlocked(live, version, record, field) !== null) return false
  let changed = false
  live.transact((transaction) => {
    const wanted = recordOf(version, record)?.get(field)
    if (wanted === undefined) held.delete(field)
    else if (wanted instanceof Y.AbstractType || !same(held.get(field), wanted)) held.set(field, copyOf(wanted))
    for (const name of BESIDE) {
      matchKeys(entries(live, name), entries(version, name), (key) => {
        const [of, owner] = key.split('|')
        return of === field && owner === record
      })
    }
    matchKeys(entries(live, 'conflicts'), entries(version, 'conflicts'), (key) => {
      const at = valueOfEntry(key)
      return at?.field === field && at.record === record
    })
    const text = `${RICH_PREFIX}${field}|${record}`
    if (live.share.has(text) || version.share.has(text)) matchText(live.getXmlFragment(text), version.getXmlFragment(text))
    changed = transaction.changed.size > 0
  })
  return changed
}

/** Why a record a version held cannot be brought back, or null when it can. */
export function recordBlocked(live: Y.Doc, version: Y.Doc, record: string): string | null {
  const then = recordOf(version, record)
  if (!then) return 'That version does not hold this record.'
  if (recordOf(live, record)) return 'This record is in the document already.'
  const table = then.get(TABLE)
  if (typeof table === 'string' && !entries(live, 'tables').has(table)) return 'The table it belonged to has since been removed.'
  return null
}

/**
 * Bring back a record a version held, with every record that belonged to it
 * there (`back`, unless the version given is only what was taken of one), as one change. What it held in fields that are gone comes back with
 * it and shows again if the field does.
 */
export function restoreRecord(live: Y.Doc, version: Y.Doc, record: string, back = withBelongings(version, record)): boolean {
  if (recordBlocked(live, version, record) !== null) return false
  live.transact(() => {
    for (const id of back) if (!recordOf(live, id)) entries(live, 'records').set(id, copyOf(recordOf(version, id)))
    const here = (id: string | undefined) => id !== undefined && (back.has(id) || recordOf(live, id) !== undefined)
    matchKeys(entries(live, 'links'), entries(version, 'links'), (key) => {
      const [, from, to] = key.split('|')
      return (back.has(from!) || back.has(to!)) && here(from) && here(to)
    })
    for (const name of ['outcomes', 'counts']) matchKeys(entries(live, name), entries(version, name), (key) => back.has(key.split('|')[1]!))
    matchKeys(entries(live, 'conflicts'), entries(version, 'conflicts'), (key) => {
      const at = valueOfEntry(key)
      return at !== null && back.has(at.record)
    })
    for (const name of version.share.keys()) {
      if (name.startsWith(RICH_PREFIX) && back.has(name.split('|')[2]!)) matchText(live.getXmlFragment(name), version.getXmlFragment(name))
    }
  })
  return true
}

/** Why a field a version held cannot be brought back, or null when it can. */
export function removedFieldBlocked(live: Y.Doc, version: Y.Doc, field: string): string | null {
  const then = entries(version, 'fields').get(field) as Y.Map<unknown> | undefined
  if (!then) return 'That version does not hold this field.'
  if (entries(live, 'fields').has(field)) return 'This field is in the document already.'
  const parent = then.get('parent')
  if (typeof parent === 'string' && !entries(live, 'tables').has(parent)) return 'The table it belonged to has since been removed.'
  return null
}

/**
 * Bring back a field a version held, as one change: the field, its options,
 * and what every record still in the document held in it.
 */
export function restoreRemovedField(live: Y.Doc, version: Y.Doc, field: string): boolean {
  if (removedFieldBlocked(live, version, field) !== null) return false
  live.transact(() => {
    matchKeys(entries(live, 'fields'), entries(version, 'fields'), (key) => key === field)
    for (const [id, choice] of entries(version, 'choices') as Y.Map<Y.Map<unknown>>) {
      if (choice.get('field') === field && !entries(live, 'choices').has(id)) entries(live, 'choices').set(id, copyOf(choice))
    }
    for (const [id, entry] of entries(version, 'records') as Y.Map<Y.Map<unknown>>) {
      const held = recordOf(live, id)
      if (held && entry.has(field) && !held.has(field)) held.set(field, copyOf(entry.get(field)))
    }
    const here = (id: string | undefined) => id !== undefined && recordOf(live, id) !== undefined
    matchKeys(entries(live, 'links'), entries(version, 'links'), (key) => {
      const [of, from, to] = key.split('|')
      return of === field && here(from) && here(to)
    })
    for (const name of ['outcomes', 'counts']) {
      matchKeys(entries(live, name), entries(version, name), (key) => {
        const [of, record] = key.split('|')
        return of === field && here(record)
      })
    }
    matchKeys(entries(live, 'conflicts'), entries(version, 'conflicts'), (key) => {
      const at = valueOfEntry(key)
      return at?.field === field && here(at.record)
    })
    for (const name of version.share.keys()) {
      const [, of, record] = name.split('|')
      if (name.startsWith(RICH_PREFIX) && of === field && here(record)) matchText(live.getXmlFragment(name), version.getXmlFragment(name))
    }
  })
  return true
}

/** What a restore reads of a version: a record it brings back, one field of a record it puts back, a removed field it brings back, or the whole version. */
export type Wanted = { kind: 'record'; record: string } | { kind: 'field'; record: string; field: string } | { kind: 'removed'; field: string } | { kind: 'whole' }

/** What restores read of a version, taken from it so that it can be let go before they are made. */
export interface Taken {
  /** A document holding only the part of the version the restores read, which each reads as it would the whole. */
  doc: Y.Doc
  /** What each record brought back takes with it, worked out on the whole version. */
  belongings: Map<string, Set<string>>
  /** The whole version, taken apart, where it is restored whole. */
  whole?: InParts
}

/**
 * Take from `version` what the restores `wanted` read of it and nothing
 * else: each restore given the taken document in place of the version, and
 * a record brought back its belongings, does exactly what it would with the
 * version itself.
 */
export function take(version: Y.Doc, wanted: Wanted[], partBytes = PART_BYTES): Taken {
  const doc = new Y.Doc()
  const belongings = new Map<string, Set<string>>()
  const back = new Set<string>()
  const pairs = new Set<string>()
  const fields = new Set<string>()
  const removed = new Set<string>()
  const fieldsOf = new Map<string, Set<string>>()
  for (const each of wanted) {
    if (each.kind === 'record') {
      const going = withBelongings(version, each.record)
      belongings.set(each.record, going)
      for (const id of going) back.add(id)
    } else if (each.kind === 'field') {
      pairs.add(`${each.field}|${each.record}`)
      fields.add(each.field)
      fieldsOf.set(each.record, (fieldsOf.get(each.record) ?? new Set()).add(each.field))
    } else if (each.kind === 'removed') {
      fields.add(each.field)
      removed.add(each.field)
    }
  }
  // Whether what is kept under `field` and `record` is read by a restore taken here.
  const read = (field: string | undefined, record: string | undefined) => record !== undefined && (back.has(record) || (field !== undefined && (removed.has(field) || pairs.has(`${field}|${record}`))))
  doc.transact(() => {
    const copy = (name: string, keeps: (key: string, value: unknown) => boolean) => {
      for (const [key, value] of entries(version, name)) if (keeps(key, value)) entries(doc, name).set(key, copyOf(value))
    }
    copy('fields', (key) => fields.has(key))
    copy('choices', (_, choice) => choice instanceof Y.Map && removed.has(choice.get('field') as string))
    for (const [id, entry] of entries(version, 'records')) {
      if (back.has(id) || !(entry instanceof Y.Map)) {
        if (back.has(id)) entries(doc, 'records').set(id, copyOf(entry))
        continue
      }
      const keys = [...(fieldsOf.get(id) ?? []), ...removed].filter((field) => entry.has(field))
      if (keys.length === 0) continue
      const part = new Y.Map<unknown>()
      entries(doc, 'records').set(id, part)
      for (const key of keys) part.set(key, copyOf(entry.get(key)))
    }
    copy('links', (key) => {
      const [of, from, to] = key.split('|')
      return read(of, from) || (to !== undefined && back.has(to))
    })
    for (const name of ['outcomes', 'counts']) {
      copy(name, (key) => {
        const [of, record] = key.split('|')
        return read(of, record)
      })
    }
    copy('conflicts', (key) => {
      const at = valueOfEntry(key)
      return at !== null && read(at.field, at.record)
    })
    for (const name of [...version.share.keys()]) {
      const [, field, record] = name.split('|')
      if (name.startsWith(RICH_PREFIX) && read(field, record)) doc.getXmlFragment(name).insert(0, cloned(version.getXmlFragment(name)))
    }
  })
  return { doc, belongings, ...(wanted.some((each) => each.kind === 'whole') ? { whole: inParts(version, partBytes) } : {}) }
}
