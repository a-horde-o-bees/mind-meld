import * as Y from 'yjs'
import { makeId } from '../lib/id'
import { clearCollision, collisionsMap, entryAt, flagEntry, openCollisions, plain, prefixOf, same, configPartAt, type Held, type Place } from './collision-flags'
import { CHANGEABLE_KINDS, FIELD_KINDS, getField, setFieldKind, type FieldKind } from './records'

/**
 * Names, configuration and places that two people set without seeing each other's.
 * The room copies both here as it merges them, and they stay until someone
 * says which holds. Configuration in conflict takes no effect meanwhile, as
 * `collision-flags.ts` names them. A name, a kind or a place has to hold
 * something for the document to be drawn, so what Yjs kept stands there.
 */

export type { Place }

export interface Collision extends Place {
  /** Only where what the merge kept stands meanwhile, as at a name, a kind or a place: what the document holds there now. */
  standing?: unknown
  /** Every value set there, what is stored among them, each with the writer the room recorded setting it. */
  candidates: Held[]
}

/**
 * What is flagged, by map: the keys named, or every key when null. A record's
 * own values are flagged on the record, so here it has only where it sits.
 */
const FLAGGED: Record<string, readonly string[] | null> = {
  fields: null,
  choices: null,
  tables: null,
  records: ['$order'],
}

/** Flag a place as holding values set without sight of each other. Answers false when it is not one that is flagged. */
export function flagCollision(doc: Y.Doc, place: Place, candidates: Held[]): boolean {
  const keys = FLAGGED[place.map]
  if (keys === undefined || (keys !== null && !keys.includes(place.key))) return false
  if ([place.map, place.id, place.key].some((part) => part.includes('|')) || !entryAt(doc, place) || candidates.length === 0) return false
  doc.transact(() => {
    // A key of its own for each, so flags raised for two merges never replace one another.
    for (const each of candidates) collisionsMap(doc).set(`${prefixOf(place)}${makeId()}`, flagEntry(plain(each.value), each.by))
  })
  return true
}

/** Every place still in question. One whose entry is gone, or whose values no longer differ, is not listed. */
export function listCollisions(doc: Y.Doc): Collision[] {
  return openCollisions(doc).map(({ stored, ...open }) => (configPartAt(open) === undefined ? { ...open, standing: stored } : open))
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
    clearCollision(doc, place)
  })
}

const isKind = (value: unknown): value is FieldKind => typeof value === 'string' && (FIELD_KINDS as readonly string[]).includes(value)
