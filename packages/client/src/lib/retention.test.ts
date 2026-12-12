import { describe, expect, it } from 'vitest'
import { parseRetention } from './retention'

describe('a typed number of days of history', () => {
  it('is a whole number of days, zero included', () => {
    expect(parseRetention('365')).toBe(365)
    expect(parseRetention(' 0 ')).toBe(0)
    expect(parseRetention('3650')).toBe(3650)
  })

  it('is refused when empty, fractional, negative or past the most the server keeps', () => {
    for (const typed of ['', '1.5', '-1', 'many', '3651']) expect(parseRetention(typed)).toBeNull()
  })
})
