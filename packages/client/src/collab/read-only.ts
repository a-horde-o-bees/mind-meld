import { createContext, useContext, useEffect } from 'react'
import * as Y from 'yjs'

class EveryOrigin extends Set<unknown> {
  override has(): boolean {
    return true
  }
}

/**
 * Undo every change made on this device, as it is made.
 *
 * The server already drops a reader's updates, but the local copy would keep
 * them and show the reader a document nobody else has. Reverting at the
 * document, rather than disabling controls view by view, holds for any
 * interface drawn over it. Changes arriving from the server or the local cache
 * are not local transactions and pass through untouched.
 */
export function guardReadOnly(doc: Y.Doc): () => void {
  const guard: Y.UndoManager = new Y.UndoManager(doc, {
    captureTimeout: 0,
    // The revert is itself a local transaction, made under the guard's own
    // origin; capturing it would have the guard undo its own undo.
    captureTransaction: (transaction) => transaction.local && transaction.origin !== guard,
    // An UndoManager only tracks origins it is told about, and every editor
    // writes under its own.
    trackedOrigins: new EveryOrigin(),
  })

  const revert = (event: { type: 'undo' | 'redo' }) => {
    if (event.type !== 'undo') return
    guard.undo()
    guard.clear()
  }
  guard.on('stack-item-added', revert)

  return () => {
    guard.off('stack-item-added', revert)
    guard.destroy()
  }
}

export function useReadOnlyGuard(doc: Y.Doc | null, readOnly: boolean): void {
  useEffect(() => {
    if (doc && readOnly) return guardReadOnly(doc)
  }, [doc, readOnly])
}

const ReadOnly = createContext(false)

export const ReadOnlyProvider = ReadOnly.Provider

/** Whether the document on screen is one this account can only read. */
export function useReadOnly(): boolean {
  return useContext(ReadOnly)
}
