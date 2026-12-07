/**
 * When a room saves a fresh snapshot of its document.
 *
 * A change is saved as one row of history, never by rewriting the document. A
 * room that loads reads its last snapshot and replays the rows since, so those
 * rows are what a load costs, and a new snapshot is what brings that back
 * down. It is decided as the room loads, the one moment the cost is measured.
 * Kept apart from the room so the rules run without a Durable Object.
 */

const MINUTE = 60 * 1000

/** Replaying the pending rows for longer than this is a load someone waits for. */
export const REPLAY_MS = 50
/** Nobody has changed the document for this long, so the work the rows record is over. */
export const QUIET_MS = 60 * MINUTE
/** The most rows a load reads, however quickly they replay. */
export const PENDING_ROWS = 1000

export type CompactionRule = 'replay time' | 'quiet hour' | 'pending rows' | 'size check' | 'history failed'

export interface Load {
  rows: number
  /** How long reading and replaying the rows took. */
  replayMs: number
  /** When the newest row was made. */
  newestAt: number
  now: number
}

/** Why a room that has just loaded should save a new snapshot, or null when it should not. */
export function compactionRule(load: Load): CompactionRule | null {
  if (load.rows === 0) return null
  if (load.rows > PENDING_ROWS) return 'pending rows'
  if (load.replayMs > REPLAY_MS) return 'replay time'
  if (load.now - load.newestAt > QUIET_MS) return 'quiet hour'
  return null
}

/** What a room logs each time it saves a new snapshot, as one line Workers Logs can filter on. */
export function compactionLog(room: string, rule: CompactionRule, pending: { rows: number; bytes: number; replayMs: number | null }, documentBytes: number): string {
  return JSON.stringify({ event: 'compaction', room, rule, pendingRows: pending.rows, pendingBytes: pending.bytes, replayMs: pending.replayMs, documentBytes })
}
