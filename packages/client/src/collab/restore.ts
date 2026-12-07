import * as Y from 'yjs'

/**
 * Putting a document back the way an earlier version had it.
 *
 * Nothing is undone: the live document is changed until it holds what the
 * version held, as one change of this person's on top of everything since.
 * History keeps every version between, and the one restored over.
 */

const RICH_PREFIX = 'rt|'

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
  live.transact((transaction) => {
    for (const name of new Set([...live.share.keys(), ...version.share.keys()])) {
      if (name === RESTORES) continue
      if (name.startsWith(RICH_PREFIX)) matchText(live.getXmlFragment(name), version.getXmlFragment(name))
      else matchMap(live.getMap(name), version.getMap(name))
    }
    changed = transaction.changed.size > 0
    // In the same change as the restore, so history shows the two as one.
    if (changed) live.getMap<Restore>(RESTORES).set(mark.id, { of: mark.of })
  })
  return changed
}

const PARENT_RECORD = '$parent'
const UNDER = '$under'
/** Stands as the owner of a table's records, which no record holds. */
const TABLE_OWNER = '$table'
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
  if (kind === 'choice' && typeof value === 'string' && !entries(live, 'choices').has(value)) return 'The option it held has since been removed.'
  if (kind === 'reference' && typeof value === 'string' && !recordOf(live, value)) return 'The record it pointed at has since been deleted.'
  if (kind === 'relation') {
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
    const text = `${RICH_PREFIX}${field}|${record}`
    if (live.share.has(text) || version.share.has(text)) matchText(live.getXmlFragment(text), version.getXmlFragment(text))
    changed = transaction.changed.size > 0
  })
  return changed
}

/** A record and every record held in it or under it, in a version. */
function withinRecord(version: Y.Doc, record: string): Set<string> {
  const children = new Map<string, string[]>()
  for (const [id, entry] of entries(version, 'records') as Y.Map<Y.Map<unknown>>) {
    for (const owner of [entry.get(PARENT_RECORD), entry.get(UNDER)]) {
      if (typeof owner === 'string') children.set(owner, [...(children.get(owner) ?? []), id])
    }
  }
  const within = new Set<string>()
  const collect = (id: string) => {
    if (within.has(id)) return
    within.add(id)
    for (const child of children.get(id) ?? []) collect(child)
  }
  collect(record)
  return within
}

/** Why a record a version held cannot be brought back, or null when it can. */
export function recordBlocked(live: Y.Doc, version: Y.Doc, record: string): string | null {
  const then = recordOf(version, record)
  if (!then) return 'That version does not hold this record.'
  if (recordOf(live, record)) return 'This record is in the document already.'
  const owner = then.get(PARENT_RECORD)
  if (typeof owner === 'string' && owner !== TABLE_OWNER && !recordOf(live, owner)) return 'The record it belonged to has since been deleted.'
  return null
}

/**
 * Bring back a record a version held, with everything in it and under it, as
 * one change. What it held in fields that are gone comes back with it and
 * shows again if the field does.
 */
export function restoreRecord(live: Y.Doc, version: Y.Doc, record: string): boolean {
  if (recordBlocked(live, version, record) !== null) return false
  const back = withinRecord(version, record)
  live.transact(() => {
    for (const id of back) if (!recordOf(live, id)) entries(live, 'records').set(id, copyOf(recordOf(version, id)))
    const here = (id: string | undefined) => id !== undefined && (back.has(id) || recordOf(live, id) !== undefined)
    matchKeys(entries(live, 'links'), entries(version, 'links'), (key) => {
      const [, from, to] = key.split('|')
      return (back.has(from!) || back.has(to!)) && here(from) && here(to)
    })
    for (const name of ['outcomes', 'counts']) matchKeys(entries(live, name), entries(version, name), (key) => back.has(key.split('|')[1]!))
    for (const name of version.share.keys()) {
      if (name.startsWith(RICH_PREFIX) && back.has(name.split('|')[2]!)) matchText(live.getXmlFragment(name), version.getXmlFragment(name))
    }
  })
  return true
}
