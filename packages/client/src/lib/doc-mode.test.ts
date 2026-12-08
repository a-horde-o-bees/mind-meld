import { describe, expect, it } from 'vitest'
import { modeOf, setMode } from './doc-mode'
import { isHistoryOpen, setHistoryOpen } from './history-open'
import { isShaping, setShaping } from './shaping'

describe('the face of a document on screen', () => {
  it('is its views until another is chosen, and one document does not choose for another', () => {
    setMode('mode-a', 'shape')
    expect(modeOf('mode-a')).toBe('shape')
    expect(modeOf('mode-b')).toBe('view')
  })

  it('stops changing the document in place when history is chosen, and leaves history when changing it is', () => {
    setMode('mode-c', 'shape')
    setMode('mode-c', 'history')
    expect(modeOf('mode-c')).toBe('history')
    expect(isShaping('mode-c')).toBe(false)
    setMode('mode-c', 'shape')
    expect(modeOf('mode-c')).toBe('shape')
    expect(isHistoryOpen('mode-c')).toBe(false)
  })

  it('leaves both when a view is chosen', () => {
    setShaping('mode-d', true)
    setHistoryOpen('mode-d', true)
    setMode('mode-d', 'view')
    expect(modeOf('mode-d')).toBe('view')
    expect(isShaping('mode-d')).toBe(false)
    expect(isHistoryOpen('mode-d')).toBe(false)
  })
})
