import * as Y from 'yjs'

/**
 * Lay out what `doc` holds the one way its state alone decides, so that it
 * encodes to the same bytes however it came to hold it. Answers how many
 * structs it merged away.
 *
 * Yjs merges neighbouring structs only where a transaction touched them, so a
 * document that took its changes one by one and one that loaded them at once
 * can hold the same state in structs split differently, and encode to lengths
 * a few bytes apart. A figure measured on one copy and stored by another is
 * then not exact. This merges every pair Yjs itself would merge, over the
 * whole document, with Yjs's own loop (`tryToMergeWithLefts` in
 * `utils/Transaction.js`, which the package does not export), as it is in
 * yjs 13.6.32 (`normalize.test.ts` fails if what it relies on changes).
 * Nothing the document holds, reads or syncs changes.
 */
export function normalize(doc: Y.Doc): number {
  let merged = 0
  for (const structs of doc.store.clients.values()) {
    for (let index = structs.length - 1; index > 0; ) {
      const count = mergeWithLefts(structs, index)
      merged += count
      index -= 1 + count
    }
  }
  return merged
}

function mergeWithLefts(structs: (Y.Item | Y.GC)[], pos: number): number {
  let right = structs[pos]!
  let left = structs[pos - 1]!
  let index = pos
  for (; index > 0; right = left, left = structs[--index - 1]!) {
    if (left.deleted === right.deleted && left.constructor === right.constructor && left.mergeWith(right as Y.Item & Y.GC)) {
      // A map keeps its newest item under each key, which must not be one merged away.
      if (right instanceof Y.Item && right.parentSub !== null && (right.parent as Y.AbstractType<unknown>)._map.get(right.parentSub) === right) {
        ;(right.parent as Y.AbstractType<unknown>)._map.set(right.parentSub, left as Y.Item)
      }
      continue
    }
    break
  }
  const count = pos - index
  if (count > 0) structs.splice(pos + 1 - count, count)
  return count
}
