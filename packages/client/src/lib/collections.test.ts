import { describe, expect, it } from 'vitest'
import { canWrite, readCachedCollections, type Collection } from './collections'

const household: Collection = { id: 'c1', name: 'Household', role: 'editor', personal: false }
const storage = (value: string | null) => ({ getItem: () => value })

describe('cached collections', () => {
  it('returns the list last saved for this account', () => {
    expect(readCachedCollections(storage(JSON.stringify([household])), 'ana')).toEqual([household])
  })

  it('reads each account under its own key', () => {
    const keys: string[] = []
    readCachedCollections({ getItem: (key) => (keys.push(key), null) }, 'ana')
    readCachedCollections({ getItem: (key) => (keys.push(key), null) }, 'ben')
    expect(new Set(keys).size).toBe(2)
  })

  it('treats a missing or damaged cache as no answer yet', () => {
    expect(readCachedCollections(storage(null), 'ana')).toBeNull()
    expect(readCachedCollections(storage('{not json'), 'ana')).toBeNull()
    expect(readCachedCollections(storage('{"id":"c1"}'), 'ana')).toBeNull()
  })
})

describe('canWrite', () => {
  it('is false only for readers', () => {
    expect(canWrite({ ...household, role: 'owner' })).toBe(true)
    expect(canWrite({ ...household, role: 'editor' })).toBe(true)
    expect(canWrite({ ...household, role: 'reader' })).toBe(false)
  })
})
