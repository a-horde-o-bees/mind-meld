import * as Y from 'yjs'
import type { Author, Glow } from './highlights'
import { RESTORES, type Restore } from './restore'
import { shapeChanges } from './shape-diff'
import { spotsOf } from './spots'
import type { Seen } from '../lib/seen'
import { openingBlocks } from './outline'
import type { Reading } from './reading'

/**
 * A document's whole history, walked on this device.
 *
 * The server sends the oldest state it kept and every changeset after it, once.
 * Any version is then that state with the changesets up to it applied, so
 * moving through the history asks the server nothing more.
 */

/** Changesets with less than this between them read as one sitting. */
export const SESSION_GAP_MS = 60 * 60_000

/** How many changesets apart the states kept for stepping backwards are. */
const POINT_EVERY = 50

export interface Download {
  /** The number of the version `base` is: the oldest still kept. */
  oldest: number
  /** The state history starts from, base64; empty while it starts from an empty document. */
  base: string
  steps: { version: number; from: number; to: number; by: string[]; shape: boolean; seen?: Seen; update: string }[]
  flags: { version: number }[]
  /** Each author's name by account id. An account that is gone is missing. */
  people: Record<string, string>
}

export interface Changeset {
  version: number
  from: number
  to: number
  by: string[]
  shape: boolean
  /** How much it changed, as the size of its changes in bytes. */
  size: number
  /** Which of `sessions` it is in. */
  session: number
  /** How many times a merge in it lost something. */
  conflicts: number
  /** Set when it brought an earlier version back: when that version was made. */
  restored?: number
  /** What its author had on screen as they made it, where the room was told. */
  seen?: Seen
}

export interface Session {
  from: number
  to: number
  /** Its first and last changeset, as positions in `changesets`. */
  first: number
  last: number
  conflicts: number
}

export type Spot = [record: string | null, field: string | null]

export interface Walk {
  /** The version of the state history starts from, which comes before every changeset. */
  oldest: number
  /** Oldest first. */
  changesets: Changeset[]
  sessions: Session[]
  /**
   * The document as it stood after a changeset and just before it, and the
   * records and fields that changeset touched. Each copy is the same object for
   * as long as the walk only moves forward, and a new one after a move back.
   */
  at(index: number): { doc: Y.Doc; before: Y.Doc; spots: Spot[] }
  destroy(): void
}

/**
 * Where a version shows what the author of a change had on screen: a block the
 * document opens on, or a page of it. Null where the room was told nothing, or
 * the version no longer holds the block or the record.
 */
export function madeOn(version: Reading, seen: Seen | undefined): { open: string } | { page: Seen } | null {
  if (!seen) return null
  if (seen.block !== undefined && !version.block(seen.block)) return null
  if (seen.record !== undefined && !version.record(seen.record)) return null
  const bare = seen.block !== undefined && seen.record === undefined && seen.where === undefined
  return bare && openingBlocks(version).some((block) => block.id === seen.block) ? { open: seen.block! } : { page: seen }
}

function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function openWalk(download: Download): Walk {
  const updates = download.steps.map((step) => bytesOf(step.update))
  const conflicts = new Map<number, number>()
  for (const flag of download.flags) conflicts.set(flag.version, (conflicts.get(flag.version) ?? 0) + 1)

  const changesets: Changeset[] = []
  const sessions: Session[] = []
  download.steps.forEach((step, index) => {
    const lost = conflicts.get(step.version) ?? 0
    const current = sessions[sessions.length - 1]
    if (current && step.from - current.to < SESSION_GAP_MS) {
      current.to = Math.max(current.to, step.to)
      current.last = index
      current.conflicts += lost
    } else {
      sessions.push({ from: step.from, to: step.to, first: index, last: index, conflicts: lost })
    }
    const { version, from, to, by, shape, seen } = step
    changesets.push({ version, from, to, by, shape, size: updates[index]!.length, session: sessions.length - 1, conflicts: lost, ...(seen ? { seen } : {}) })
  })

  // The state after changeset `key`; -1 is the state history starts from.
  const points = new Map<number, Uint8Array>([[-1, bytesOf(download.base)]])

  /** A copy of the document that stands after one changeset and moves to stand after another. */
  const copy = (onStep?: (index: number, transaction: Y.Transaction) => void) => {
    let doc: Y.Doc | null = null
    let through = -2
    const stepped = (transaction: Y.Transaction) => onStep?.(through + 1, transaction)
    return {
      /** Stand after changeset `to`, and say what that changeset touched when it was applied on the way. */
      stand(to: number): { doc: Y.Doc; spots: Spot[] | null } {
        if (!doc || through > to) {
          let from = to
          while (!points.has(from)) from -= 1
          doc?.destroy()
          doc = new Y.Doc()
          const state = points.get(from)!
          // An empty update is not one Yjs can read.
          if (state.length > 0) Y.applyUpdate(doc, state)
          through = from
          doc.on('afterTransaction', stepped)
        }
        let spots: Spot[] | null = null
        const seen = (transaction: Y.Transaction) => {
          spots = spotsOf(transaction)
        }
        while (through < to) {
          const next = through + 1
          if (next === to) doc.on('afterTransaction', seen)
          Y.applyUpdate(doc, updates[next]!)
          through = next
          if (next % POINT_EVERY === POINT_EVERY - 1 && !points.has(next)) points.set(next, Y.encodeStateAsUpdate(doc))
        }
        doc.off('afterTransaction', seen)
        return { doc, spots }
      },
      destroy() {
        doc?.destroy()
        doc = null
      },
    }
  }

  const after = copy((index, transaction) => {
    const marks = transaction.doc.getMap<Restore>(RESTORES)
    for (const key of transaction.changed.get(marks as Y.AbstractType<any>) ?? []) {
      const of = key === null ? undefined : marks.get(key)?.of
      if (typeof of === 'number' && changesets[index]) changesets[index].restored = of
    }
  })
  const before = copy()
  let shown: { index: number; spots: Spot[] } | null = null
  // Which changesets were restores is only learnt by passing them, and the timeline marks them all from the start.
  if (changesets.length > 0) after.stand(changesets.length - 1)

  return {
    oldest: download.oldest,
    changesets,
    sessions,
    at(index) {
      if (index < 0 || index >= changesets.length) throw new RangeError(`no changeset ${index}`)
      if (shown?.index !== index) {
        // What a changeset touched is only known while applying it, so the
        // copy has to stand just before it first.
        after.stand(index - 1)
        shown = { index, spots: after.stand(index).spots ?? [] }
      }
      const doc = after.stand(index).doc
      const was = before.stand(index - 1).doc
      const shape: Spot[] = shapeChanges(was, doc).map((key) => [null, key])
      return { doc, before: was, spots: [...wholeFields(wholeRecords(changedValues(shown.spots, was, doc), was, doc), was, doc), ...shape] }
    },
    destroy() {
      after.destroy()
      before.destroy()
    },
  }
}

