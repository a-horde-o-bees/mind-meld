import { describe, expect, it } from 'vitest'
import { modeOf, setMode } from './doc-mode'
import { isHistoryOpen, setHistoryOpen } from './history-open'
import { isEditing, setEditing } from './editing'

describe('the face of a document on screen', () => {
  it('is its blocks until another is chosen, and one document does not choose for another', () => {
    setMode('mode-a', 'edit')
    expect(modeOf('mode-a')).toBe('edit')
    expect(modeOf('mode-b')).toBe('view')
  })

  it('stops changing the document in place when history is chosen, and leaves history when changing it is', () => {
    setMode('mode-c', 'edit')
    setMode('mode-c', 'history')
    expect(modeOf('mode-c')).toBe('history')
    expect(isEditing('mode-c')).toBe(false)
    setMode('mode-c', 'edit')
    expect(modeOf('mode-c')).toBe('edit')
    expect(isHistoryOpen('mode-c')).toBe(false)
  })

  it('leaves both when a view is chosen', () => {
    setEditing('mode-d', true)
    setHistoryOpen('mode-d', true)
    setMode('mode-d', 'view')
    expect(modeOf('mode-d')).toBe('view')
    expect(isEditing('mode-d')).toBe(false)
    expect(isHistoryOpen('mode-d')).toBe(false)
  })
})
