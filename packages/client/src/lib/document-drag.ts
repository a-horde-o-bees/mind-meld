import { useSyncExternalStore } from 'react'
import type * as Y from 'yjs'
import type { ReadFolder } from '@mind-meld/core/collab/collection-channel'
import type { ReadDocument } from '@mind-meld/core/collab/collection-channel'

/**
 * What is being dragged out of a collection's tree. The browser hides a
 * drag's payload until the drop, so another collection can only decide
 * whether to take it by reading it from here.
 */
export interface TreeDrag {
  collectionId: string
  /** The list of the collection it is dragged out of. */
  list: Y.Doc
  entry: Entry
}

/** A document, or a folder standing for itself and everything under it. */
export type Entry = { kind: 'doc'; listed: ReadDocument } | { kind: 'folder'; folder: ReadFolder }

let current: TreeDrag | null = null
const listeners = new Set<() => void>()

export function setTreeDrag(next: TreeDrag | null): void {
  if (next === current) return
  current = next
  for (const listener of [...listeners]) listener()
}

export function getTreeDrag(): TreeDrag | null {
  return current
}

export function useTreeDrag(): TreeDrag | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current,
  )
}

/**
 * What a collection does with a drag that is over it. `own` leaves the drag to
 * the collection's tree, which reorders and files into folders. A drag from
 * another collection never reaches the tree: a document or a folder can land
 * on the collection as a whole, and nothing can land on one of its rows.
 */
export function dropVerdict(drag: TreeDrag | null, over: { id: string; writable: boolean }): 'own' | 'accept' | 'refuse' {
  if (!drag || drag.collectionId === over.id) return 'own'
  return over.writable ? 'accept' : 'refuse'
}
