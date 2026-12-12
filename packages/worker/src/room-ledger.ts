import { AGENT_PREFIX, AGENT_WRITER, writerName } from '@mind-meld/document/lib/writers'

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

/** Which editor of a document a person is: the number their copy writes its changes under. */
export interface Author {
  client: number
  id: string
  name: string
}

/** The message that tells each open copy whose changes are whose, so a change can show who made it. */
export function authorsMessage(authors: Author[]): string {
  return `authors:${JSON.stringify(authors)}`
}

/**
 * Who a change an agent made is shown as made by: the person it acts for, so
 * it takes their colour, or nobody in particular when they cannot be named.
 */
export function agentAuthor(client: number, user: { id: string; name: string } | null): Author {
  if (!user) return { client, id: AGENT_WRITER, name: writerName(AGENT_WRITER, {}) }
  return { client, id: user.id, name: writerName(`${AGENT_PREFIX}${user.id}`, { [user.id]: user.name }) }
}

/** The number a copy says it writes under, from the address it connected with. */
export function readClient(url: string): number | null {
  const client = Number(new URL(url).searchParams.get('client') ?? '')
  return Number.isSafeInteger(client) && client > 0 ? client : null
}
