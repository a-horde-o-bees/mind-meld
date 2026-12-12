import * as Y from 'yjs'
import { UNKNOWN_WRITER } from '../lib/writers'

/**
 * Where the room keeps the values two people set at one name, part of a
 * configuration or place without sight of each other's: one key per value,
 * under the place it was set at, until someone says which holds. Read both by
 * the typed layer, which gives configuration in conflict no effect, and by
 * `place-conflicts.ts`, which lists and settles them.
 */

/** One part of one entry of a top-level map, such as the name of a field. */
export interface Place {
  map: string
  id: string
  key: string
}

/** One value set at a place, and the writer the room recorded sending it: see `lib/writers.ts`. */
export interface Held {
  value: unknown
  by: string
}

/**
 * Who set a value in conflict, as the room recorded it. An entry is stored with its
 * writer under `writer`; one stored with a name under `by` was written before
 * names were looked up when shown, and nothing recorded says whose it was.
 */
export function writerOf(held: unknown): string {
  const writer = typeof held === 'object' && held !== null ? (held as { writer?: unknown }).writer : undefined
  return typeof writer === 'string' && writer !== '' ? writer : UNKNOWN_WRITER
}

/** What a conflict entry stores for one value and its writer. */
export const conflictEntry = (value: unknown, by: string): { value: unknown; writer: string } => ({ value, writer: by })

/** The maps that hold values in conflict: a record's own value under `conflicts`, and a name, part of a configuration or a place under `collisions`. */
export const CONFLICT_MAPS = ['conflicts', 'collisions'] as const
export type ConflictMap = (typeof CONFLICT_MAPS)[number]

/** The place a conflict entry in `map` is kept for, read from its key. */
export function placeOfEntry(map: ConflictMap, key: string): Place | null {
  const parts = key.split('|')
  if (map === 'conflicts') {
    const [field, record] = parts
    return field && record && parts.length === 3 ? { map: 'records', id: record, key: field } : null
  }
  const [of, id, at] = parts
  return of && id && at && parts.length === 4 ? { map: of, id, key: at } : null
}

/** Where the conflict entries of a place are kept, and the start of each of their keys. */
export function entriesOf(place: Place): { map: ConflictMap; prefix: string } {
  return place.map === 'records' && !place.key.startsWith('$') ? { map: 'conflicts', prefix: `${place.key}|${place.id}|` } : { map: 'collisions', prefix: prefixOf(place) }
}

/**
 * The places that take no effect while in conflict, by map and the key they
 * are stored under, each named as a read names that part of the
 * configuration. A name, a kind, what a reference points at and a place stand
 * as combining kept them.
 */
export const CONFIGURATION = {
  fields: { hidden: 'hidden', required: 'required', unique: 'unique', limits: 'limits', default: 'default', description: 'description', unlisted: 'listed', owned: 'owned', over: 'calc', sum: 'calc' },
  tables: { nameBy: 'nameBy' },
} as const

/** A part of a field's configuration that takes no effect while it is in conflict. */
export type FieldConfigPart = (typeof CONFIGURATION.fields)[keyof typeof CONFIGURATION.fields]
/** A part of a table's configuration that takes no effect while it is in conflict. */
export type TableConfigPart = (typeof CONFIGURATION.tables)[keyof typeof CONFIGURATION.tables]

const configurationOf: Record<string, Record<string, string> | undefined> = CONFIGURATION

/** The part of a configuration a place holds, or undefined where what combining kept stands. */
export const configPartAt = ({ map, key }: Place): string | undefined => configurationOf[map]?.[key]

export const placeConflictsMap = (doc: Y.Doc) => doc.getMap<unknown>('collisions')
export const prefixOf = ({ map, id, key }: Place) => `${map}|${id}|${key}|`
export const plain = (value: unknown): unknown => (value instanceof Y.AbstractType ? value.toJSON() : value === undefined ? null : value)
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function entryAt(doc: Y.Doc, place: Place): Y.Map<unknown> | null {
  const entry = doc.getMap<unknown>(place.map).get(place.id)
  return entry instanceof Y.Map ? entry : null
}

/** Every place still in question, with what is stored there and every value set. One whose entry is gone, or whose values no longer differ, is not listed. */
export function openPlaceConflicts(doc: Y.Doc): (Place & { stored: unknown; candidates: Held[] })[] {
  const found = new Map<string, Place & { stored: unknown; candidates: Held[] }>()
  for (const [entryKey, held] of placeConflictsMap(doc)) {
    const [map, id, key] = entryKey.split('|')
    if (!map || !id || !key || typeof held !== 'object' || held === null) continue
    const place = { map, id, key }
    const entry = entryAt(doc, place)
    if (!entry) continue
    const open = found.get(prefixOf(place)) ?? { ...place, stored: plain(entry.get(key)), candidates: [] }
    found.set(prefixOf(place), open)
    const { value } = held as { value?: unknown }
    if (!open.candidates.some((other) => same(other.value, plain(value)))) open.candidates.push({ value: plain(value), by: writerOf(held) })
  }
  const listed: (Place & { stored: unknown; candidates: Held[] })[] = []
  for (const open of found.values()) {
    // What is stored may be what someone wrote since without having seen the conflict: a candidate like the others,
    // which the room adds with its writer as it arrives. One it has not added has nobody recorded.
    if (!open.candidates.some((other) => same(other.value, open.stored))) open.candidates.push({ value: open.stored, by: UNKNOWN_WRITER })
    if (open.candidates.length > 1) listed.push(open)
  }
  return listed
}

/** By `map|id`, the parts of each entry's configuration that are in conflict. */
export function unsettledConfiguration(doc: Y.Doc): Map<string, string[]> {
  const found = new Map<string, string[]>()
  if (placeConflictsMap(doc).size === 0) return found
  for (const open of openPlaceConflicts(doc)) {
    const part = configPartAt(open)
    if (part === undefined) continue
    const at = `${open.map}|${open.id}`
    const known = found.get(at) ?? []
    if (!known.includes(part)) found.set(at, [...known, part])
  }
  // In the order they are named above, whatever order they came into conflict in.
  const ranked = Object.values(configurationOf).flatMap((each) => Object.values(each ?? {}))
  for (const [at, parts] of found) found.set(at, parts.sort((a, b) => ranked.indexOf(a) - ranked.indexOf(b)))
  return found
}

/** End the conflict at a place. */
export function clearPlaceConflict(doc: Y.Doc, place: Place): void {
  const map = placeConflictsMap(doc)
  if (map.size === 0) return
  for (const key of [...map.keys()]) if (key.startsWith(prefixOf(place))) map.delete(key)
}
