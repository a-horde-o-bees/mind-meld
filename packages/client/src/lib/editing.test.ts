import { describe, expect, it, vi } from 'vitest'
import { isEditing, setEditing, subscribeEditing } from './editing'

describe('editing', () => {
  it('is off for a document until asked for, and one document does not turn it on for another', () => {
    setEditing('editing-a', true)
    expect(isEditing('editing-a')).toBe(true)
    expect(isEditing('editing-b')).toBe(false)
    setEditing('editing-a', false)
    expect(isEditing('editing-a')).toBe(false)
  })

  it('tells a view only when something changed', () => {
    const listener = vi.fn()
    const stop = subscribeEditing(listener)
    setEditing('editing-c', true)
    setEditing('editing-c', true)
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    setEditing('editing-c', false)
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
