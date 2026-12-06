import { describe, expect, it } from 'vitest'
import { toWebAddress } from './web-address'

describe('toWebAddress', () => {
  it('assumes https when no scheme is typed', () => {
    expect(toWebAddress(' example.com/page ')).toBe('https://example.com/page')
  })

  it('keeps an http or https address', () => {
    expect(toWebAddress('http://example.com')).toBe('http://example.com/')
  })

  it('refuses other schemes and plain words', () => {
    expect(toWebAddress('javascript:alert(1)')).toBeUndefined()
    expect(toWebAddress('mailto:someone@example.com')).toBeUndefined()
    expect(toWebAddress('hello')).toBeUndefined()
  })
})
