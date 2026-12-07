import { describe, expect, it } from 'vitest'
import { buildHash, parseHash } from './router'

describe('parseHash', () => {
  it('reads a document route', () => {
    expect(parseHash('#/c1/doc/abc123')).toEqual({ collectionId: 'c1', type: 'doc', id: 'abc123' })
  })

  it('treats the root, unknown types and links without a collection as no route', () => {
    const empty = { collectionId: null, type: null, id: null }
    expect(parseHash('')).toEqual(empty)
    expect(parseHash('#/')).toEqual(empty)
    expect(parseHash('#/c1/wat/abc')).toEqual(empty)
    expect(parseHash('#/c1/note/abc')).toEqual(empty)
    expect(parseHash('#/c1/doc')).toEqual(empty)
    expect(parseHash('#/doc/abc123')).toEqual(empty)
  })

  it('reads the settings page', () => {
    expect(parseHash('#/settings')).toEqual({ collectionId: null, type: null, id: null, page: 'settings' })
    expect(parseHash('#/settings/doc/abc').page).toBeUndefined()
  })

  it('reads a record opened inside a document', () => {
    expect(parseHash('#/c1/doc/abc123/r%2F1')).toEqual({ collectionId: 'c1', type: 'doc', id: 'abc123', record: 'r/1' })
  })

  it('decodes escaped ids', () => {
    expect(parseHash('#/c1/doc/a%2Fb').id).toBe('a/b')
  })
})

describe('buildHash', () => {
  it('round-trips through parseHash', () => {
    const route = { collectionId: 'c 1', type: 'doc', id: 'list 1' } as const
    expect(parseHash(buildHash(route))).toEqual(route)
  })

  it('round-trips a record through parseHash', () => {
    const route = { collectionId: 'c1', type: 'doc', id: 'd1', record: 'r 1' } as const
    expect(parseHash(buildHash(route))).toEqual(route)
  })

  it('builds the settings page', () => {
    expect(buildHash({ page: 'settings' })).toBe('#/settings')
  })

  it('falls back to the root when incomplete', () => {
    expect(buildHash({})).toBe('#/')
    expect(buildHash({ type: 'doc', id: 'abc123' })).toBe('#/')
    expect(buildHash({ collectionId: 'c1', type: 'doc' })).toBe('#/')
  })

  it('round-trips a screen, the record it shows and the values it is narrowed to', () => {
    const narrowed = { collectionId: 'c1', type: 'doc', id: 'd1', screen: 'orders-for-person', where: { 'o-restaurant': 'r1', 'o-who': 'Sam Smith/Jr', 'o-active': true, 'o-note': null } } as const
    expect(parseHash(buildHash(narrowed))).toEqual(narrowed)
    const record = { collectionId: 'c1', type: 'doc', id: 'd1', screen: 'restaurant', record: 'r 1' } as const
    expect(buildHash(record)).toBe('#/c1/doc/d1/~restaurant/r%201')
    expect(parseHash(buildHash(record))).toEqual(record)
  })

  it('reads a screen whose values cannot be read as the screen alone', () => {
    expect(parseHash('#/c1/doc/d1/~orders?w=nonsense')).toEqual({ collectionId: 'c1', type: 'doc', id: 'd1', screen: 'orders' })
  })
})
