import { describe, expect, it, vi } from 'vitest'
import { isShaping, setShaping, subscribeShaping } from './shaping'

describe('shaping', () => {
  it('is off for a document until asked for, and one document does not turn it on for another', () => {
    setShaping('shaping-a', true)
    expect(isShaping('shaping-a')).toBe(true)
    expect(isShaping('shaping-b')).toBe(false)
    setShaping('shaping-a', false)
    expect(isShaping('shaping-a')).toBe(false)
  })

  it('tells a view only when something changed', () => {
    const listener = vi.fn()
    const stop = subscribeShaping(listener)
    setShaping('shaping-c', true)
    setShaping('shaping-c', true)
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    setShaping('shaping-c', false)
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
