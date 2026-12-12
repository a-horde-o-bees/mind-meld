import * as Y from 'yjs'
import { accountOf, UNKNOWN_WRITER, writerName } from '@mind-meld/document/lib/writers'
import { createColours, type Colours } from './colours'
import { spotsOf, type NamedWriter, type Glow } from '@mind-meld/document/collab/spots'

/**
 * Which parts of a document someone else just changed, and who it was.
 *
 * Nothing is sent to learn this. A change says which number it was written
 * under, the server says who sent changes under that number before it sends
 * one from someone new, and a highlight lasts only as long as changes keep
 * landing on the same spot. A highlight keeps the writer it arrived under,
 * since any copy can write under any number.
 */

/** How long a highlight takes to fade once changes to its spot stop. */
export const GLOW_MS = 10_000

export type { NamedWriter, Glow }

export interface Highlights {
  /** Every live highlight; a new map each time one starts, moves, ends or is named anew. */
  glows(): ReadonlyMap<string, Glow>
  /** Hear each new map of highlights, each writer heard of, and each change to what writers are called. */
  subscribe(listener: () => void): () => void
  /** While someone else's change is being applied: the number it was written under, and who the server last said sent changes under it. Null at any other time. */
  arriving(): { client: number; writer: string | null } | null
  /** Who the server last said sent changes under a number, or null when it has not said. */
  writerOf(client: number): string | null
  /** A writer as called here now: unknown for null. */
  namedWriter(writer: string | null): NamedWriter
  /** The colour a person's changes show in here. */
  hueOf(writer: NamedWriter | null): number
  /** Every writer the server has said writes here, by writer id; a new list each time one is added. */
  writers(): readonly string[]
  /** Call writers this from now on, and the highlights already showing with them. */
  nameWith(name: (writer: string) => string): void
  hearWriters(message: string): void
  destroy(): void
}

const WRITERS_PREFIX = 'writers:'

/** Who the server says writes under each number, by writer id, or null when the message is about something else. */
export function readWriters(message: string): Map<number, string> | null {
  if (!message.startsWith(WRITERS_PREFIX)) return null
  const writers = new Map<number, string>()
  try {
    const listed: unknown = JSON.parse(message.slice(WRITERS_PREFIX.length))
    if (!Array.isArray(listed)) return writers
    for (const each of listed as { client?: unknown; writer?: unknown }[]) {
      if (typeof each?.client === 'number' && typeof each.writer === 'string') writers.set(each.client, each.writer)
    }
  } catch {
    // A message this copy cannot read names nobody.
  }
  return writers
}

const spot = (record: string | null, field: string | null) => `${record ?? ''}|${field ?? ''}`

/** The number whose changes a transaction carried: the one, other than this copy's, that wrote something new. */
function writerOf(transaction: Y.Transaction): number | null {
  for (const [client, clock] of transaction.afterState) {
    if (client !== transaction.doc.clientID && clock > (transaction.beforeState.get(client) ?? 0)) return client
  }
  return null
}

/** A highlight as kept here: by its writer, or while the server has not said who sent it, by the number it was written under. */
interface Lit {
  record: string | null
  field: string | null
  client: number
  writer: string | null
  at: number
}

