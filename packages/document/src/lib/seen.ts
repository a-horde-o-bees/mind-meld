/**
 * What of a document someone has on screen as they change it: the block the
 * document is open on, with the record it was opened on or the values its
 * records were narrowed to. A device tells the room, and the room keeps it
 * with each change made meanwhile, so history can show a change where it was
 * made.
 */
export interface Seen {
  block?: string
  record?: string
  where?: Record<string, string | number | boolean | null>
}

const PREFIX = 'seen:'

// A room keeps it beside a socket's other state, which holds about 2 KB in all.
const MOST = 400

const id = (raw: unknown): string | undefined => (typeof raw === 'string' && raw !== '' ? raw : undefined)

/**
 * What a device says it has on screen, read from JSON, or null when it says
 * nothing that can be opened again. Too long to keep, it loses first what it
 * is narrowed to.
 */
export function readSeen(raw: unknown): Seen | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const given = raw as Record<string, unknown>
  const [block, record] = [id(given.block), id(given.record)]
  if (block === undefined && record === undefined) return null
  const narrowed =
    typeof given.where === 'object' && given.where !== null && !Array.isArray(given.where)
      ? Object.entries(given.where)
          .filter(([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value))
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      : []
  const placed: Seen = { ...(block === undefined ? {} : { block }), ...(record === undefined ? {} : { record }) }
  const whole: Seen = narrowed.length > 0 ? { ...placed, where: Object.fromEntries(narrowed) as Seen['where'] } : placed
  for (const seen of [whole, placed]) if (JSON.stringify(seen).length <= MOST) return seen
  return null
}

export function sameSeen(a: Seen | null | undefined, b: Seen | null | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

/** What a device sends its room when what it has on screen changes. Null says it shows nothing of the document. */
export function seenMessage(seen: Seen | null): string {
  return `${PREFIX}${JSON.stringify(seen)}`
}

/** What a message from a device says it has on screen, or undefined when the message is about something else. */
export function readSeenMessage(message: string): Seen | null | undefined {
  if (!message.startsWith(PREFIX)) return undefined
  try {
    return readSeen(JSON.parse(message.slice(PREFIX.length)))
  } catch {
    return null
  }
}

/** What telling a room needs of the connection to it. */
export interface Link {
  /** Whether the room can hear now and already has what was written while away. */
  ready(): boolean
  /** Send the changes still waiting: they were made where the room last heard. */
  flush(): void
  send(message: string): void
}

export interface Teller {
  /** What is on screen now, or with null nothing of the document. Sends nothing. */
  show(seen: Seen | null): void
  /** Called as a change is made here, before it is sent. */
  beforeChange(): void
  /** The connection was lost: the next one has heard nothing. */
  forget(): void
}

/**
 * Tells a room what is on screen only when a change is about to be made
 * somewhere it has not heard of, so moving around a document sends nothing.
 * A new connection has heard nothing, and what was written while away reaches
 * it before the first change made after, so that work is not taken as made on
 * whatever is on screen when it arrives.
 */
export function createTeller(link: Link): Teller {
  let now: Seen | null = null
  let told: Seen | null = null
  return {
    show(seen) {
      now = seen
    },
    beforeChange() {
      if (sameSeen(now, told) || !link.ready()) return
      link.flush()
      link.send(seenMessage(now))
      told = now
    },
    forget() {
      told = null
    },
  }
}
