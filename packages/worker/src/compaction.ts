/**
 * When a room saves a fresh snapshot of its document.
 *
 * A change is saved as one row of history, never by rewriting the document. A
 * room that loads reads its last snapshot and replays the rows since, so those
 * rows are what a load costs, and a new snapshot is what brings that back
 * down. A snapshot keeps the document a second time beside the history that
 * already makes it, so a room keeps one only while replaying the history
 * from its oldest state would pass these lines. It is decided as the room
 * loads, by counting the rows: the clock a
 * Worker reads stands still while it computes, so a load cannot time itself.
 * Kept apart from the room so the rules run without a Durable Object.
 */

const MINUTE = 60 * 1000

/** Nobody has changed the document for this long, so the work the rows record is over. */
export const QUIET_MS = 60 * MINUTE
const MB = 1024 * 1024

// A thousand small rows replay in about 20 ms and each megabyte adds about 2,
// measured on a local Worker, so either line keeps a load to around 10 ms.
/** The most rows a load replays. */
export const PENDING_ROWS = 200
/** The most bytes of changes a load replays. */
export const PENDING_BYTES = 2 * MB

export type CompactionRule = 'quiet hour' | 'pending rows' | 'pending bytes' | 'size check' | 'history failed'

export interface Load {
  rows: number
  bytes: number
  /** When the newest row was made. */
  newestAt: number
  now: number
}

/**
 * Why a room that has just loaded, and keeps a snapshot because replaying its
 * history would be slow, should save a new one, or null when it should not.
 */
export function compactionRule(load: Load): CompactionRule | null {
  if (load.rows === 0) return null
  if (load.rows > PENDING_ROWS) return 'pending rows'
  if (load.bytes > PENDING_BYTES) return 'pending bytes'
  if (load.now - load.newestAt > QUIET_MS) return 'quiet hour'
  return null
}

/**
 * Whether a load can replay the history from its oldest state without a
 * snapshot: within both lines a snapshot buys a load nothing it needs, and
 * would only keep the document a second time.
 */
export function replayFits(fromOldest: { rows: number; bytes: number }): boolean {
  return fromOldest.rows <= PENDING_ROWS && fromOldest.bytes <= PENDING_BYTES
}

/** What a room logs each time it saves a new snapshot, as one line Workers Logs can filter on. */
export function compactionLog(room: string, rule: CompactionRule, pending: { rows: number; bytes: number }, documentBytes: number): string {
  return JSON.stringify({ event: 'compaction', room, rule, pendingRows: pending.rows, pendingBytes: pending.bytes, documentBytes })
}