export function createHighlights(
  doc: Y.Doc,
  /** Whether a change with this origin came from another copy while this one was already up to date. */
  isLive: (origin: unknown) => boolean,
  now: () => number = Date.now,
  colours: Colours = createColours(),
  /** What writers are called until `nameWith` says otherwise. */
  name: (writer: string) => string = (writer) => writerName(writer, {}, false),
): Highlights {
  const numbers = new Map<number, string>()
  let named = name
  let heard: readonly string[] = []
  const listeners = new Set<() => void>()
  let lit = new Map<string, Lit>()
  let glows: ReadonlyMap<string, Glow> = new Map()
  let arriving: { client: number; writer: string | null } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const namedWriter = (writer: string | null): NamedWriter => {
    const id = writer ?? UNKNOWN_WRITER
    // An agent's changes take its person's colour.
    return { id: accountOf(id) ?? id, name: named(id) }
  }

  const tell = () => {
    for (const listener of [...listeners]) listener()
  }

  const draw = (): Map<string, Glow> => {
    const drawn = new Map<string, Glow>()
    for (const [key, { record, field, writer, at }] of lit) {
      const named = namedWriter(writer)
      drawn.set(key, { record, field, writer: named, hue: colours.hueOf(named), at })
    }
    return drawn
  }

  const publish = (next: Map<string, Lit>) => {
    lit = next
    glows = draw()
    if (timer !== null) clearTimeout(timer)
    timer = null
    if (next.size > 0) {
      const first = Math.min(...[...next.values()].map((each) => each.at))
      timer = setTimeout(expire, Math.max(0, first + GLOW_MS - now()))
    }
    tell()
  }

  const expire = () => {
    const cutoff = now() - GLOW_MS
    publish(new Map([...lit].filter(([, each]) => each.at > cutoff)))
  }

  /** Draw the live highlights again where what they are called changed. */
  const rename = () => {
    const drawn = draw()
    const changed = [...drawn].some(([key, glow]) => {
      const was = glows.get(key)
      return was?.writer?.id !== glow.writer?.id || was?.writer?.name !== glow.writer?.name || was?.hue !== glow.hue
    })
    if (changed) glows = drawn
    tell()
  }

  // Set before the document's observers run, so an editor redrawing for this
  // change can ask who made it.
  const onBefore = (transaction: Y.Transaction) => {
    if (!isLive(transaction.origin)) return
    const client = writerOf(transaction)
    if (client !== null) arriving = { client, writer: numbers.get(client) ?? null }
  }

  const onAfter = (transaction: Y.Transaction) => {
    const current = arriving
    arriving = null
    if (!current) return
    const spots = spotsOf(transaction)
    if (spots.length === 0) return
    const next = new Map(lit)
    const at = now()
    for (const [record, field] of spots) next.set(spot(record, field), { record, field, ...current, at })
    publish(next)
  }

  doc.on('beforeObserverCalls', onBefore)
  doc.on('afterTransaction', onAfter)

  return {
    glows: () => glows,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    arriving: () => arriving,
    writerOf: (client) => numbers.get(client) ?? null,
    namedWriter,
    hueOf: colours.hueOf,
    writers: () => heard,
    nameWith(name) {
      if (name === named) return
      named = name
      rename()
    },
    hearWriters(message) {
      const told = readWriters(message)
      if (!told || told.size === 0) return
      for (const [client, writer] of told) numbers.set(client, writer)
      // A change shown before the server said who sent it takes the first it says; one already named keeps its writer.
      if ([...lit.values()].some((each) => each.writer === null && told.has(each.client))) {
        lit = new Map([...lit].map(([key, each]) => [key, each.writer === null ? { ...each, writer: told.get(each.client) ?? null } : each]))
      }
      const fresh = [...new Set(told.values())].filter((writer) => !heard.includes(writer))
      if (fresh.length > 0) heard = [...heard, ...fresh]
      rename()
    },
    destroy() {
      if (timer !== null) clearTimeout(timer)
      timer = null
      listeners.clear()
      doc.off('beforeObserverCalls', onBefore)
      doc.off('afterTransaction', onAfter)
    },
  }
}

export interface Shown {
  /** The row lit as a whole, by record. */
  rows: Map<string, Glow>
  /** The cells lit, by `record:field`. */
  cells: Map<string, Glow>
  /** The column headings lit, by field. */
  headings: Map<string, Glow>
}

/**
 * Where each highlight shows in one table: on the cell changed, or on the
 * row when its field is hidden. A change the table shows through something
 * opened beneath the row is left to whatever is open.
 */
export function showIn(
  glows: ReadonlyMap<string, Glow>,
  table: {
    holds: (record: string) => boolean
    showsField: (field: string) => boolean
    isOpen: (record: string, field: string) => boolean
  },
): Shown {
  const shown: Shown = { rows: new Map(), cells: new Map(), headings: new Map() }
  const keep = (into: Map<string, Glow>, key: string, glow: Glow) => {
    const there = into.get(key)
    if (!there || there.at < glow.at) into.set(key, glow)
  }

  for (const glow of glows.values()) {
    if (glow.record === null) {
      if (glow.field !== null && table.showsField(glow.field)) keep(shown.headings, glow.field, glow)
      continue
    }
    const { record, field } = glow
    if (!table.holds(record)) continue
    if (field === null || !table.showsField(field)) keep(shown.rows, record, glow)
    else if (!table.isOpen(record, field)) keep(shown.cells, `${record}:${field}`, glow)
  }
  return shown
}
