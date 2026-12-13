import type * as Y from 'yjs'
import type { Loss } from './history-lost'
import type { WrittenAt } from './history'
import { addPlaceConflict, DOCUMENT_PLACES, type ConflictingPlaces } from '@mind-meld/core/collab/place-conflicts'
import { addConflict } from '@mind-meld/core/collab/records'

/** Record entries keep their bookkeeping under keys with this prefix, which no field id has. */
const BOOKKEEPING = '$'

/**
 * Put the values combining chose between back in front of people. On a field of
 * a record both are kept as a conflict and neither is the record's value until someone
 * settles it. On a name, part of a configuration or a place, the one combining
 * kept is stored and both are kept as a conflict beside it: a document reads a
 * name or a place as what is stored meanwhile, and a collection's contents read
 * the part as having no value.
 * Anything else combining lost stays in the history alone.
 *
 * `writerOf` says who sent what was written where, as the history recorded them,
 * and `places` what can be in conflict in this kind of document: a collection's
 * list keeps its own. Answers how many places were put in conflict.
 */
export function addConflicts(doc: Y.Doc, found: Loss[], writerOf: (at: WrittenAt) => string, places: ConflictingPlaces = DOCUMENT_PLACES): number {
  let added = 0
  doc.transact(() => {
    for (const each of found) {
      if (each.kind !== 'conflict' || !each.where || each.where.id === null) continue
      const { map, id, key } = each.where
      const candidates = [each.dropped, ...(each.kept ? [each.kept] : [])].map((written) => ({ value: written.value, by: writerOf(written) }))
      const value = map === 'records' && !key.startsWith(BOOKKEEPING)
      if (value ? addConflict(doc, id, key, candidates) : addPlaceConflict(doc, { map, id, key }, candidates, places)) added += 1
    }
  })
  return added
}
