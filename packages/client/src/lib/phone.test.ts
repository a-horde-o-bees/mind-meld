import { describe, expect, it } from 'vitest'
import { parseHash } from './router'
import { phonePane } from './phone'

describe('phonePane', () => {
  it('shows the tree at the root address', () => {
    expect(phonePane(parseHash('#/'))).toBe('tree')
  })

  it('shows the file when the address names a document', () => {
    expect(phonePane(parseHash('#/c1/document/d1'))).toBe('file')
  })

  it('gives settings the whole screen too', () => {
    expect(phonePane(parseHash('#/settings'))).toBe('file')
  })

  it("gives a collection's history the whole screen", () => {
    expect(phonePane(parseHash('#/history/c1'))).toBe('file')
  })
})
