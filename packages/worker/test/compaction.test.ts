import { describe, expect, it } from 'vitest'
import { compactionLog, compactionRule, PENDING_ROWS, QUIET_MS, REPLAY_MS } from '../src/compaction'

const NOW = 1_000_000_000_000
const load = (over: Partial<Parameters<typeof compactionRule>[0]> = {}) => ({ rows: 10, replayMs: 5, newestAt: NOW - 1000, now: NOW, ...over })

describe('when a loading room saves a new snapshot', () => {
  it('does not while the rows are few, recent and quick to replay', () => {
    expect(compactionRule(load())).toBeNull()
    expect(compactionRule(load({ replayMs: REPLAY_MS, newestAt: NOW - QUIET_MS, rows: PENDING_ROWS }))).toBeNull()
  })

  it('never does with nothing pending, however long ago the last change was', () => {
    expect(compactionRule(load({ rows: 0, newestAt: 0, replayMs: 500 }))).toBeNull()
  })

  it('does when replaying them took longer than someone should wait', () => {
    expect(compactionRule(load({ replayMs: REPLAY_MS + 1 }))).toBe('replay time')
  })

  it('does once nobody has changed the document for an hour', () => {
    expect(compactionRule(load({ newestAt: NOW - QUIET_MS - 1 }))).toBe('quiet hour')
  })

  it('does past the most rows a load reads, and says so first', () => {
    expect(compactionRule(load({ rows: PENDING_ROWS + 1, replayMs: REPLAY_MS + 1, newestAt: 0 }))).toBe('pending rows')
  })
})

describe('what a room logs when it saves a new snapshot', () => {
  it('is one line naming the rule and what the load cost', () => {
    expect(JSON.parse(compactionLog('doc_a', 'replay time', { rows: 12, bytes: 3400, replayMs: 61 }, 20_000))).toEqual({
      event: 'compaction',
      room: 'doc_a',
      rule: 'replay time',
      pendingRows: 12,
      pendingBytes: 3400,
      replayMs: 61,
      documentBytes: 20_000,
    })
  })
})
