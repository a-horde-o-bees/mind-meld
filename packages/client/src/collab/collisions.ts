import * as Y from 'yjs'
import { makeId } from '../lib/id'
import { CHANGEABLE_KINDS, FIELD_KINDS, getField, setFieldKind, type FieldKind } from './records'

/**
 * Names, settings and places that two people set without seeing each other's.
 * Unlike a record's value, each of these has to hold something for the
 * document to be drawn, so what Yjs kept stands meanwhile. The room copies
 * both here as it merges them, and they stay until someone says which holds.
 */

/** One setting of one entry of a top-level map, such as the name of a field. */
export interface Place {
  map: string
  id: string
  key: string
}

export interface Collision extends Place {
  /** What the document holds there now. */
  standing: unknown
  /** Every value set there, what stands among them, with who set it when the room knew. */
  candidates: { value: unknown; by: string | null }[]
}

/**
 * What is flagged, by map: the keys named, or every key when null. A record's
 * own values are flagged on the record, so here it has only where it sits.
 */
const FLAGGED: Record<string, readonly string[] | null> = {
  fields: null,
  choices: null,
  tables: null,
  views: null,
  records: ['$order', '$under'],
}

const collisionsMap = (doc: Y.Doc) => doc.getMap<unknown>('collisions')
const prefixOf = ({ map, id, key }: Place) => `${map}|${id}|${key}|`
const plain = (value: unknown): unknown => (value instanceof Y.AbstractType ? value.toJSON() : value === undefined ? null : value)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function entryAt(doc: Y.Doc, place: Place): Y.Map<unknown> | null {
  const entry = doc.getMap<unknown>(place.map).get(place.id)
  return entry instanceof Y.Map ? entry : null
}

/** Flag a place as holding values set without sight of each other. Answers false when it is not one that is flagged. */
export function flagCollision(doc: Y.Doc, place: Place, candidates: { value: unknown; by: string | null }[]): boolean {
  const keys = FLAGGED[place.map]
  if (keys === undefined || (keys !== null && !keys.includes(place.key))) return false
  if ([place.map, place.id, place.key].some((part) => part.includes('|')) || !entryAt(doc, place) || candidates.length === 0) return false
  doc.transact(() => {
    // A key of its own for each, so flags raised for two merges never replace one another.
    for (const each of candidates) collisionsMap(doc).set(`${prefixOf(place)}${makeId()}`, { value: plain(each.value), by: each.by })
  })
  return true
}

/** Every place still in question. One whose entry is gone, or whose values no longer differ, is not listed. */
export function listCollisions(doc: Y.Doc): Collision[] {
  const found = new Map<string, Collision>()
  for (const [flag, held] of collisionsMap(doc)) {
    const [map, id, key] = flag.split('|')
    if (!map || !id || !key || typeof held !== 'object' || held === null) continue
    const place = { map, id, key }
    const entry = entryAt(doc, place)
    if (!entry) continue
    const collision = found.get(prefixOf(place)) ?? { ...place, standing: plain(entry.get(key)), candidates: [] }
    found.set(prefixOf(place), collision)
    const { value, by } = held as { value?: unknown; by?: unknown }
    if (!collision.candidates.some((other) => same(other.value, plain(value)))) collision.candidates.push({ value: plain(value), by: typeof by === 'string' ? by : null })
  }
  const listed: Collision[] = []
  for (const collision of found.values()) {
    // What stands may be what someone wrote since without having seen the flag: a candidate like the others.
    if (!collision.candidates.some((other) => same(other.value, collision.standing))) collision.candidates.push({ value: collision.standing, by: null })
    if (collision.candidates.length > 1) listed.push(collision)
  }
  return listed
}

/** Say which value holds at a place, and stop flagging it. */
export function settleCollision(doc: Y.Doc, place: Place, value: unknown): void {
  const entry = entryAt(doc, place)
  doc.transact(() => {
    if (entry && !same(plain(entry.get(place.key)), value)) {
      // A field's kind decides how its values read, so it is changed the way the app changes it.
      if (place.map === 'fields' && place.key === 'kind' && isKind(value) && CHANGEABLE_KINDS.includes(value) && CHANGEABLE_KINDS.includes(getField(doc, place.id)?.kind ?? 'richtext')) setFieldKind(doc, place.id, value)
      else if (value === null) entry.delete(place.key)
      else entry.set(place.key, value)
    }
    for (const flag of [...collisionsMap(doc).keys()]) if (flag.startsWith(prefixOf(place))) collisionsMap(doc).delete(flag)
  })
}

const isKind = (value: unknown): value is FieldKind => typeof value === 'string' && (FIELD_KINDS as readonly string[]).includes(value)
