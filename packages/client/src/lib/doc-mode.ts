import { isHistoryOpen, setHistoryOpen, useHistoryOpen } from './history-open'
import { isShaping, setShaping, useShaping } from './shaping'

/**
 * Which face of a document is on screen: what its views show, its shape being
 * edited, or its history. One is shown at a time, so choosing one leaves the
 * others.
 */
export type DocMode = 'view' | 'shape' | 'history'

export function modeOf(documentId: string): DocMode {
  if (isHistoryOpen(documentId)) return 'history'
  return isShaping(documentId) ? 'shape' : 'view'
}

export function setMode(documentId: string, mode: DocMode): void {
  setShaping(documentId, mode === 'shape')
  setHistoryOpen(documentId, mode === 'history')
}

export function useMode(documentId: string): DocMode {
  const history = useHistoryOpen(documentId)
  const shaping = useShaping(documentId)
  return history ? 'history' : shaping ? 'shape' : 'view'
}
