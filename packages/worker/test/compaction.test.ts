import { describe, expect, it } from 'vitest'
import { compactionLog, compactionRule, PENDING_BYTES, PENDING_ROWS, QUIET_MS } from '../src/compaction'

const NOW = 1_000_000_000_000
const load = (over: Partial<Parameters<typeof compactionRule>[0]> = {}) => ({ rows: 10, bytes: 4000, newestAt: NOW - 1000, now: NOW, ...over })

describe('when a loading room saves a new snapshot', () => {
  it('does not while the rows are few, small and recent', () => {
    expect(compactionRule(load())).toBeNull()
    expect(compactionRule(load({ rows: PENDING_ROWS, bytes: PENDING_BYTES, newestAt: NOW - QUIET_MS }))).toBeNull()
  })

  it('never does with nothing pending, however long ago the last change was', () => {
    expect(compactionRule(load({ rows: 0, bytes: 0, newestAt: 0 }))).toBeNull()
  })

  it('does once nobody has changed the document for an hour', () => {
    expect(compactionRule(load({ newestAt: NOW - QUIET_MS - 1 }))).toBe('quiet hour')
  })

  it('does past 200 pending rows', () => {
    expect(PENDING_ROWS).toBe(200)
    expect(compactionRule(load({ rows: PENDING_ROWS + 1 }))).toBe('pending rows')
  })

  it('does past 2 MB of pending changes', () => {
    expect(PENDING_BYTES).toBe(2 * 1024 * 1024)
    expect(compactionRule(load({ bytes: PENDING_BYTES + 1 }))).toBe('pending bytes')
  })

  it('names the volume before the quiet when both hold', () => {
    expect(compactionRule(load({ rows: PENDING_ROWS + 1, bytes: PENDING_BYTES + 1, newestAt: 0 }))).toBe('pending rows')
    expect(compactionRule(load({ bytes: PENDING_BYTES + 1, newestAt: 0 }))).toBe('pending bytes')
  })
})

describe('what a room logs when it saves a new snapshot', () => {
  it('is one line naming the rule and what was pending', () => {
    expect(JSON.parse(compactionLog('document_a', 'pending rows', { rows: 212, bytes: 3400 }, 20_000))).toEqual({
      event: 'compaction',
      room: 'document_a',
      rule: 'pending rows',
      pendingRows: 212,
      pendingBytes: 3400,
      documentBytes: 20_000,
    })
  })
})
