import type * as Y from 'yjs'
import type { Found } from './history-flags'
import type { WrittenAt } from './history'
import { flagCollision } from '@mind-meld/document/collab/collisions'
import { flagConflict } from '@mind-meld/document/collab/records'

/** Record entries keep their bookkeeping under keys with this prefix, which no field id has. */
const BOOKKEEPING = '$'

/**
 * Put the values a merge chose between back in front of people. On a field of
 * a record both are flagged and neither is the record's value until someone
 * settles it. On a name, part of a configuration or a place, which must hold
 * something, the one the merge kept stands and both are flagged beside it.
 * Anything else a merge lost stays in the history alone.
 *
 * `writerOf` says who sent what was written where, as the history recorded them.
 * Answers how many places were flagged.
 */
export function flagCollisions(doc: Y.Doc, found: Found[], writerOf: (at: WrittenAt) => string): number {
  let flagged = 0
  doc.transact(() => {
    for (const each of found) {
      if (each.kind !== 'conflict' || !each.where || each.where.id === null) continue
      const { map, id, key } = each.where
      const candidates = [each.dropped, ...(each.kept ? [each.kept] : [])].map((written) => ({ value: written.value, by: writerOf(written) }))
      const value = map === 'records' && !key.startsWith(BOOKKEEPING)
      if (value ? flagConflict(doc, id, key, candidates) : flagCollision(doc, { map, id, key }, candidates)) flagged += 1
    }
  })
  return flagged
}
