import * as Y from 'yjs'

/**
 * When changes made on this device are sent to the server.
 *
 * Every message costs, so a copy that nobody else has open holds its changes
 * until typing pauses, and one that someone else is watching sends about once
 * a second. Nothing here protects against losing work: each change is already
 * in this device's own cache before it reaches the outbox.
 */
export interface Pace {
  /** Send once this long has passed without a change. */
  pauseMs: number
  /** Send no later than this after the first change still waiting. */
  maxWaitMs: number
}

export const SOLO: Pace = { pauseMs: 2_000, maxWaitMs: 15_000 }
export const SHARED: Pace = { pauseMs: 1_000, maxWaitMs: 1_000 }

const COPIES_PREFIX = 'copies:'

/** How many copies of the document the server says are open, this one included. */
export function readCopies(message: string): number | null {
  if (!message.startsWith(COPIES_PREFIX)) return null
  const count = Number.parseInt(message.slice(COPIES_PREFIX.length), 10)
  return Number.isFinite(count) ? count : null
}

export interface Outbox {
  push(update: Uint8Array): void
  setShared(shared: boolean): void
  /** Send what is waiting now. */
  flush(): void
  /** Forget what is waiting; reconnecting sends everything the server lacks. */
  drop(): void
}

export function createOutbox(send: (update: Uint8Array) => void): Outbox {
  let waiting: Uint8Array[] = []
  let firstAt = 0
  let lastAt = 0
  let shared = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  const flush = () => {
    cancel()
    if (waiting.length === 0) return
    const update = waiting.length === 1 ? waiting[0]! : Y.mergeUpdates(waiting)
    waiting = []
    send(update)
  }

  const schedule = () => {
    cancel()
    if (waiting.length === 0) return
    const pace = shared ? SHARED : SOLO
    const due = Math.min(lastAt + pace.pauseMs, firstAt + pace.maxWaitMs)
    timer = setTimeout(flush, Math.max(0, due - Date.now()))
  }

  return {
    push(update) {
      lastAt = Date.now()
      if (waiting.length === 0) firstAt = lastAt
      waiting.push(update)
      schedule()
    },
    setShared(next) {
      if (shared === next) return
      shared = next
      schedule()
    },
    flush,
    drop() {
      cancel()
      waiting = []
    },
  }
}
