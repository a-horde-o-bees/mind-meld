import * as Y from 'yjs'
import { makeId } from '../lib/id'
import { clearPlaceConflict, conflictsMap, entryAt, conflictEntry, openPlaceConflicts, plain, prefixOf, same, configPartAt, type Held, type Place } from './conflict-entries'
import { CHANGEABLE_KINDS, FIELD_KINDS, getField, setFieldKind, type FieldKind } from './records'

/**
 * Names, configuration and places that two people set without seeing each other's.
 * The room copies both here as it combines them, and they stay until someone
 * says which holds. Configuration in conflict takes no effect meanwhile, as
 * `conflict-entries.ts` names them. A name, a kind or a place has to hold
 * something for the document to be drawn, so what Yjs kept stands there.
 */

export type { Place }

export interface PlaceConflict extends Place {
  /** Only where what combining kept stands meanwhile, as at a name, a kind or a place: what the document holds there now. */
  standing?: unknown
  /** Every value set there, what is stored among them, each with the writer the room recorded setting it. */
  candidates: Held[]
}

/** What can be in conflict in one kind of document, by map: the keys named, or every key when null. */
export type ConflictingPlaces = Readonly<Record<string, readonly string[] | null>>

/**
 * What can be in conflict in a document. A record's own values are in
 * conflict on the record, so here it has only where it sits.
 */
export const DOCUMENT_PLACES: ConflictingPlaces = {
  fields: null,
  choices: null,
  tables: null,
  records: ['$order'],
}

/** Put a place in conflict, holding values set without sight of each other. Answers false when it is not one that can be in `places`. */
export function addPlaceConflict(doc: Y.Doc, place: Place, candidates: Held[], places: ConflictingPlaces = DOCUMENT_PLACES): boolean {
  const keys = places[place.map]
  if (keys === undefined || (keys !== null && !keys.includes(place.key))) return false
  if ([place.map, place.id, place.key].some((part) => part.includes('|')) || !entryAt(doc, place) || candidates.length === 0) return false
  doc.transact(() => {
    // A key of its own for each, so the entries of two combinings never replace one another.
    for (const each of candidates) conflictsMap(doc).set(`${prefixOf(place)}${makeId()}`, conflictEntry(plain(each.value), each.by))
  })
  return true
}

/** Every place still in question. One whose entry is gone, or whose values no longer differ, is not listed. */
export function listPlaceConflicts(doc: Y.Doc): PlaceConflict[] {
  return openPlaceConflicts(doc).map(({ stored, ...open }) => (configPartAt(open) === undefined ? { ...open, standing: stored } : open))
}

/** Say which value holds at a place, and end its conflict. */
export function settlePlaceConflict(doc: Y.Doc, place: Place, value: unknown): void {
  const entry = entryAt(doc, place)
  doc.transact(() => {
    if (entry && !same(plain(entry.get(place.key)), value)) {
      // A field's kind decides how its values read, so it is changed the way the app changes it.
      if (place.map === 'fields' && place.key === 'kind' && isKind(value) && CHANGEABLE_KINDS.includes(value) && CHANGEABLE_KINDS.includes(getField(doc, place.id)?.kind ?? 'richtext')) setFieldKind(doc, place.id, value)
      else if (value === null) entry.delete(place.key)
      else entry.set(place.key, value)
    }
    clearPlaceConflict(doc, place)
  })
}

const isKind = (value: unknown): value is FieldKind => typeof value === 'string' && (FIELD_KINDS as readonly string[]).includes(value)