const AGENT_PREFIX = 'agent:'

/** Who a history names for an author id: the account, or the agent acting for it. */
export function authorOf(people: Record<string, string>, id: string): Author {
  if (id === 'agent') return { id, name: 'An agent' }
  // The room itself, flagging values that two people set without seeing each other's.
  if (id === 'merge') return { id, name: 'Mind Meld' }
  const agent = id.startsWith(AGENT_PREFIX)
  const account = agent ? id.slice(AGENT_PREFIX.length) : id
  const known = people[account]
  const name = known ?? 'Deleted account'
  // An agent's changes take its person's colour, as they do while arriving live.
  return { id: account, name: agent ? `Agent of ${known ?? 'deleted account'}` : name }
}

/** Everyone behind one changeset as one author: coloured as the first, named as all. */
export function authorsOf(people: Record<string, string>, by: string[]): Author | null {
  const authors = by.map((id) => authorOf(people, id))
  if (authors.length === 0) return null
  return { id: authors[0]!.id, name: [...new Set(authors.map((author) => author.name))].join(', ') }
}

/** A changeset's spots as the highlights a document view draws. */
export function glowsOf(spots: Spot[], author: Author | null, hue: number, at: number): ReadonlyMap<string, Glow> {
  const glows = new Map<string, Glow>()
  for (const [record, field] of spots) glows.set(`${record ?? ''}|${field ?? ''}`, { record, field, author, hue, at })
  return glows
}

/**
 * A changeset's spots with a record it added or deleted counted once, as the
 * record: filling in a new record's fields is part of adding it, not a change
 * to each field.
 */
export function wholeRecords(spots: Spot[], before: Y.Doc, after: Y.Doc): Spot[] {
  const whole = new Set<string>()
  for (const [record] of spots) {
    if (record !== null && before.getMap('records').has(record) !== after.getMap('records').has(record)) whole.add(record)
  }
  const kept: Spot[] = spots.filter(([record, field]) => record === null || field === null || !whole.has(record))
  for (const record of whole) if (!kept.some(([each, field]) => each === record && field === null)) kept.push([record, null])
  return kept
}

/** The kinds of field whose whole value is held on the record, so two copies of it can be compared there. */
const HELD_ON_RECORD = new Set(['text', 'number', 'checkbox', 'date', 'choice', 'link', 'document', 'person', 'reference'])

/**
 * A changeset's spots without the values it wrote back as they were: changing a
 * field's kind and back within one changeset rewrites every record and changes
 * none.
 */
export function changedValues(spots: Spot[], before: Y.Doc, after: Y.Doc): Spot[] {
  const held = (doc: Y.Doc, record: string, field: string): string | undefined => {
    const entry = doc.getMap('records').get(record)
    if (!(entry instanceof Y.Map)) return undefined
    const value: unknown = entry.get(field)
    return JSON.stringify((value instanceof Y.AbstractType ? value.toJSON() : value) ?? null)
  }
  return spots.filter(([record, field]) => {
    if (record === null || field === null) return true
    const shape = after.getMap('fields').get(field)
    if (!(shape instanceof Y.Map) || !HELD_ON_RECORD.has(shape.get('kind') as string)) return true
    const was = held(before, record, field)
    return was === undefined || was !== held(after, record, field)
  })
}

/**
 * A changeset's spots with a field it added, or changed the kind of, counted
 * once, as the field: every record's value is rewritten for the new kind, and
 * that is the one change to the shape, not a change to each record.
 */
export function wholeFields(spots: Spot[], before: Y.Doc, after: Y.Doc): Spot[] {
  const kind = (doc: Y.Doc, field: string): unknown => {
    const entry = doc.getMap('fields').get(field)
    return entry instanceof Y.Map ? entry.get('kind') : undefined
  }
  const whole = new Set<string>()
  for (const [, field] of spots) {
    if (field !== null && kind(after, field) !== undefined && kind(before, field) !== kind(after, field)) whole.add(field)
  }
  const kept: Spot[] = spots.filter(([record, field]) => record === null || field === null || !whole.has(field))
  for (const field of whole) if (!kept.some(([record, each]) => record === null && each === field)) kept.push([null, field])
  return kept
}

/** How tall a changeset's bar stands, from 0.25 to 1: by how much it changed, on a scale that keeps a small one visible beside a huge one. */
export function barHeight(size: number, largest: number): number {
  if (largest <= 0) return 0.25
  return 0.25 + 0.75 * (Math.log1p(size) / Math.log1p(largest))
}
