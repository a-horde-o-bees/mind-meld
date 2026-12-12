import { isHistoryOpen, setHistoryOpen, useHistoryOpen } from './history-open'
import { isEditing, setEditing, useEditing } from './editing'

/**
 * Which face of a document is on screen: what its blocks show, its structure being
 * edited, or its history. One is shown at a time, so choosing one leaves the
 * others.
 */
export type DocMode = 'view' | 'edit' | 'history'

export function modeOf(documentId: string): DocMode {
  if (isHistoryOpen(documentId)) return 'history'
  return isEditing(documentId) ? 'edit' : 'view'
}

export function setMode(documentId: string, mode: DocMode): void {
  setEditing(documentId, mode === 'edit')
  setHistoryOpen(documentId, mode === 'history')
}

export function useMode(documentId: string): DocMode {
  const history = useHistoryOpen(documentId)
  const editing = useEditing(documentId)
  return history ? 'history' : editing ? 'edit' : 'view'
}
