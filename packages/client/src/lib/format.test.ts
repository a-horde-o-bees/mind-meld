import { describe, expect, it } from 'vitest'
import { initials, relativeTime } from './format'

describe('initials', () => {
  it('uses first and last name', () => {
    expect(initials('Ana Lee')).toBe('AL')
    expect(initials('Ana Maria Lee')).toBe('AL')
  })

  it('falls back for single words and empty names', () => {
    expect(initials('ana')).toBe('AN')
    expect(initials('   ')).toBe('?')
  })
})

describe('relativeTime', () => {
  const now = Date.parse('2026-08-21T12:00:00Z')

  it('describes the recent past and future', () => {
    expect(relativeTime(now - 1000, now)).toBe('just now')
    expect(relativeTime(now - 5 * 60_000, now)).toMatch(/5 minutes ago/)
    expect(relativeTime(now + 2 * 60 * 60_000, now)).toMatch(/in 2 hours/)
  })

  it('returns nothing for a missing timestamp', () => {
    expect(relativeTime(0, now)).toBe('')
  })
})
