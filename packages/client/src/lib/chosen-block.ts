import { useSyncExternalStore } from 'react'

/**
 * Which block this device opens each document on. It is how one person is
 * looking at the document, so it is kept on the device and never in the
 * document, where it would move everyone else.
 */
const chosen = new Map<string, string>()
const listeners = new Set<() => void>()
const key = (documentId: string) => `mind-meld:block:${documentId}`

function remembered(documentId: string): string | null {
  try {
    return localStorage.getItem(key(documentId))
  } catch {
    return null
  }
}

export function chosenBlock(documentId: string): string | null {
  return chosen.get(documentId) ?? remembered(documentId)
}

export function chooseBlock(documentId: string, block: string): void {
  if (chosenBlock(documentId) === block) return
  chosen.set(documentId, block)
  try {
    localStorage.setItem(key(documentId), block)
  } catch {
    // Without storage the choice lasts as long as the page.
  }
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useChosenBlock(documentId: string): string | null {
  return useSyncExternalStore(subscribe, () => chosenBlock(documentId))
}
