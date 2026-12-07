import { describe, expect, it, vi } from 'vitest'
import { isHistoryOpen, setHistoryOpen, subscribeHistoryOpen } from './history-open'

describe('a document showing its history', () => {
  it('does so only once asked, and one document does not open it for another', () => {
    setHistoryOpen('history-a', true)
    expect(isHistoryOpen('history-a')).toBe(true)
    expect(isHistoryOpen('history-b')).toBe(false)
    setHistoryOpen('history-a', false)
    expect(isHistoryOpen('history-a')).toBe(false)
  })

  it('tells a view only when something changed', () => {
    const listener = vi.fn()
    const stop = subscribeHistoryOpen(listener)
    setHistoryOpen('history-c', true)
    setHistoryOpen('history-c', true)
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    setHistoryOpen('history-c', false)
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
