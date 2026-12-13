import * as Y from 'yjs'

/**
 * Holding a large document in less memory, changing nothing it holds or
 * encodes to.
 *
 * Yjs reads the values of an item by pushing onto an empty array, and V8
 * gives the first push room for seventeen, so an item holding one value keeps
 * sixteen empty slots: for a document of many short records, about a fifth of
 * its memory. A copy of the array has exactly its length. This reaches into
 * Yjs's own structures, as they are in yjs 13.6.32, and skips anything not
 * shaped exactly as expected (`slim.test.ts` fails if they change).
 */

const slimmed = new WeakSet<Y.Doc>()

function cut(item: Y.Item): void {
  const content = item.content as unknown as { arr?: unknown }
  if (item.content instanceof Y.ContentAny && Array.isArray(content.arr)) content.arr = content.arr.slice()
}

/**
 * Hold `doc` in less memory from here on: everything it holds now, and what
 * each change adds as it is made. Nothing it holds, reads or encodes changes.
 */
export function slim(doc: Y.Doc): void {
  if (slimmed.has(doc)) return
  slimmed.add(doc)
  for (const structs of doc.store.clients.values()) for (const struct of structs) if (struct instanceof Y.Item) cut(struct)
  doc.on('afterTransactionCleanup', (tr: Y.Transaction) => {
    for (const [client, clock] of tr.afterState) {
      const before = tr.beforeState.get(client) ?? 0
      if (clock === before) continue
      const structs = doc.store.clients.get(client)
      if (!structs) continue
      for (let index = Y.findIndexSS(structs, before); index < structs.length; index++) {
        const struct = structs[index]
        if (struct instanceof Y.Item) cut(struct)
      }
    }
  })
}
