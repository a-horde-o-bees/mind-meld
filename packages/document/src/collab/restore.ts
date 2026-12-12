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
  for (const [key, wanted] of version) {
    const held = live.get(key)
    if (wanted instanceof Y.Map && held instanceof Y.Map) matchMap(held, wanted)
    else if (wanted instanceof Y.AbstractType ? !(held instanceof Y.AbstractType) || !same(held.toJSON(), wanted.toJSON()) : held instanceof Y.AbstractType || !same(held, wanted)) live.set(key, copyOf(wanted))
  }
}

function matchText(live: Y.XmlFragment, version: Y.XmlFragment): void {
  if (live.toString() === version.toString()) return
  live.delete(0, live.length)
  live.insert(
    0,
    version.toArray().map((node) => node.clone() as Y.XmlElement | Y.XmlText),
  )
}

/** Change `live` until it holds what `version` holds, in one change. Returns whether anything had to change. */
export function restoreInto(live: Y.Doc, version: Y.Doc, mark: Restore & { id: string }): boolean {
  let changed = false
  live.transact(() => {
    // Measured against the document as the restore finds it: a list of changes may already have changed it in the same transaction.
    const found = Y.snapshot(live)
    for (const name of new Set([...live.share.keys(), ...version.share.keys()])) {
      if (name === RESTORES) continue
      if (isText(name)) matchText(live.getXmlFragment(name), version.getXmlFragment(name))
      else matchMap(live.getMap(name), version.getMap(name))
    }
    changed = !Y.equalSnapshots(found, Y.snapshot(live))
    // In the same change as the restore, so history shows the two as one.
    if (changed) live.getMap<Restore>(RESTORES).set(mark.id, { of: mark.of })
  })
  return changed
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
 * there, as one change. What it held in fields that are gone comes back with
 * it and shows again if the field does.
 */
export function restoreRecord(live: Y.Doc, version: Y.Doc, record: string): boolean {
  if (recordBlocked(live, version, record) !== null) return false
  const back = withBelongings(version, record)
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
