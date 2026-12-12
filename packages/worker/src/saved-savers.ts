import type * as Y from 'yjs'
import { keptTouched, recordSavers } from '@mind-meld/document/collab/saved-blocks'
import type { WrittenAt } from './history'

/**
 * Who saved each of a collection's saved blocks, kept in its index by its
 * room. An app or an agent saves a block by writing it into the index, and
 * any editor's app can write there whatever it likes, so who saved one is
 * never taken from what was written: the room records it from who its
 * history says sent what the block holds, and writes it again over anything
 * anyone else writes in its place. The history keeps who sent everything the
 * index holds, so the record is worked out afresh and needs no storage of its
 * own.
 *
 * Free of Worker-runtime imports, so it runs against plain documents in tests.
 */
export class SavedSavers {
  /** Saved blocks someone other than the room changed since the last check, by id. */
  private touched = new Set<string>()

  /** Watch every change to `index`. `own` says whether the room wrote it itself. */
  watch(index: Y.Doc, own: (origin: unknown) => boolean): void {
    index.on('afterTransaction', (tr: Y.Transaction) => {
      if (own(tr.origin)) return
      for (const id of keptTouched(index, tr)) this.touched.add(id)
    })
  }

  /** Record who saved the saved blocks changed since the last check. Call it from inside the room's own writing. */
  check(index: Y.Doc, writerAt: (at: WrittenAt) => string): void {
    if (this.touched.size === 0) return
    const ids = this.touched
    this.touched = new Set()
    recordSavers(index, writerAt, ids)
  }

  /** Record who saved every saved block, after a sleep in which a change may have been saved without being checked. Call it from inside the room's own writing. */
  review(index: Y.Doc, writerAt: (at: WrittenAt) => string): void {
    this.touched = new Set()
    recordSavers(index, writerAt)
  }
}
