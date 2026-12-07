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

  it('round-trips a group opened under a record, and one under none', () => {
    const under = { collectionId: 'c1', type: 'doc', id: 'd1', record: 'r1', group: { via: 'o-restaurant', value: 'Sam Smith/Jr' } } as const
    expect(buildHash(under)).toBe('#/c1/doc/d1/r1/o-restaurant/Sam%20Smith%2FJr')
    expect(parseHash(buildHash(under))).toEqual(under)
    const alone = { collectionId: 'c1', type: 'doc', id: 'd1', group: { via: 'f-orders', value: 'Sam' } } as const
    expect(buildHash(alone)).toBe('#/c1/doc/d1/-/f-orders/Sam')
    expect(parseHash(buildHash(alone))).toEqual(alone)
  })
})
