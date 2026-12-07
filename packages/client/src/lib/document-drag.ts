import { useSyncExternalStore } from 'react'
import type * as Y from 'yjs'
import type { CollectionItem } from './types'

/**
 * What is being dragged out of a collection's tree. The browser hides a
 * drag's payload until the drop, so another collection can only decide
 * whether to take it by reading it from here.
 */
export interface TreeDrag {
  collectionId: string
  /** The dragged document with its collection's index, or null while a folder is dragged. */
  document: { item: CollectionItem; index: Y.Doc } | null
}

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
 * another collection never reaches the tree: a document can land on the
 * collection as a whole, and nothing can land on one of its rows.
 */
export function dropVerdict(drag: TreeDrag | null, over: { id: string; writable: boolean }): 'own' | 'accept' | 'refuse' {
  if (!drag || drag.collectionId === over.id) return 'own'
  return drag.document && over.writable ? 'accept' : 'refuse'
}
