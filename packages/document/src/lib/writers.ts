/**
 * Who made a change, as the system records it, and what to call them.
 *
 * A recorded writer is an account id, `agent:` and the account an agent acted
 * for, `agent` for an agent acting for nobody, `system` for the system's own
 * writes, or `unknown` when nobody can be told. Names are looked up from the
 * id each time one is shown, so a writer reads as they are called today.
 */

export const AGENT_PREFIX = 'agent:'
/** An agent acting for no person. */
export const AGENT_WRITER = 'agent'
/** The system itself, adding as conflicts values that people set without seeing each other's. */
export const SYSTEM_WRITER = 'system'
/** Nobody the system can tell. */
export const UNKNOWN_WRITER = 'unknown'

export const UNKNOWN_NAME = 'Unknown'

/** The account a writer is or acts for, or null for a writer that is no account's. */
export function accountOf(writer: string): string | null {
  if (writer === AGENT_WRITER || writer === SYSTEM_WRITER || writer === UNKNOWN_WRITER) return null
  return writer.startsWith(AGENT_PREFIX) ? writer.slice(AGENT_PREFIX.length) : writer
}

/**
 * What to call a writer, given each account's name by id. An account missing
 * from `people` is gone, unless `looked` is false: then nobody could look names
 * up, and it is named as nobody can be. A blank name is no name. Never blank.
 */
export function writerName(writer: string | null | undefined, people: Record<string, string>, looked = true): string {
  if (writer === AGENT_WRITER) return 'An agent'
  if (writer === SYSTEM_WRITER) return 'Mind Meld'
  if (!writer || writer === UNKNOWN_WRITER) return UNKNOWN_NAME
  const agent = writer.startsWith(AGENT_PREFIX)
  const account = agent ? writer.slice(AGENT_PREFIX.length) : writer
  const known = Object.hasOwn(people, account) ? people[account]!.trim() : undefined
  if (known) return agent ? `Agent of ${known}` : known
  if (known === undefined && looked) return agent ? 'Agent of deleted account' : 'Deleted account'
  return agent ? 'An agent' : UNKNOWN_NAME
}
