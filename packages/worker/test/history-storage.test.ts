import { describe, expect, it } from 'vitest'
import { memoryStorage } from './history-storage'

describe("a room's storage in memory", () => {
  it('stores one key with its value as it stores a set of them, and deletes either way', async () => {
    const storage = memoryStorage() as unknown as {
      data: Map<string, unknown>
      put(key: string, value: unknown): Promise<void>
      put(entries: Record<string, unknown>): Promise<void>
      delete(key: string): Promise<boolean>
      delete(keys: string[]): Promise<number>
    }
    await storage.put('ledger', { at: 1 })
    await storage.put({ other: 2 })
    expect([...storage.data]).toEqual([
      ['ledger', { at: 1 }],
      ['other', 2],
    ])
    expect(await storage.delete('ledger')).toBe(true)
    expect(await storage.delete(['other', 'absent'])).toBe(1)
    expect(storage.data.size).toBe(0)
  })
})
