import { useSyncExternalStore } from 'react'

/**
 * Which open documents show their history in place of themselves. Kept outside
 * any one view because the menu that asks for it and the tab that marks it sit
 * outside the document. Never stored: it is how this device is looking at the
 * document, not something about it.
 */
const open = new Set<string>()
const listeners = new Set<() => void>()

export function isHistoryOpen(documentId: string): boolean {
  return open.has(documentId)
}

export function setHistoryOpen(documentId: string, on: boolean): void {
  if (on === open.has(documentId)) return
  if (on) open.add(documentId)
  else open.delete(documentId)
  for (const listener of [...listeners]) listener()
}

export function subscribeHistoryOpen(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useHistoryOpen(documentId: string | null): boolean {
  return useSyncExternalStore(subscribeHistoryOpen, () => documentId !== null && open.has(documentId))
}
