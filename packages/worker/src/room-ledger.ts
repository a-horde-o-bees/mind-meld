import { NOT_TAKING, type NotTaking } from './limits'

/**
 * What a room has to remember across sleeps, apart from the document itself.
 * Kept apart from the room so the arithmetic can be tested without a Durable
 * Object.
 */

export const LEDGER_KEY = 'room:ledger'

export interface Ledger {
  /** The size last told to the database, or null if it was never told one. */
  reportedBytes: number | null
  reportedAt: number
  overStorage: boolean
  /** When every open socket's session was last re-validated. */
  recheckedAt: number
}

export const NEW_LEDGER: Ledger = { reportedBytes: null, reportedAt: 0, overStorage: false, recheckedAt: 0 }

const DEFAULT_RECHECK_INTERVAL_MS = 5 * 60 * 1000

export function recheckIntervalMs(env: { MIND_MELD_SESSION_RECHECK_MS?: string }): number {
  const configured = Number.parseInt(env.MIND_MELD_SESSION_RECHECK_MS ?? '', 10)
  // Anything under a second would spend more time checking than syncing.
  return Number.isFinite(configured) && configured >= 1000 ? configured : DEFAULT_RECHECK_INTERVAL_MS
}

export function recheckDue(ledger: Ledger, now: number, env: { MIND_MELD_SESSION_RECHECK_MS?: string }): boolean {
  return now - ledger.recheckedAt >= recheckIntervalMs(env)
}

/** The message that tells an open app its list of collections is out of date. */
export const COLLECTIONS_MESSAGE = 'collections'

/** The message that tells each open copy of a document how many copies are open. */
export function copiesMessage(count: number): string {
  return `copies:${count}`
}

/** Who writes under a number in a document, as the room recorded them: a writer id of `lib/writers.ts`. */
export interface CopyWriter {
  client: number
  writer: string
}

/** The message that tells each open copy whose changes are whose, so a change can show who made it. */
export function writersMessage(writers: CopyWriter[]): string {
  return `writers:${JSON.stringify(writers)}`
}

/**
 * The message that tells an editor's open copy whether the room takes its
 * changes, and if not, why. Information only: the room decides what it takes.
 */
export function savingMessage(notTaking: NotTaking | null): string {
  return `saving:${JSON.stringify(notTaking === null ? { taking: true } : { taking: false, reason: notTaking, message: NOT_TAKING[notTaking] })}`
}

/** The message that tells a copy as it joins when its document last changed, as the history dates it: null for no change it can date. */
export function changedMessage(at: number | null): string {
  return `changed:${JSON.stringify(at)}`
}

/** What an open copy sends when its tab comes back into view, asking a room that takes no changes to look again. */
export const LOOK_AGAIN_MESSAGE = 'look-again'
