// The only places the measurement reaches past what the app itself does with a room. Each is named in what a run
// prints, so a reader knows what was not the app's.
import type * as Y from 'yjs'
import type { Room } from '../src/room'

/** What the stub database answers, and the clock's offset: set by the driver between steps. */
export interface Knobs {
  /** Added to the real clock, so a room wakes at the time its store ends and days can be made to pass. */
  offset: number
  /** The days of history the room's collection keeps. */
  days: number
  /** Whether the room's collection stores more than a collection may. */
  over: boolean
}

export function newKnobs(): Knobs {
  return { offset: 0, days: 365, over: false }
}

/**
 * Seam: the clock. A room reads the time only through `Date.now`, so the isolate's is offset. In workerd the clock
 * moves only across I/O, which every step of a run is made of.
 */
export function offsetClock(knobs: Knobs): () => void {
  const real = Date.now
  Date.now = () => real.call(Date) + knobs.offset
  return () => {
    Date.now = real
  }
}

/**
 * Seam: the database. A room asks it how many days its collection keeps, and whether the collection is over its
 * storage, and tells it the document's size. Any other question is refused, so a query added to a room's path shows
 * as a failed run rather than as a room answered with nothing.
 */
export function stubDatabase(knobs: Knobs): D1Database {
  const statement = (sql: string) => {
    const self = {
      bind: () => self,
      first: async () => {
        if (/as "days"/.test(sql)) return { days: knobs.days }
        if (/as "over"/.test(sql)) return { over: knobs.over ? 1 : 0 }
        throw new Error(`the measurement's database does not answer: ${sql.replace(/\s+/g, ' ').slice(0, 120)}`)
      },
      run: async () => {
        if (/^\s*update "document" set "bytes"/.test(sql)) return { success: true, meta: { changes: 1 } }
        throw new Error(`the measurement's database does not answer: ${sql.replace(/\s+/g, ' ').slice(0, 120)}`)
      },
      all: async () => {
        throw new Error(`the measurement's database does not answer: ${sql.replace(/\s+/g, ' ').slice(0, 120)}`)
      },
    }
    return self
  }
  return { prepare: statement } as unknown as D1Database
}

/**
 * The environment a measured room is made with: the stub database, and a session recheck too far off to come, since
 * the copies a run opens carry no session and the recheck would close them.
 */
export function measuredEnv(env: object, knobs: Knobs): object {
  return { ...env, DB: stubDatabase(knobs), MIND_MELD_SESSION_RECHECK_MS: String(Number.MAX_SAFE_INTEGER) }
}

/** What a run reads of a room's private state: whether it is loaded, idle and saved, and how its history stands. */
export interface RoomState {
  loaded: boolean
  unsaved: boolean
  busy: number
  reloading: boolean
  document: Y.Doc
  bytes: number
  underway: boolean
  foldPending: boolean
  fitsTwice: boolean
  head: number
  oldest: number
  historyBytes: number
  revision: number
  /** Changes the history holds that are not yet stored, and stores under way. */
  historyPending: number
  historyStoring: number
}

/**
 * Seam: a room's private fields, read (never written) to know when it has settled and what it holds. Each is checked
 * by name and kind as it is read, so a rename fails the run with the name rather than leaving a wait that never ends.
 */
export function readRoom(room: Room): RoomState {
  const at = (owner: unknown, name: string, kinds: string[], where: string): unknown => {
    const value = (owner as Record<string, unknown>)[name]
    const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
    if (!kinds.includes(kind)) throw new Error(`the measurement reads ${where}.${name} as ${kinds.join(' or ')}, and found ${kind}: bring packages/worker/measure/room-seams.ts up to the room`)
    return value
  }
  const saved = at(room, 'saved', ['object'], 'Room')
  const history = at(room, 'history', ['object'], 'Room')
  const meta = at(history, 'meta', ['object'], 'History') as { revision?: number }
  return {
    loaded: at(room, 'loaded', ['boolean'], 'Room') as boolean,
    unsaved: at(room, 'unsaved', ['boolean'], 'Room') as boolean,
    busy: at(room, 'busy', ['number'], 'Room') as number,
    reloading: at(room, 'reloading', ['object', 'null'], 'Room') !== null,
    document: at(room, 'document', ['object'], 'Room') as Y.Doc,
    bytes: at(saved, 'bytes', ['number'], 'SavedDocument') as number,
    underway: at(saved, 'underway', ['boolean'], 'SavedDocument') as boolean,
    foldPending: at(saved, 'foldPending', ['boolean'], 'SavedDocument') as boolean,
    fitsTwice: at(saved, 'fitsTwice', ['boolean'], 'SavedDocument') as boolean,
    head: at(history, 'head', ['number'], 'History') as number,
    oldest: at(history, 'oldest', ['number'], 'History') as number,
    historyBytes: at(history, 'bytes', ['number'], 'History') as number,
    revision: meta.revision ?? 0,
    historyPending: (at(history, 'pending', ['array'], 'History') as unknown[]).length,
    historyStoring: at(history, 'storing', ['number'], 'History') as number,
  }
}

/** Whether a room has nothing left to do for what it took: loaded, saved, no handler, reload or history write under way. */
export function settled(state: RoomState, pastRevision: number): boolean {
  return state.loaded && state.revision > pastRevision && !state.unsaved && state.busy === 0 && !state.reloading && state.historyPending === 0 && state.historyStoring === 0
}
