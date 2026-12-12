import { useSyncExternalStore } from 'react'

/**
 * Which open documents are being changed where they are used: their blocks
 * set up in place, with their structure beside. Kept outside any one view
 * because the document menu that asks for it sits on the tab and in the tree,
 * not inside the document. Never stored: it is
 * how this device is looking at the document, not something about it.
 */
const editing = new Set<string>()
const listeners = new Set<() => void>()

export function isEditing(documentId: string): boolean {
  return editing.has(documentId)
}

export function setEditing(documentId: string, on: boolean): void {
  if (on === editing.has(documentId)) return
  if (on) editing.add(documentId)
  else editing.delete(documentId)
  for (const listener of [...listeners]) listener()
}

export function subscribeEditing(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useEditing(documentId: string): boolean {
  return useSyncExternalStore(subscribeEditing, () => editing.has(documentId))
}
