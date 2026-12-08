import { useSyncExternalStore } from 'react'

/**
 * Which of a document's views this device shows, by document. It is how one
 * person is looking at the document, so it is kept on the device and never in
 * the document, where it would move everyone else.
 */
const chosen = new Map<string, string>()
const listeners = new Set<() => void>()
const key = (documentId: string) => `mind-meld:view:${documentId}`

function remembered(documentId: string): string | null {
  try {
    return localStorage.getItem(key(documentId))
  } catch {
    return null
  }
}

export function chosenView(documentId: string): string | null {
  return chosen.get(documentId) ?? remembered(documentId)
}

export function chooseView(documentId: string, view: string): void {
  if (chosenView(documentId) === view) return
  chosen.set(documentId, view)
  try {
    localStorage.setItem(key(documentId), view)
  } catch {
    // Without storage the choice lasts as long as the page.
  }
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useChosenView(documentId: string): string | null {
  return useSyncExternalStore(subscribe, () => chosenView(documentId))
}
