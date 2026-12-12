import { useEffect, useState } from 'react'
import type * as Y from 'yjs'
import { touchListed } from '@mind-meld/document/collab/collection-list'
import type { DocHandle } from './docs'

/**
 * Call back for each change made to a document now: `true` for one made on
 * this device, `false` for one arriving from someone else as they make it.
 * What the local cache and a reconnect bring in was made earlier, and is
 * neither.
 */
export function watchEdits(doc: Y.Doc, arrivingLive: (origin: unknown) => boolean, onEdit: (local: boolean) => void): () => void {
  const heard = (_update: Uint8Array, origin: unknown, _doc: Y.Doc, transaction: Y.Transaction) => {
    if (transaction.local) onEdit(true)
    else if (arrivingLive(origin)) onEdit(false)
  }
  doc.on('update', heard)
  return () => doc.off('update', heard)
}

const REDRAW_MS = 30_000

/**
 * When the open document last changed. Changes made here are also recorded on
 * the document's entry in its collection's list, which is where every other screen,
 * and every other person, reads the time from.
 */
export function useLastEdit(handle: DocHandle, listDoc: Y.Doc, listedId: string, recorded: number, readOnly: boolean): number {
  const [seen, setSeen] = useState(0)
  const [, redraw] = useState(0)

  useEffect(() => {
    setSeen(0)
    return watchEdits(
      handle.doc,
      (origin) => origin === handle.provider && handle.provider.synced,
      (local) => {
        // A reader's change is undone as it is made.
        if (local && readOnly) return
        setSeen(Date.now())
        if (local) touchListed(listDoc, listedId)
      },
    )
  }, [handle, listDoc, listedId, readOnly])

  // The time is shown as how long ago, which changes without the document doing so.
  useEffect(() => {
    const timer = setInterval(() => redraw((count) => count + 1), REDRAW_MS)
    return () => clearInterval(timer)
  }, [])

  return Math.max(seen, recorded)
}
