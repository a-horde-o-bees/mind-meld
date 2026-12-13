import { afterEach, describe, expect, it, vi } from 'vitest'
import { address, buildHash, parseHash } from './router'

describe('parseHash', () => {
  it('reads a document route', () => {
    expect(parseHash('#/c1/document/abc123')).toEqual({ collectionId: 'c1', type: 'document', id: 'abc123' })
  })

  it('treats the root, unknown types and links without a collection as no route', () => {
    const empty = { collectionId: null, type: null, id: null }
    expect(parseHash('')).toEqual(empty)
    expect(parseHash('#/')).toEqual(empty)
    expect(parseHash('#/c1/wat/abc')).toEqual(empty)
    expect(parseHash('#/c1/note/abc')).toEqual(empty)
    expect(parseHash('#/c1/document')).toEqual(empty)
    expect(parseHash('#/document/abc123')).toEqual(empty)
  })

  it('reads no document from an address under the earlier name', () => {
    expect(parseHash('#/c1/doc/abc123')).toEqual({ collectionId: null, type: null, id: null })
  })

  it('reads the settings page', () => {
    expect(parseHash('#/settings')).toEqual({ collectionId: null, type: null, id: null, page: 'settings' })
    expect(parseHash('#/settings/document/abc').page).toBeUndefined()
  })

  it('reads a record opened inside a document', () => {
    expect(parseHash('#/c1/document/abc123/r%2F1')).toEqual({ collectionId: 'c1', type: 'document', id: 'abc123', record: 'r/1' })
  })

  it('decodes escaped ids', () => {
    expect(parseHash('#/c1/document/a%2Fb').id).toBe('a/b')
  })
})

describe('buildHash', () => {
  it('round-trips through parseHash', () => {
    const route = { collectionId: 'c 1', type: 'document', id: 'list 1' } as const
    expect(parseHash(buildHash(route))).toEqual(route)
  })

  it('round-trips a record through parseHash', () => {
    const route = { collectionId: 'c1', type: 'document', id: 'd1', record: 'r 1' } as const
    expect(parseHash(buildHash(route))).toEqual(route)
  })

  it('builds the settings page', () => {
    expect(buildHash({ page: 'settings' })).toBe('#/settings')
  })

  it("round-trips the page that frees a collection's storage", () => {
    const route = { collectionId: 'c 1', type: null, id: null, page: 'storage' } as const
    expect(buildHash(route)).toBe('#/storage/c%201')
    expect(parseHash(buildHash(route))).toEqual(route)
    expect(parseHash('#/storage').page).toBeUndefined()
    expect(parseHash('#/storage/c1/doc').page).toBeUndefined()
  })

  it("round-trips a collection's history, a page of its own", () => {
    const route = { collectionId: 'c 1', type: null, id: null, page: 'history' } as const
    expect(buildHash(route)).toBe('#/history/c%201')
    expect(parseHash(buildHash(route))).toEqual(route)
    expect(parseHash('#/history').page).toBeUndefined()
  })

  it('falls back to the root when incomplete', () => {
    expect(buildHash({})).toBe('#/')
    expect(buildHash({ type: 'document', id: 'abc123' })).toBe('#/')
    expect(buildHash({ collectionId: 'c1', type: 'document' })).toBe('#/')
  })

  it('round-trips a block, the record it shows and the values it is narrowed to', () => {
    const narrowed = { collectionId: 'c1', type: 'document', id: 'd1', block: 'orders-for-person', where: { 'o-restaurant': 'r1', 'o-who': 'Sam Smith/Jr', 'o-active': true, 'o-note': null } } as const
    expect(parseHash(buildHash(narrowed))).toEqual(narrowed)
    const record = { collectionId: 'c1', type: 'document', id: 'd1', block: 'restaurant', record: 'r 1' } as const
    expect(buildHash(record)).toBe('#/c1/document/d1/~restaurant/r%201')
    expect(parseHash(buildHash(record))).toEqual(record)
  })

  it('reads a block whose values cannot be read as the block alone', () => {
    expect(parseHash('#/c1/document/d1/~orders?w=nonsense')).toEqual({ collectionId: 'c1', type: 'document', id: 'd1', block: 'orders' })
  })
})

describe('the address a view follows', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reads where it is now for a view that starts listening after it changed, and tells one that listens of each change', () => {
    const window = new EventTarget()
    const location = { hash: '#/c1/document/d1/~task/r1' }
    vi.stubGlobal('window', window)
    vi.stubGlobal('location', location)
    const move = (hash: string) => {
      location.hash = hash
      window.dispatchEvent(new Event('hashchange'))
    }

    const drawnAt = address.current()
    move('#/c1/document/d1')
    const heard: string[] = []
    const stop = address.listen(() => heard.push(address.current()))
    expect(drawnAt).toBe('#/c1/document/d1/~task/r1')
    expect(address.current()).toBe('#/c1/document/d1')

    move('#/c1/document/d1/r2')
    stop()
    move('#/')
    expect(heard).toEqual(['#/c1/document/d1/r2'])
  })
})
