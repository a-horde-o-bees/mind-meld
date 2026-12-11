import * as Y from 'yjs'

/**
 * Where the room keeps the values two people set at one name, setting or
 * place without sight of each other's: one key per value, under the place it
 * was set at, until someone says which holds. Read both by the typed layer,
 * which gives a setting in conflict no effect, and by `collisions.ts`, which
 * lists and settles them.
 */

/** One setting of one entry of a top-level map, such as the name of a field. */
export interface Place {
  map: string
  id: string
  key: string
}

export interface Held {
  value: unknown
  by: string | null
}

/**
 * The places that take no effect while in conflict, by map and the key they
 * are stored under, each named as a read names the setting. A name, a kind,
 * what a reference points at and a place stand as the merge kept them.
 */
export const SETTINGS = {
  fields: { hidden: 'hidden', required: 'required', unique: 'unique', limits: 'limits', default: 'default', description: 'description', unlisted: 'listed', owned: 'owned', over: 'calc', sum: 'calc' },
  tables: { nameBy: 'nameBy' },
} as const

/** A setting of a field that takes no effect while it is in conflict. */
export type FieldSetting = (typeof SETTINGS.fields)[keyof typeof SETTINGS.fields]
/** A setting of a table that takes no effect while it is in conflict. */
export type TableSetting = (typeof SETTINGS.tables)[keyof typeof SETTINGS.tables]

const settingsOf: Record<string, Record<string, string> | undefined> = SETTINGS

/** The setting a place holds, or undefined where what the merge kept stands. */
export const settingAt = ({ map, key }: Place): string | undefined => settingsOf[map]?.[key]

export const collisionsMap = (doc: Y.Doc) => doc.getMap<unknown>('collisions')
export const prefixOf = ({ map, id, key }: Place) => `${map}|${id}|${key}|`
export const plain = (value: unknown): unknown => (value instanceof Y.AbstractType ? value.toJSON() : value === undefined ? null : value)
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function entryAt(doc: Y.Doc, place: Place): Y.Map<unknown> | null {
  const entry = doc.getMap<unknown>(place.map).get(place.id)
  return entry instanceof Y.Map ? entry : null
}

/** Every place still in question, with what is stored there and every value set. One whose entry is gone, or whose values no longer differ, is not listed. */
export function openCollisions(doc: Y.Doc): (Place & { stored: unknown; candidates: Held[] })[] {
  const found = new Map<string, Place & { stored: unknown; candidates: Held[] }>()
  for (const [flag, held] of collisionsMap(doc)) {
    const [map, id, key] = flag.split('|')
    if (!map || !id || !key || typeof held !== 'object' || held === null) continue
    const place = { map, id, key }
    const entry = entryAt(doc, place)
    if (!entry) continue
    const open = found.get(prefixOf(place)) ?? { ...place, stored: plain(entry.get(key)), candidates: [] }
    found.set(prefixOf(place), open)
    const { value, by } = held as { value?: unknown; by?: unknown }
    if (!open.candidates.some((other) => same(other.value, plain(value)))) open.candidates.push({ value: plain(value), by: typeof by === 'string' ? by : null })
  }
  const listed: (Place & { stored: unknown; candidates: Held[] })[] = []
  for (const open of found.values()) {
    // What is stored may be what someone wrote since without having seen the flag: a candidate like the others.
    if (!open.candidates.some((other) => same(other.value, open.stored))) open.candidates.push({ value: open.stored, by: null })
    if (open.candidates.length > 1) listed.push(open)
  }
  return listed
}

/** By `map|id`, the settings of each entry that are in conflict. */
export function unsettledSettings(doc: Y.Doc): Map<string, string[]> {
  const found = new Map<string, string[]>()
  if (collisionsMap(doc).size === 0) return found
  for (const open of openCollisions(doc)) {
    const setting = settingAt(open)
    if (setting === undefined) continue
    const at = `${open.map}|${open.id}`
    const known = found.get(at) ?? []
    if (!known.includes(setting)) found.set(at, [...known, setting])
  }
  // In the order they are named above, whatever order they were flagged in.
  const ranked = Object.values(settingsOf).flatMap((each) => Object.values(each ?? {}))
  for (const [at, settings] of found) found.set(at, settings.sort((a, b) => ranked.indexOf(a) - ranked.indexOf(b)))
  return found
}

/** Stop flagging a place. */
export function clearCollision(doc: Y.Doc, place: Place): void {
  const map = collisionsMap(doc)
  if (map.size === 0) return
  for (const flag of [...map.keys()]) if (flag.startsWith(prefixOf(place))) map.delete(flag)
}
