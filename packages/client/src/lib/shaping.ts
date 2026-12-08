import { useSyncExternalStore } from 'react'

/**
 * Which open documents are being changed where they are used: their blocks
 * set up in place, with their data model beside. Kept outside any one view
 * because the document menu that asks for it sits on the tab and in the tree,
 * not inside the document. Never stored: it is
 * how this device is looking at the document, not something about it.
 */
const shaping = new Set<string>()
const listeners = new Set<() => void>()

export function isShaping(documentId: string): boolean {
  return shaping.has(documentId)
}

export function setShaping(documentId: string, on: boolean): void {
  if (on === shaping.has(documentId)) return
  if (on) shaping.add(documentId)
  else shaping.delete(documentId)
  for (const listener of [...listeners]) listener()
}

export function subscribeShaping(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useShaping(documentId: string): boolean {
  return useSyncExternalStore(subscribeShaping, () => shaping.has(documentId))
}
