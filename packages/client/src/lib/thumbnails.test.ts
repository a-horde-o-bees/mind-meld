import { describe, expect, it } from 'vitest'
import { pruneThumbnails, readThumbnail, writeThumbnail } from './thumbnails'

function fakeStore(limit = Infinity) {
  const items = new Map<string, string>()
  return {
    items,
    get length() {
      return items.size
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length > limit) throw new Error('QuotaExceededError')
      items.set(key, value)
    },
    removeItem: (key: string) => void items.delete(key),
  }
}

describe('thumbnails', () => {
  it('reads back what was kept, per person', () => {
    const store = fakeStore()
    writeThumbnail(store, 'u1', 'c1:d1', 'data:one')
    expect(readThumbnail(store, 'u1', 'c1:d1')).toBe('data:one')
    expect(readThumbnail(store, 'u2', 'c1:d1')).toBeNull()
  })

  it('drops a picture the device has no room for', () => {
    const store = fakeStore(4)
    expect(writeThumbnail(store, 'u1', 'c1:d1', 'data:too-big')).toBe(false)
    expect(readThumbnail(store, 'u1', 'c1:d1')).toBeNull()
  })

  it('forgets closed documents and leaves everything else alone', () => {
    const store = fakeStore()
    writeThumbnail(store, 'u1', 'c1:open', 'a')
    writeThumbnail(store, 'u1', 'c1:closed', 'b')
    writeThumbnail(store, 'u2', 'c1:closed', 'c')
    store.setItem('mind-meld:layout:u1', '{}')
    pruneThumbnails(store, 'u1', ['c1:open'])
    expect([...store.items.keys()].sort()).toEqual([
      'mind-meld:layout:u1',
      'mind-meld:thumbnail:u1:c1:open',
      'mind-meld:thumbnail:u2:c1:closed',
    ])
  })
})
