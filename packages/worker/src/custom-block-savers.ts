import type * as Y from 'yjs'
import { customBlocksTouched, recordSavers } from '@mind-meld/core/collab/custom-blocks'
import type { WrittenAt } from './history'

/**
 * Who saved each of a collection's custom blocks, kept in its list by its
 * room. An app or an agent saves a block by writing it into the list, and
 * any editor's app can write there whatever it likes, so who saved one is
 * never taken from what was written: the room records it from who its
 * history says sent what the block holds, and writes it again over anything
 * anyone else writes in its place. The history keeps who sent everything the
 * list holds, so the record is worked out afresh and needs no storage of its
 * own.
 *
 * Free of Worker-runtime imports, so it runs against plain documents in tests.
 */
export class CustomBlockSavers {
  /** Custom blocks someone other than the room changed since the last check, by id. */
  private touched = new Set<string>()

  /** Watch every change to `list`. `own` says whether the room wrote it itself. */
  watch(list: Y.Doc, own: (origin: unknown) => boolean): void {
    list.on('afterTransaction', (tr: Y.Transaction) => {
      if (own(tr.origin)) return
      for (const id of customBlocksTouched(list, tr)) this.touched.add(id)
    })
  }

  /** Record who saved the custom blocks changed since the last check. Call it from inside the room's own writing. */
  check(list: Y.Doc, writerAt: (at: WrittenAt) => string): void {
    if (this.touched.size === 0) return
    const ids = this.touched
    this.touched = new Set()
    recordSavers(list, writerAt, ids)
  }

  /** Record who saved every custom block, after a sleep in which a change may have been saved without being checked. Call it from inside the room's own writing. */
  review(list: Y.Doc, writerAt: (at: WrittenAt) => string): void {
    this.touched = new Set()
    recordSavers(list, writerAt)
  }
}
