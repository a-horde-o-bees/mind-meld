import type * as Y from 'yjs'
import type { Found } from './history-flags'
import { flagConflict } from './typed-layer'

/** Record entries keep their bookkeeping under keys with this prefix, which no field id has. */
const BOOKKEEPING = '$'

/**
 * Put the values a merge chose between back in front of people: both are
 * flagged on the field they were written to, and neither is the record's
 * value until someone settles it. Only values of records are flagged this
 * way; anything else a merge lost stays in the history alone.
 *
 * `nameOf` says who writes under a number, or null when nobody knows.
 * Answers how many fields were flagged.
 */
export function flagCollisions(doc: Y.Doc, found: Found[], nameOf: (client: number) => string | null): number {
  let flagged = 0
  doc.transact(() => {
    for (const each of found) {
      if (each.kind !== 'conflict' || each.where?.map !== 'records' || each.where.id === null || each.where.key.startsWith(BOOKKEEPING)) continue
      const candidates = [each.dropped, ...(each.kept ? [each.kept] : [])].map((written) => ({ value: written.value, by: nameOf(written.client) }))
      if (flagConflict(doc, each.where.id, each.where.key, candidates)) flagged += 1
    }
  })
  return flagged
}
