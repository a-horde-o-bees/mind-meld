import * as Y from 'yjs'
import { changesStructure, lateValues, conflictLosses, traceWhere, type Loss, type Where } from './history-lost'
import { CHUNK_BYTES, joinSnapshot, splitSnapshot } from './snapshot'
import { SESSION_GAP_MS } from '@mind-meld/core/collab/history-walk'
import { sameSeen, type Seen } from '@mind-meld/core/lib/seen'
import { UNKNOWN_WRITER } from '@mind-meld/core/lib/writers'
import { spotsOf } from '@mind-meld/core/collab/spots'
import { normalize } from '@mind-meld/core/collab/normalize'
import type { Past } from '@mind-meld/core/collab/operations'

export { SESSION_GAP_MS }

/**
 * A document's change history, kept in its room's storage beside the document
 * and never inside it.
 *
 * Every change a room applies is stored as one entry, in the order the room
 * applied it, with who sent it. This is also how the room saves: its document
 * is a snapshot and the entries made since, so nothing that keeps a change may
 * fail quietly here. That order is the history's clock: an entry
 * only ever builds on the ones before it. One person's changes to one field
 * are kept as a single entry, entries past the detailed period are merged into
 * one a day, and those past the whole period are folded into the base, the
 * oldest state still held. Any entry's state is the base with every entry up
 * to it applied.
 *
 * Free of Worker-runtime imports, so it runs over a plain map in tests.
 */

/** The part of a Durable Object's storage the history uses. */
export interface HistoryStorage {
  get<T>(key: string): Promise<T | undefined>
  get<T>(keys: string[]): Promise<Map<string, T>>
  put(entries: Record<string, unknown>): Promise<void>
  delete(keys: string[]): Promise<number>
  list<T>(options: { prefix: string; start?: string; end?: string; reverse?: boolean; limit?: number }): Promise<Map<string, T>>
}

/** A refusal the asker is told about in words. */
export class HistoryError extends Error {}

/** How the history kept is thinned: the server's to decide, never a person's. */
export interface Thinning {
  /** Days every entry is kept as it was made. */
  detailDays: number
  /** Days after that a day's changes are kept as one entry. */
  snapshotDays: number
}

/** Days of history kept where nobody has said otherwise. */
export const DEFAULT_HISTORY_DAYS = 365
export const RETENTION_MOST_DAYS = 3650
const DETAIL_DAYS = 30

/** How a history kept for `days` is thinned. */
export function thinningFor(days: number): Thinning {
  const detailDays = Math.min(days, DETAIL_DAYS)
  return { detailDays, snapshotDays: days - detailDays }
}

/** One stored step of the history. */
export interface Entry {
  version: number
  from: number
  to: number
  /** Who sent the changes: an account id, or `agent:` and the account an agent acted for. */
  by: string[]
  /** Whether fields, choices or tables changed, as opposed to records only. */
  structure: boolean
  bytes: number
  parts: number
  /** How many values combining lost in it, each kept under its own key. */
  lost: number
  /** The one record and field every change in the entry was made to. Absent when they were made to more than one. */
  place?: string
  /** What its writer had on screen as they made it. Absent when their device did not say, as for work done offline, and for an agent. */
  seen?: Seen
  /** The history's revision when the entry was last written. */
  written: number
  /**
   * The start of the UTC day the step belongs to, which a discard before the
   * next midnight folds it with: the day the step that opened its day began
   * in (see `begins`).
   */
  day: number
}

export interface LostValue {
  kind: 'conflict' | 'late'
  /** The entry the change arrived in. */
  version: number
  at: number
  where: Where | null
  reason?: 'removed' | 'no field'
  kept?: { by: string; value: unknown } | null
  dropped: { by: string; value: unknown }
}

/** An entry as stored: its changes ride in the same row when they fit one, so a change that joins a run writes one row for it. */
type StoredEntry = Entry & { inline?: ArrayBuffer }

const entryOf = ({ inline: _inline, ...entry }: StoredEntry): Entry => entry

/** Changes stored after a point, for a room to bring its snapshot up to date with. */
export interface Pending {
  rows: number
  bytes: number
  /** When the newest of them was made. */
  newestAt: number
  updates: Uint8Array[]
}

/** Steps that read as one stretch of work: no gap between them as long as `SESSION_GAP_MS`. */
export interface Session {
  from: number
  to: number
  by: string[]
  structure: boolean
  steps: Step[]
}

export type Step = Omit<Entry, 'bytes' | 'parts' | 'lost' | 'place' | 'day' | 'written'>

/** Everything the history holds, for a device to walk through without asking again. */
export interface Whole {
  /** The version the base is the state of. */
  oldest: number
  /** Empty while the history still starts at an empty document. */
  base: Uint8Array
  /** Every entry after the base, oldest first, each with the changes it holds. */
  steps: (Step & { update: Uint8Array })[]
  lost: LostValue[]
}

interface Meta {
  next: number
  /** Every entry up to this one is folded into the base. */
  base: number
  baseGeneration: number
  baseParts: number
  baseBytes: number
  /** What the base and every entry take together. */
  bytes: number
  compactedAt: number
  /** Counts every write that adds or rewrites an entry. */
  revision: number
  /** When the newest change stored was made. Absent until a change is stored with it counted. */
  changedAt?: number
  /**
   * The day the steps now being made belong to, until it closes. Absent once
   * it closed with no step made since, and in a history with no step yet.
   */
  openDay?: number
  /** Every entry up to this one is to be folded into the base, a stage at a time (`foldInStages`). */
  folding?: number
  /** When a fold was first left to the next load, until one is made. */
  foldAsked?: number
  /**
   * The most the base may take as the fold left stands now: what it took when
   * the fold was asked, plus what every entry folded since took. A checkpoint
   * within it leaves the base and the entries still to fold taking no more
   * than they did then, so the whole fold never stores more than before.
   */
  foldRoom?: number
  /** What folds have replaced and is still to be deleted, which `tidy` deletes a bounded part of at a time. */
  strays?: Strays
}

/**
 * Rows a fold replaced: the base of `generation`, unless its `parts` are
 * deleted already, and every entry and lost value at or before the base.
 * They still take `bytes` in storage.
 */
interface Strays {
  generation: number
  parts: number
  baseBytes: number
  bytes: number
}

/**
 * How much of a fold one stage carries out, and how much of what folds
 * replaced one tidy deletes. A stage replays the base and then entries, and
 * at the end of each stage writes the document as it then stands as the new
 * base: that checkpoint is the stage's progress, kept however the room is
 * stopped after it, and it costs a write of the whole base, so a stage is a
 * few seconds of work rather than a page. Counted in entries and bytes, not
 * time: a Worker's clock stands still while it computes.
 */
export interface FoldLimits {
  /** Entries a stage replays before it writes its checkpoint. */
  stageRows: number
  /** Bytes of changes a stage replays before it writes its checkpoint. */
  stageBytes: number
  /** Entries one tidy deletes. */
  tidyRows: number
}

// Measured in workerd on documents of 10 MB, a stage that replayed 5 MB of changes and wrote its checkpoint added under a
// second to a load; these keep a stage to about that, a few seconds at the most.
export const FOLD_LIMITS: FoldLimits = { stageRows: 10_000, stageBytes: 8 * 1024 * 1024, tidyRows: 10_000 }

/** What a request to fold came to: nothing to fold, folded at once, or left to the next load. */
export type Folded = 'none' | 'folded' | 'at load'

interface Recorded {
  at: number
  by: string
  structure: boolean
  seen: Seen | null
  place: string | null
  update: Uint8Array
  found: Loss[]
  /** What the document took, normalised and encoded whole, just before this change was applied: measured only where it may close a day. */
  before?: number
}

const META_KEY = 'history:meta'
const WRITERS_KEY = 'history:writers'
const ENTRY = 'history:entry:'
const UPDATE = 'history:update:'
const LOST = 'history:lost:'
const BASE = 'history:base:'
const DAY_RECORD = 'history:day:'

const pad = (value: number) => String(value).padStart(12, '0')
const entryKey = (version: number) => `${ENTRY}${pad(version)}`
const updateKey = (version: number, part: number) => `${UPDATE}${pad(version)}:${pad(part)}`
const lostKey = (version: number, index: number) => `${LOST}${pad(version)}:${pad(index)}`
const baseKey = (generation: number, part: number) => `${BASE}${pad(generation)}:${pad(part)}`
const dayKey = (day: number) => `${DAY_RECORD}${pad(day)}`

/**
 * What a day that steps belong to left, kept from when the day closed: the
 * newest entry a discard before the next midnight folds, which is the last
 * step of that day, and what the document as that entry left it takes,
 * normalised and encoded as a base. A day closes at the first change after
 * midnight made while no step can take another change, so no step in
 * progress is ever divided, and the record is measured on the room's own
 * document as it stands then. Neither figure changes when entries are merged
 * or folded later, since those keep the document at each close as it was; it
 * goes when its day is folded into the base.
 */
export interface DayRecord {
  reach: number
  base: number
}

/** A fill of the days' records in progress: the replay it measures them with, kept between days. */
export interface FillRun {
  entries: Entry[] | null
  doc: Y.Doc | null
  applied: number
  revision: number
  generation: number
}

export const newFillRun = (): FillRun => ({ entries: null, doc: null, applied: 0, revision: -1, generation: -1 })

/**
 * Who sent what is written under one number: one writer for all of it, or
 * each writer with the clock their part begins at, oldest first. A number
 * takes a second part only when someone else sends a change under it, so it
 * is nearly always one writer.
 */
type ClientWriters = string | [clock: number, writer: string][]

/** Where a thing was written: the number it was written under and its clock there. */
export interface WrittenAt {
  client: number
  clock: number
}

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE


/**
 * An entry is rewritten whole each time it grows, and storage bills by the row
 * written: kept to one chunk, a change costs two rows (the entry and the
 * totals) however long the entry has become.
 */
export const RUN_BYTES = CHUNK_BYTES
/**
 * How far back a change looks for its writer's entry. Other people's changes
 * to other fields do not end an entry, so it need not be the newest one.
 */
export const JOIN_REACH = 8

export const COMPACT_INTERVAL_MS = 60 * MINUTE

/** Storage takes and gives a bounded number of keys in one call. */
const KEYS_PER_CALL = 100
/** Entries read in one call: at most this many entries' changes are held at once where they are worked through in order. */
export const ENTRIES_PER_PAGE = 64

export class History {
  private meta: Meta = { next: 1, base: 0, baseGeneration: 0, baseParts: 0, baseBytes: 0, bytes: 0, compactedAt: 0, revision: 0 }
  private writersByClient: Record<string, ClientWriters> = {}
  private writersChanged = false
  /** The newest entries, oldest first, with the changes of those small enough to grow. Null until read. */
  private recent: { entry: Entry; update: Uint8Array | null }[] | null = null
  private pending: Recorded[] = []
  /** No entry up to this one takes further changes: a room's snapshot already holds them. */
  private sealed = 0
  private late: Loss[] = []
  /** Counts every change the watched document takes, so a measurement is used only for the state it was taken in. */
  private changes = 0
  /** Changes being stored: until they are, the newest entries in `recent` do not say which steps are in progress. */
  private storing = 0
  private measured: { changes: number; base: number } | null = null
  /** Whether the history makes the document it watches once what is recorded is stored: false while a snapshot holds what it does not. */
  private makes = true
  private readonly examined = new WeakMap<Y.Transaction, { structure: boolean; place: string | null; found: Loss[] }>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly storage: HistoryStorage,
    private readonly limits: FoldLimits = FOLD_LIMITS,
  ) {}

  /**
   * Load what is stored, or start a history at the document as it stands:
   * `state` is the document before anything recorded here.
   */
  async open(state: Uint8Array | null | (() => Promise<Uint8Array | null>), now: number): Promise<void> {
    const stored = await this.storage.get<Meta>(META_KEY)
    this.writersByClient = (await this.storage.get<Record<string, ClientWriters>>(WRITERS_KEY)) ?? {}
    this.recent = null
    this.measured = null
    if (stored) {
      this.meta = stored
      if (stored.strays) await this.tidy()
      // While a day is due to close, which steps are in progress is asked before each change.
      if (this.dayDue(now)) await this.loadRecent()
      return
    }
    if (typeof state === 'function') state = await state()
    const parts = splitSnapshot(state ?? new Uint8Array())
    this.meta = { next: 1, base: 0, baseGeneration: 0, baseParts: parts.length, baseBytes: state?.byteLength ?? 0, bytes: state?.byteLength ?? 0, compactedAt: now, revision: 0 }
    await this.putAll({ ...chunks(parts, (part) => baseKey(0, part)), [META_KEY]: this.meta })
  }

  /**
   * Say whether the history makes the document it watches, once what is
   * recorded is stored. While a snapshot holds what the history does not, the
   * document is not the state any entry left, and no day is measured on it.
   */
  makesDocument(makes: boolean): void {
    this.makes = makes
    if (!makes) this.measured = null
  }

  /** The newest entry's version, whether or not it is stored yet. */
  get head(): number {
    return this.meta.next - 1
  }

  /** The oldest state still kept. */
  get oldest(): number {
    return this.meta.base
  }

  /** The oldest state kept, which no entry made. */
  oldestState(): Promise<Uint8Array> {
    return this.inTurn(() => this.readBase())
  }

  /** What the oldest state kept takes in storage. */
  get oldestBytes(): number {
    return this.meta.baseBytes
  }

  /** Start a new entry with the next change, leaving every entry up to `version` as it is. */
  seal(version: number): void {
    this.sealed = Math.max(this.sealed, version)
  }

  /** What the history takes in storage. */
  get bytes(): number {
    return this.meta.bytes
  }

  compactDue(now: number): boolean {
    return now - this.meta.compactedAt >= COMPACT_INTERVAL_MS
  }

  /**
   * Record every change the document takes from here on. `writerFor` names who
   * sent a change from the origin its transaction carries, and `seenOf` says
   * what they had on screen.
   */
  watch(doc: Y.Doc, writerFor: (origin: unknown) => string, clock: () => number = Date.now, lost?: (found: Loss[]) => void, seenOf: (origin: unknown) => Seen | null = () => null): void {
    // Only a change that closes a day needs the document measured just before it: see `closesNext`.
    doc.on('beforeTransaction', () => {
      if (this.measured?.changes === this.changes || !this.closesNext(clock())) return
      this.measured = null
      // Waiting updates are in the document's encoding and in no entry.
      if (!this.makes || doc.store.pendingStructs !== null || doc.store.pendingDs !== null) return
      try {
        normalize(doc)
        this.measured = { changes: this.changes, base: Y.encodeStateAsUpdate(doc).byteLength }
      } catch (err) {
        console.error('[history] day not measured:', err)
      }
    })
    doc.on('afterTransaction', (tr: Y.Transaction) => {
      const writer = writerFor(tr.origin)
      for (const [client, state] of tr.afterState) {
        const from = tr.beforeState.get(client) ?? 0
        if (state !== from) this.sent(client, from, writer)
      }
      // Looking for what combining lost reads Yjs's own structures, and runs
      // while the document is finishing a change: a failure here must cost a
      // lost value, never the change.
      try {
        // In this order: looking for losses reads maps by name, which gives a
        // top-level type not yet read a new identity the other two cannot find.
        const examined = { structure: changesStructure(tr), place: placeOf(tr), found: conflictLosses(tr) }
        this.examined.set(tr, examined)
      } catch (err) {
        console.error('[history] change not examined:', err)
      }
    })
    // Everything a change leaves is taken from here, which Yjs calls only for a transaction that changed
    // something: one taken back before it ended leaves no step, no loss and no measurement used up.
    doc.on('update', (update: Uint8Array, origin: unknown, _doc: Y.Doc, tr: Y.Transaction) => {
      const examined = this.examined.get(tr)
      if (examined && examined.found.length > 0) lost?.(examined.found)
      const before = this.measured?.changes === this.changes ? this.measured.base : undefined
      this.changes++
      const at = clock()
      this.pending.push({ at, by: writerFor(origin), structure: examined?.structure ?? false, seen: seenOf(origin), place: examined?.place ?? null, update, found: [...this.late, ...(examined?.found ?? [])], ...(before === undefined ? {} : { before }) })
      this.late = []
    })
  }

  /** Record that `writer` sent what is written under `client` from clock `from` on. */
  private sent(client: number, from: number, writer: string): void {
    const known = this.writersByClient[client]
    if (known === undefined) {
      this.writersByClient[client] = writer
      this.writersChanged = true
      return
    }
    const parts = typeof known === 'string' ? [[0, known] as [number, string]] : known
    if (parts[parts.length - 1]![1] === writer && parts[parts.length - 1]![0] <= from) return
    const kept = parts.filter(([clock]) => clock < from)
    if (kept[kept.length - 1]?.[1] !== writer) kept.push([from, writer])
    this.writersByClient[client] = kept.length === 1 ? kept[0]![1] : kept
    this.writersChanged = true
  }

  /** Who sent what is written at `at`: a writer as `watch` named them. */
  writerOf(at: WrittenAt): string {
    const known = this.writersByClient[at.client]
    if (known === undefined) return UNKNOWN_WRITER
    if (typeof known === 'string') return known
    let writer = known[0]![1]
    for (const [clock, each] of known) {
      if (clock > at.clock) break
      writer = each
    }
    return writer
  }

  /** Whether anything has been recorded written under a number. */
  used(client: number): boolean {
    return this.writersByClient[client] !== undefined
  }

  /** Every writer recorded writing under any number. */
  writers(): string[] {
    return [...new Set(Object.values(this.writersByClient).flatMap((known) => (typeof known === 'string' ? [known] : known.map(([, writer]) => writer))))]
  }

  /** Read an arriving update before the document takes it, for what the document will discard. */
  arriving(doc: Y.Doc, update: Uint8Array): void {
    try {
      this.late.push(...lateValues(doc, update))
    } catch (err) {
      console.error('[history] arriving change not examined:', err)
    }
  }

  /**
   * When the newest change recorded was made, stored yet or not: the time a
   * document last changed. Null for a history with no change it can date.
   * A history whose totals do not count it dates it by its newest step.
   */
  changedAt(): Promise<number | null> {
    return this.inTurn(async () => {
      let at = Math.max(this.meta.changedAt ?? 0, (await this.loadRecent()).at(-1)?.entry.to ?? 0)
      for (const each of this.pending) at = Math.max(at, each.at)
      return at > 0 ? at : null
    })
  }

  /** Store what has been recorded since the last call. Answers with the bytes of changes stored. */
  flush(): Promise<number> {
    return this.inTurn(() => this.write())
  }

  /**
   * Store as one step of its own, made at `at` by an unknown writer, what
   * `doc` holds or has deleted that the history does not, as when storing a
   * change failed. Answers whether the history then makes `doc`, compared by
   * what each holds and has deleted, not by its encoding, which can differ for
   * the same document. Throws when the step cannot be stored.
   */
  mend(doc: Y.Doc, at: number): Promise<boolean> {
    return this.inTurn(async () => {
      await this.write()
      const built = await this.build(this.meta.next - 1, true)
      const makes = () => Y.equalSnapshots(Y.snapshot(built), Y.snapshot(doc))
      if (makes()) return true
      // Against the state vector: the update carries the whole delete set, so a difference that only deletes is in it too.
      const missing = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(built))
      let examined = { structure: true, place: null as string | null }
      built.once('afterTransaction', (tr: Y.Transaction) => {
        examined = { structure: changesStructure(tr), place: placeOf(tr) }
      })
      Y.applyUpdate(built, missing)
      if (!makes()) return false
      // A step of its own: no change before it grows to take it in.
      this.seal(this.meta.next - 1)
      await this.store([{ at, by: UNKNOWN_WRITER, structure: examined.structure, seen: null, place: examined.place, update: missing, found: [] }])
      return true
    })
  }

  /**
   * Every change stored after `version`, oldest first: each handed to `take`
   * as it is read, so no more than a page of them is held at once, or
   * without it gathered in `updates`. Only those after `countedAfter` are
   * counted.
   */
  changesSince(version: number, take?: (update: Uint8Array) => void, countedAfter = version): Promise<Pending> {
    return this.inTurn(async () => {
      const updates: Uint8Array[] = []
      const give = take ?? ((update: Uint8Array) => updates.push(update))
      // Entries a snapshot never saw were folded away: the base holds them.
      if (version < this.meta.base && this.meta.baseParts > 0) give(await this.readBase())
      const pending: Pending = { rows: 0, bytes: 0, newestAt: 0, updates }
      for await (const page of this.pages(Math.max(version, this.meta.base) + 1, this.meta.next)) {
        for (const entry of page) {
          give(await this.readUpdate(entry))
          if (entry.version <= countedAfter) continue
          pending.rows += 1
          pending.bytes += entry.bytes
          pending.newestAt = Math.max(pending.newestAt, entry.to)
        }
      }
      return pending
    })
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.queue.then(work)
    this.queue = turn.then(
      () => undefined,
      () => undefined,
    )
    return turn
  }

  private async write(): Promise<number> {
    const pending = this.pending
    this.pending = []
    return this.store(pending)
  }

  /** Store `pending` as entries, oldest first. Answers with the bytes of changes stored. */
  private async store(pending: Recorded[]): Promise<number> {
    if (pending.length === 0) return 0
    const before = { meta: { ...this.meta }, writersChanged: this.writersChanged }
    this.storing++
    try {
      return await this.writeAll(pending)
    } catch (err) {
      // The totals and the entries a later change may grow are left as storage has them, so nothing unstored is counted or built on.
      this.meta = before.meta
      this.recent = null
      this.writersChanged ||= before.writersChanged
      throw err
    } finally {
      this.storing--
    }
  }

  private async writeAll(pending: Recorded[]): Promise<number> {
    const puts: Record<string, unknown> = {}
    const written = (this.meta.revision += 1)
    let remembers: Y.Doc | null = null
    for (const each of pending) {
      this.meta.changedAt = Math.max(this.meta.changedAt ?? each.at, each.at)
      const recent = await this.loadRecent()
      const grows = this.entryFor(each, recent)
      const day = grows ? undefined : this.begins(each, recent, puts)
      const update = grows ? Y.mergeUpdates([grows.update!, each.update]) : each.update
      const parts = partsOf(update)
      const entry: Entry = grows
        ? { ...grows.entry, to: each.at, bytes: update.byteLength, parts: parts.length, written }
        : {
            version: this.meta.next++,
            from: each.at,
            to: each.at,
            by: [each.by],
            structure: each.structure,
            bytes: update.byteLength,
            parts: parts.length,
            lost: 0,
            written,
            day: day!,
            ...(each.place === null ? {} : { place: each.place }),
            ...(each.seen === null ? {} : { seen: each.seen }),
          }
      if (grows) this.meta.bytes -= grows.entry.bytes
      this.meta.bytes += entry.bytes

      for (const found of each.found) {
        let where = found.where
        if (where === null && found.kind === 'late' && found.trace) {
          remembers ??= await this.build(this.meta.next - 1, false)
          where = traceWhere(remembers, found.trace)
        }
        const by = (written: WrittenAt & { value: unknown }) => ({ by: this.writerOf(written), value: written.value })
        const value: LostValue =
          found.kind === 'conflict'
            ? { kind: 'conflict', version: entry.version, at: each.at, where, kept: found.kept && by(found.kept), dropped: by(found.dropped) }
            : { kind: 'late', version: entry.version, at: each.at, where, reason: found.reason, dropped: by(found.dropped) }
        puts[lostKey(entry.version, entry.lost++)] = value
      }

      Object.assign(puts, rowsOf(entry, update, parts))
      const kept = { entry, update: update.byteLength <= RUN_BYTES ? update : null }
      if (grows) recent[recent.indexOf(grows)] = kept
      else recent.push(kept)
      if (recent.length > JOIN_REACH) recent.shift()
    }
    puts[META_KEY] = this.meta
    if (this.writersChanged) puts[WRITERS_KEY] = this.writersByClient
    this.writersChanged = false
    await this.putAll(puts)
    return pending.reduce((sum, each) => sum + each.update.byteLength, 0)
  }

  /**
   * A new step begins with `each`, and belongs to the day steps are being
   * made for. That day closes here when a later one has begun and no step is
   * in progress, so nothing being made is divided: its record is what the
   * document took just before `each`, the state the newest entry left, and
   * `each` opens its own day. A change made while a step is in progress, or
   * one the document was not measured for, leaves the day open, and the
   * steps begun meanwhile belong to it; it closes at the next change that
   * finds nothing in progress.
   */
  private begins(each: Recorded, recent: { entry: Entry; update: Uint8Array | null }[], puts: Record<string, unknown>): number {
    const day = this.meta.openDay
    if (day !== undefined && day >= dayStart(each.at)) return day
    if (day !== undefined && this.meta.next - 1 > this.meta.base) {
      if (each.before === undefined || this.openSteps(each.at, recent).length > 0) return day
      puts[dayKey(day)] = { reach: this.meta.next - 1, base: each.before } satisfies DayRecord
    }
    this.meta.openDay = dayStart(each.at)
    return this.meta.openDay
  }

  private async loadRecent(): Promise<{ entry: Entry; update: Uint8Array | null }[]> {
    if (this.recent) return this.recent
    const stored = await this.storage.list<StoredEntry>({ prefix: ENTRY, start: entryKey(this.meta.base + 1), end: entryKey(this.meta.next), reverse: true, limit: JOIN_REACH })
    this.recent = [...stored.values()].reverse().map((entry) => ({ entry: entryOf(entry), update: entry.inline ? new Uint8Array(entry.inline) : null }))
    return this.recent
  }

  /**
   * The entry a change adds to: its writer's last one, when that is to the
   * same record and field, made on the same screen in the same stretch of
   * work, and nothing since could have touched that field. Anyone else's change to it, or to more than one
   * place, ends the entry; so does the writer's own change anywhere else.
   */
  private entryFor(each: Recorded, recent: { entry: Entry; update: Uint8Array | null }[]): { entry: Entry; update: Uint8Array | null } | null {
    if (each.place === null) return null
    const index = this.inProgress(each.by, each.seen, each.at, recent)
    if (index === null || blocked(recent, index, each.place)) return null
    const { entry } = recent[index]!
    return entry.place === each.place && entry.structure === each.structure && entry.bytes + each.update.byteLength <= RUN_BYTES ? recent[index]! : null
  }

  /**
   * Where in `recent` the step is that a change by `by` on `seen` at `at`
   * would add to, as `entryFor` judges it from all it knows before the change
   * is made: who makes it, where they see it, when, and what stands between.
   * What the change touches, whether it changes structure and how large it is
   * are known only once it is made.
   */
  private inProgress(by: string, seen: Seen | null, at: number, recent: { entry: Entry; update: Uint8Array | null }[]): number | null {
    for (let index = recent.length - 1; index >= 0; index--) {
      const { entry, update } = recent[index]!
      if (entry.version <= this.sealed || entry.place === undefined || entry.by.length !== 1) return null
      if (entry.by[0] !== by) continue
      return sameSeen(entry.seen, seen) && update !== null && at - entry.to < SESSION_GAP_MS ? index : null
    }
    return null
  }

  /** The steps in `recent` that a change at `at` could still add to, by `entryFor`'s rule: each one its writer's step in progress. */
  private openSteps(at: number, recent: { entry: Entry; update: Uint8Array | null }[]): Entry[] {
    return recent
      .filter(({ entry }, index) => entry.by.length === 1 && this.inProgress(entry.by[0]!, entry.seen ?? null, at, recent) === index && !blocked(recent, index, entry.place!))
      .map(({ entry }) => entry)
  }

  /** Whether a day closed before now is due, and steps have been made since the last close. */
  private dayDue(now: number): boolean {
    return this.meta.openDay !== undefined && this.meta.openDay < dayStart(now) && this.meta.next - 1 > this.meta.base
  }

  /**
   * Whether a change made now closes a day: one is due, and no step is in
   * progress, so the change begins a step of its own whatever it touches. A
   * change that may add to a step, its writer's own included, closes
   * nothing, so the same writer carrying on a run is never measured. While
   * changes wait to be stored, which steps are in progress is not known, and
   * the day waits.
   */
  private closesNext(now: number): boolean {
    if (!this.dayDue(now) || !this.recent || this.pending.length > 0 || this.storing > 0) return false
    return this.openSteps(now, this.recent).length === 0
  }

  private async readUpdate(entry: StoredEntry): Promise<Uint8Array> {
    if (entry.inline) return new Uint8Array(entry.inline)
    return this.readChunks(Array.from({ length: entry.parts }, (_, part) => updateKey(entry.version, part)))
  }

  private async readBase(): Promise<Uint8Array> {
    return this.readChunks(Array.from({ length: this.meta.baseParts }, (_, part) => baseKey(this.meta.baseGeneration, part)))
  }

  private async readChunks(keys: string[]): Promise<Uint8Array> {
    const parts: Uint8Array[] = []
    for (let start = 0; start < keys.length; start += KEYS_PER_CALL) {
      const slice = keys.slice(start, start + KEYS_PER_CALL)
      const stored = await this.storage.get<ArrayBuffer>(slice)
      for (const key of slice) {
        const chunk = stored.get(key)
        if (!chunk) throw new Error(`history chunk ${key} is missing`)
        parts.push(new Uint8Array(chunk))
      }
    }
    return joinSnapshot(parts)
  }

  // Issued without waiting between them, so storage commits them as one write.
  private async putAll(entries: Record<string, unknown>): Promise<void> {
    const keys = Object.keys(entries)
    const calls: Promise<void>[] = []
    for (let start = 0; start < keys.length; start += KEYS_PER_CALL) {
      calls.push(this.storage.put(Object.fromEntries(keys.slice(start, start + KEYS_PER_CALL).map((key) => [key, entries[key]]))))
    }
    await Promise.all(calls)
  }

  private async deleteAll(keys: string[]): Promise<void> {
    const calls: Promise<number>[] = []
    for (let start = 0; start < keys.length; start += KEYS_PER_CALL) calls.push(this.storage.delete(keys.slice(start, start + KEYS_PER_CALL)))
    await Promise.all(calls)
  }

  /** The entries from `from` to `to` after the base, without their changes. */
  private async stored(from: number, to: number): Promise<Entry[]> {
    const found: Entry[] = []
    for await (const page of this.pages(Math.max(from, this.meta.base + 1), to)) for (const entry of page) found.push(entryOf(entry))
    return found
  }

  /** The entries from `from` to `to`, oldest first, with their changes, a page at a time. */
  private async *pages(from: number, to: number): AsyncGenerator<StoredEntry[]> {
    for (let start = from; start <= to; ) {
      const page = [...(await this.storage.list<StoredEntry>({ prefix: ENTRY, start: entryKey(start), end: entryKey(to + 1), limit: ENTRIES_PER_PAGE })).values()]
      if (page.length === 0) return
      yield page
      start = page[page.length - 1]!.version + 1
    }
  }

  /** Apply to `doc` the changes of every entry from `from` to `to` after the base, oldest first, telling `each` of every entry applied. */
  private async apply(doc: Y.Doc, from: number, to: number, each?: (entry: Entry) => void): Promise<void> {
    for await (const page of this.pages(Math.max(from, this.meta.base + 1), to)) {
      for (const entry of page) {
        Y.applyUpdate(doc, await this.readUpdate(entry))
        each?.(entry)
      }
    }
  }

  /**
   * The document as it stood after `version`. Without `forgets`, it keeps the
   * contents of what was removed since the base, which a room's document does
   * not.
   */
  private async build(version: number, forgets: boolean): Promise<Y.Doc> {
    const doc = new Y.Doc({ gc: forgets })
    const base = await this.readBase()
    if (base.byteLength > 0) Y.applyUpdate(doc, base)
    await this.apply(doc, this.meta.base + 1, version)
    return doc
  }

  /** The document as it stood after `version`, to read from. */
  async at(version: number): Promise<Y.Doc> {
    return (await this.past(version)).doc
  }

  /** The document as it stood after `version`, with when that version was made: null for the oldest state kept, which no entry made. */
  past(version: number): Promise<Past> {
    return this.inTurn(async () => {
      await this.write()
      const found = (await this.replay([version], (past) => past)).get(version)
      if (!found) throw new HistoryError(`There is no version ${version}. Versions are listed by read with history, and the oldest state still kept is version ${this.meta.base}.`)
      return found
    })
  }

  /** Each of `versions` that history keeps, as `past` gives it, all built in one pass. One not kept is left out. */
  pasts(versions: number[]): Promise<Map<number, Past>> {
    return this.inTurn(async () => {
      await this.write()
      // The replay carries on in its one document, so a state kept is copied unless nothing is applied after it.
      return this.replay(versions, (past, last) => (last ? past : { ...past, doc: copyOf(past.doc) }))
    })
  }

  /**
   * What `take` makes of each of `versions` that history keeps, all in one
   * pass: `take` is handed the one document the pass builds, as it stands at
   * each version in turn, and nothing of it once the pass moves on, so no
   * two versions are ever held at once. One not kept is left out.
   */
  taken<T>(versions: number[], take: (past: Past, version: number) => T): Promise<Map<number, T>> {
    return this.inTurn(async () => {
      await this.write()
      return this.replay(versions, (past, _last, version) => take(past, version))
    })
  }

  /** Replay the history up to the newest of `versions`, handing `keep` the document as it stands at each, and whether nothing more is applied to it after. */
  private async replay<T>(versions: number[], keep: (past: Past, last: boolean, version: number) => T): Promise<Map<number, T>> {
    const found = new Map<number, T>()
    const wanted = new Set(versions)
    const reach = Math.max(...versions.filter((version) => version >= this.meta.base && version < this.meta.next))
    if (!Number.isFinite(reach)) return found

    const doc = new Y.Doc({ gc: true })
    let held: { version: number; at: number | null } | null = null
    const base = await this.readBase()
    if (base.byteLength > 0) Y.applyUpdate(doc, base)
    if (wanted.has(this.meta.base)) held = { version: this.meta.base, at: null }
    for await (const page of this.pages(this.meta.base + 1, reach)) {
      for (const entry of page) {
        if (held) found.set(held.version, keep({ doc, at: held.at }, false, held.version))
        held = null
        Y.applyUpdate(doc, await this.readUpdate(entry))
        if (wanted.has(entry.version)) held = { version: entry.version, at: entry.to }
      }
    }
    if (held) found.set(held.version, keep({ doc, at: held.at }, true, held.version))
    return found
  }

  /**
   * The history, newest first, as stretches of work with their steps inside.
   * A page holds `limit` steps, so a stretch can run on into the next page.
   */
  versions(query: { before?: number; limit?: number } = {}): Promise<{ sessions: Session[]; next?: number; oldest: number }> {
    return this.inTurn(async () => {
      await this.write()
      const limit = pageSize(query.limit)
      const stored = await this.storage.list<StoredEntry>({ prefix: ENTRY, start: entryKey(this.meta.base + 1), end: entryKey(query.before ?? this.meta.next), reverse: true, limit: limit + 1 })
      const found = [...stored.values()]
      const page = found.slice(0, limit).map(({ version, from, to, by, structure, seen }) => ({ version, from, to, by, structure, ...(seen ? { seen } : {}) }))
      return { sessions: sessionsOf(page), ...(found.length > limit ? { next: page[page.length - 1]!.version } : {}), oldest: this.meta.base }
    })
  }

  /** The base and every entry after it. Applying the base and then each step in turn gives each version. */
  whole(): Promise<Whole> {
    return this.inTurn(async () => {
      await this.write()
      const base = this.meta.baseParts > 0 ? await this.readBase() : new Uint8Array()
      const steps: Whole['steps'] = []
      for await (const page of this.pages(this.meta.base + 1, this.meta.next)) {
        for (const entry of page) {
          const { version, from, to, by, structure, seen } = entry
          steps.push({ version, from, to, by, structure, ...(seen ? { seen } : {}), update: await this.readUpdate(entry) })
        }
      }
      const lost = await this.storage.list<LostValue>({ prefix: LOST, start: lostKey(this.meta.base + 1, 0) })
      return { oldest: this.meta.base, base, steps, lost: [...lost.values()] }
    })
  }

  /**
   * One page of the history for a device to download: the steps after
   * `after`, up to the head the download began at, bounded by `STEPS_PAGE_BYTES`
   * and `STEPS_PAGE_COUNT`. Without `mark` it is the first page, which begins
   * after the oldest state; the oldest state, and any step too large for a
   * page, are fetched apart with `bytesOf`. Answers `changed` when anything
   * the download has already been sent may no longer be what history holds,
   * so the download starts again.
   */
  stepsPage(query: { after?: number; mark?: HistoryMark } = {}): Promise<StepsPage | { changed: true }> {
    return this.inTurn(async () => {
      await this.write()
      const { mark } = query
      if (mark) {
        const moved = mark.generation !== this.meta.baseGeneration || mark.oldest !== this.meta.base || mark.compacted !== this.meta.compactedAt
        if (moved || query.after === undefined || (await this.rewrittenSince(mark.revision, query.after))) return { changed: true }
      }
      const head = mark?.head ?? this.meta.next - 1
      const steps: PageStep[] = []
      let bytes = 0
      let start = (mark ? query.after! : this.meta.base) + 1
      reading: while (start <= head && steps.length < STEPS_PAGE_COUNT) {
        const listed = [...(await this.storage.list<StoredEntry>({ prefix: ENTRY, start: entryKey(start), end: entryKey(head + 1), limit: Math.min(ENTRIES_PER_PAGE, STEPS_PAGE_COUNT - steps.length) })).values()]
        if (listed.length === 0) break
        for (const entry of listed) {
          const alone = entry.bytes > STEPS_PAGE_BYTES
          if (!alone && bytes + entry.bytes > STEPS_PAGE_BYTES) break reading
          const { version, from, to, by, structure, seen, lost } = entry
          steps.push({ version, from, to, by, structure, ...(seen ? { seen } : {}), bytes: entry.bytes, ...(lost > 0 ? { conflicts: lost } : {}), update: alone ? null : await this.readUpdate(entry) })
          if (!alone) bytes += entry.bytes
        }
        start = listed[listed.length - 1]!.version + 1
      }
      const next: HistoryMark = { generation: this.meta.baseGeneration, oldest: this.meta.base, compacted: this.meta.compactedAt, head, revision: this.meta.revision }
      return { mark: next, ...(mark ? {} : { oldestBytes: this.meta.baseParts > 0 ? this.meta.baseBytes : 0, total: this.meta.bytes }), steps }
    })
  }

  /**
   * Whether an entry up to `through` was written after `revision`. Only the
   * newest `JOIN_REACH` entries take further changes (`entryFor`), and a merge
   * or a fold changes the mark itself, so those are the only ones read.
   */
  private async rewrittenSince(revision: number, through: number): Promise<boolean> {
    const newest = await this.storage.list<StoredEntry>({ prefix: ENTRY, start: entryKey(this.meta.base + 1), end: entryKey(through + 1), reverse: true, limit: JOIN_REACH })
    return [...newest.values()].some((entry) => entry.written > revision)
  }

  /**
   * The bytes of the oldest state, or of one step stored in parts, read a few
   * parts at a time as they are taken: null when the oldest state is no longer
   * of `generation`, or the step is not stored in parts. Throws on reaching a
   * part that has gone since, as a fold removes them.
   */
  async bytesOf(of: 'oldest' | number, generation: number): Promise<AsyncGenerator<Uint8Array> | null> {
    if (generation !== this.meta.baseGeneration) return null
    const entry = of === 'oldest' ? null : await this.storage.get<StoredEntry>(entryKey(of))
    if (of !== 'oldest' && (!entry || entry.parts === 0)) return null
    const keys = entry ? Array.from({ length: entry.parts }, (_, part) => updateKey(entry.version, part)) : Array.from({ length: this.meta.baseParts }, (_, part) => baseKey(generation, part))
    const storage = this.storage
    async function* parts(): AsyncGenerator<Uint8Array> {
      for (let start = 0; start < keys.length; start += BYTES_PARTS_PER_READ) {
        const slice = keys.slice(start, start + BYTES_PARTS_PER_READ)
        const stored = await storage.get<ArrayBuffer>(slice)
        for (const key of slice) {
          const part = stored.get(key)
          if (!part) throw new Error(`history part ${key} is gone`)
          yield new Uint8Array(part)
        }
      }
    }
    return parts()
  }

  /** Where combining changes lost something, newest first. Each names the version that still exists and holds its change. */
  lost(query: { cursor?: string; limit?: number } = {}): Promise<{ lost: LostValue[]; next?: string }> {
    return this.inTurn(async () => {
      await this.write()
      const limit = pageSize(query.limit)
      const end = query.cursor?.startsWith(LOST) ? query.cursor : lostKey(this.meta.next, 0)
      const stored = await this.storage.list<LostValue>({ prefix: LOST, start: lostKey(this.meta.base + 1, 0), end, reverse: true, limit: limit + 1 })
      const found = [...stored]
      const versions = await this.versionsHolding(found.slice(0, limit).map(([, lost]) => lost.version))
      const page = found.slice(0, limit).map(([, lost]) => ({ ...lost, version: versions.find((version) => version >= lost.version) ?? lost.version }))
      return { lost: page, ...(found.length > limit ? { next: found[limit - 1]![0] } : {}) }
    })
  }

  /** The versions of the entries kept from the oldest of `wanted` to the first at or after the newest of them. */
  private async versionsHolding(wanted: number[]): Promise<number[]> {
    const versions: number[] = []
    if (wanted.length === 0) return versions
    const newest = Math.max(...wanted)
    for await (const page of this.pages(Math.min(...wanted), this.meta.next)) {
      for (const entry of page) {
        versions.push(entry.version)
        if (entry.version >= newest) return versions
      }
    }
    return versions
  }

  /**
   * Merge what has aged out of the detailed period into one entry a day, and
   * fold what has aged out of the history into the base. Nothing after
   * `through` is folded: a room's snapshot holds only what came before it,
   * and reads the rest from here.
   */
  compact(now: number, thinning: Thinning, through: number, live: Y.Doc | null = null): Promise<Folded> {
    return this.inTurn(async () => {
      await this.write()
      const all = await this.stored(this.meta.base + 1, this.meta.next)
      await this.tidy()
      const dropBefore = now - (thinning.detailDays + thinning.snapshotDays) * DAY
      const mergeBefore = now - thinning.detailDays * DAY

      // A base is the state some entry left, so only a run of entries from the oldest folds.
      const end = all.findIndex((entry) => !(entry.to < dropBefore && entry.version <= through))
      const folded = await this.foldOrAsk(end === -1 ? all : all.slice(0, end), live, now)

      // Entries waiting to be folded are left as they are, so the fold replays what was asked.
      const aged = all.filter((entry) => entry.version > (this.meta.folding ?? this.meta.base) && entry.to < mergeBefore)
      let group: Entry[] = []
      const groups: Entry[][] = []
      const crosses = (entry: Entry) => dayOf(entry.from) !== dayOf(entry.to)
      for (const entry of aged) {
        const first = group[0]
        // A change of structure stays a step of its own, so the state on either side of it can still be read.
        // So does a step that runs across midnight: merged with others, it would show them as made across it
        // too. Steps merge only within the day they belong to, so no merge reaches past where a day closed,
        // and only with steps begun the same UTC day, so a merged step still lies within one day.
        const together = (a: Entry, b: Entry) => a.day === b.day && dayOf(a.from) === dayOf(b.from)
        if (first && !crosses(first) && !crosses(entry) && together(first, entry) && first.structure === entry.structure) group.push(entry)
        else groups.push((group = [entry]))
      }
      for (const each of groups) if (each.length > 1) await this.mergeEntries(each)

      this.meta.compactedAt = now
      await this.storage.put({ [META_KEY]: this.meta })
      return folded
    })
  }

  /**
   * Fold every step of a day that ended by `before` into the base, once,
   * whatever the history is kept for. Entries go oldest first and stop at the
   * first one of a later day, or after `through`. A day holds every step in
   * progress when it closed, so no step is divided: a step still being made
   * at midnight is folded whole with its day. Folded at once only where it
   * reaches the newest entry and `live` is the document the history makes;
   * otherwise left to the next load, asked at `now`.
   */
  discard(before: number, through: number, now: number, live: Y.Doc | null = null): Promise<Folded> {
    return this.inTurn(async () => {
      await this.write()
      const folded = foldedBefore(await this.stored(this.meta.base + 1, this.meta.next), before).filter((entry) => entry.version <= through)
      return this.foldOrAsk(folded, live, now)
    })
  }

  /** Whether a fold is left to the next load, or part of one. */
  get foldPending(): boolean {
    return this.meta.folding !== undefined
  }

  /** How long a fold has been left to the next load at `now`, or null when none is. */
  foldWaited(now: number): number | null {
    return this.meta.folding === undefined ? null : now - (this.meta.foldAsked ?? now)
  }

  /** Count the wait of the fold left from `now`, as a room does once it has carried out what it could of it. */
  async waitAgain(now: number): Promise<void> {
    if (this.meta.folding === undefined) return
    this.meta = { ...this.meta, foldAsked: now }
    await this.storage.put({ [META_KEY]: this.meta })
  }

  /** What folds have replaced and is still stored, until tidied away. */
  get strayBytes(): number {
    return this.meta.strays?.bytes ?? 0
  }

  /** Delete a bounded part of what folds have replaced. */
  tidyStep(): Promise<void> {
    return this.inTurn(() => this.tidy())
  }

  /**
   * Fold `entries`, a run from the oldest kept, into the base. The base is
   * the document as the last of them left it, which a room holds only once
   * every change is folded and nothing waits to be stored: then it is taken
   * from `live`, the room's own document. Any other fold is left to the next
   * load, which replays the history into the document it loads and takes the
   * base on the way, so no second copy of the document is ever built.
   */
  private async foldOrAsk(entries: Entry[], live: Y.Doc | null, now: number): Promise<Folded> {
    if (entries.length === 0) return 'none'
    const last = entries[entries.length - 1]!
    const left = { folding: this.meta.folding, foldAsked: this.meta.foldAsked, foldRoom: this.meta.foldRoom }
    // Asked before anything else is written, so a fold stopped part-way is carried out by the next load.
    const meta: Meta = { ...this.meta, folding: Math.max(this.meta.folding ?? 0, last.version), foldAsked: this.meta.foldAsked ?? now, foldRoom: this.meta.foldRoom ?? this.meta.baseBytes }
    await this.storage.put({ [META_KEY]: meta })
    this.meta = meta
    if (!live || last.version !== this.meta.next - 1 || !this.makes || this.pending.length > 0 || !settled(live)) return 'at load'
    if (await this.foldFrom(live, entries)) return 'folded'
    await this.dropFold(left)
    return 'none'
  }

  /** Forget the fold left to the next load, or go back to the one `left` there before. */
  private async dropFold(left: { folding?: number; foldAsked?: number; foldRoom?: number } = {}): Promise<void> {
    const { folding: _folding, foldAsked: _asked, foldRoom: _room, ...rest } = this.meta
    const meta: Meta = left.folding === undefined ? rest : { ...rest, folding: left.folding, foldAsked: left.foldAsked, foldRoom: left.foldRoom }
    await this.storage.put({ [META_KEY]: meta })
    this.meta = meta
  }

  /**
   * Carry out up to `stages` stages of the fold left, building the document
   * in a copy of its own, which a room loads only before or in place of the
   * document it holds, never beside it. A stage applies entries from where
   * the base now stands until it has replayed as much as `limits` allow, then
   * writes the document as it then stands as the base, which is the stage's
   * progress: a stage stopped part-way leaves the base where the last one put
   * it, and the next starts from there. A checkpoint that would store more
   * than the base and entries it replaces is not written, and the stage goes
   * on to the next page; the last, at the end of the fold, is then dropped as
   * if never asked. Answers whether the whole fold is carried out.
   */
  foldInStages(stages = Number.POSITIVE_INFINITY): Promise<boolean> {
    return this.inTurn(async () => {
      if (this.meta.strays) await this.tidy()
      const through = this.meta.folding
      if (through === undefined) return true
      if (through <= this.meta.base) {
        await this.dropFold()
        return true
      }
      const doc = new Y.Doc({ gc: true })
      if (this.meta.baseParts > 0) Y.applyUpdate(doc, await this.readBase())
      const bound = { rows: this.limits.stageRows, bytes: this.limits.stageBytes }
      let folded: Entry[] = []
      let replayed = { rows: 0, bytes: 0 }
      let next = { ...bound }
      let done = 0
      for await (const page of this.pages(this.meta.base + 1, through)) {
        for (const entry of page) {
          Y.applyUpdate(doc, await this.readUpdate(entry))
          folded.push(entryOf(entry))
          replayed = { rows: replayed.rows + 1, bytes: replayed.bytes + entry.bytes }
          if (entry.version === through || (replayed.rows < next.rows && replayed.bytes < next.bytes)) continue
          // A checkpoint refused is tried again a quarter of a stage on, not at every entry: each try encodes the whole.
          if (!(await this.foldFrom(doc, folded))) {
            next = { rows: replayed.rows + Math.ceil(bound.rows / 4), bytes: replayed.bytes + Math.ceil(bound.bytes / 4) }
            continue
          }
          folded = []
          replayed = { rows: 0, bytes: 0 }
          next = { ...bound }
          if (++done >= stages) return false
        }
      }
      if (folded.length > 0 && folded[folded.length - 1]!.version === through && (await this.foldFrom(doc, folded))) return true
      // The end of the fold would store more than it frees: nothing more is folded.
      await this.dropFold()
      return true
    })
  }

  /**
   * Close the day steps are being made for on `doc`, the document the
   * history makes, where a later day has begun and no step can take another
   * change: the next change would close it on the same state. Measures
   * nothing while a change is waiting to be stored.
   */
  closeEnded(doc: Y.Doc, now: number): Promise<void> {
    return this.inTurn(async () => {
      await this.write()
      const day = this.meta.openDay
      if (day === undefined || !this.dayDue(now) || !this.makes || this.pending.length > 0) return
      if (this.openSteps(now, await this.loadRecent()).length > 0) return
      if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null) return
      normalize(doc)
      const record: DayRecord = { reach: this.meta.next - 1, base: Y.encodeStateAsUpdate(doc).byteLength }
      delete this.meta.openDay
      await this.putAll({ [dayKey(day)]: record, [META_KEY]: this.meta })
    })
  }

  /**
   * Write the record of the oldest day that closed without one, carrying the
   * replay that measures it in `run` to the next call. Answers whether there
   * was one. Each call is one turn of the history, so changes saved between
   * calls are stored in between; a replay a change has since made stale is
   * started again.
   */
  recordNextDay(run: FillRun): Promise<boolean> {
    return this.inTurn(async () => {
      await this.write()
      if (!run.entries || run.revision !== (this.meta.revision) || run.generation !== this.meta.baseGeneration) {
        const entries = await this.stored(this.meta.base + 1, this.meta.next)
        const replayed = run.entries?.[run.applied - 1]?.version ?? null
        const stale = run.generation !== this.meta.baseGeneration || entries.some((entry) => replayed !== null && entry.version <= replayed && entry.written > run.revision)
        if (stale) Object.assign(run, { doc: null, applied: 0 })
        else run.applied = entries.filter((entry) => replayed !== null && entry.version <= replayed).length
        Object.assign(run, { entries, revision: this.meta.revision, generation: this.meta.baseGeneration })
      }
      const all = run.entries!
      const { days, records } = await this.dayRecords(all)
      const day = days.find((each) => !holds(records.get(each), all, each))
      if (day === undefined) return false
      const end = foldedBefore(all, day + DAY).length
      if (!run.doc) {
        run.doc = new Y.Doc({ gc: true })
        const base = await this.readBase()
        if (base.byteLength > 0) Y.applyUpdate(run.doc, base)
      }
      if (run.applied < end) await this.apply(run.doc, all[run.applied]!.version, all[end - 1]!.version, () => run.applied++)
      normalize(run.doc)
      const record: DayRecord = { reach: all[end - 1]!.version, base: Y.encodeStateAsUpdate(run.doc).byteLength }
      await this.storage.put({ [dayKey(day)]: record })
      return true
    })
  }

  /**
   * Every day that steps belong to but the newest, ascending, and the records
   * kept for days. A record of a day folded away whole goes with it. The one
   * notion of which days need a record, for the room's fill and the figures
   * alike; the newest needs none, since a discard before any later day folds
   * every step. Each step says which day it belongs to, so a fill finds the
   * days where the room closed them.
   */
  private async dayRecords(all: Entry[]): Promise<{ days: number[]; records: Map<number, DayRecord> }> {
    const days = [...new Set(all.map((entry) => entry.day))].sort((a, b) => a - b).slice(0, -1)
    const records = new Map([...(await this.storage.list<DayRecord>({ prefix: DAY_RECORD }))].map(([key, record]) => [Number(key.slice(DAY_RECORD.length)), record]))
    const gone = [...records.keys()].filter((day) => all.length === 0 || day < all[0]!.day)
    await this.deleteAll(gone.map(dayKey))
    for (const day of gone) records.delete(day)
    return { days, records }
  }

  /**
   * What the history would take after a discard before each of `befores`
   * that falls at a midnight before `now`, and the newest entry each would
   * fold, worked out from the records of the days that steps belong to and
   * the entries' sizes, building nothing. A cut that folds every step is
   * worked out from `whole`, what the document the history makes takes
   * normalised and encoded, and answers null without it. A cut that needs a
   * day with no record answers null, and so does any cut after the last
   * midnight. Also answers whether a closed day lacks its record, and what
   * the entries stored take, which a discard of all of them folds.
   */
  cutsBefore(befores: number[], now: number, whole: number | null = null): Promise<{ answers: ({ reach: number; bytes: number; base: number } | null)[]; missing: boolean; entries: number }> {
    return this.inTurn(async () => {
      await this.write()
      const all = await this.stored(this.meta.base + 1, this.meta.next)
      const { days, records } = await this.dayRecords(all)
      const unchanged = { reach: this.meta.base, bytes: this.meta.bytes, base: this.meta.baseBytes }
      const answers = befores.map((before) => {
        if (before > dayStart(now)) return null
        const folded = foldedBefore(all, before)
        const last = folded[folded.length - 1]
        // A fold under way carries out at least that much, so a cut short of it would free more than its figure.
        if (this.meta.folding !== undefined && (last?.version ?? this.meta.base) < this.meta.folding) return null
        if (!last) return unchanged
        const record = folded.length === all.length ? (whole === null ? null : { reach: last.version, base: whole }) : records.get(last.day)
        if (!record || record.reach !== last.version) return null
        const bytes = folded.reduce((sum, entry) => sum + entry.bytes, 0)
        return grows(record.base, this.meta.foldRoom ?? this.meta.baseBytes, bytes) ? unchanged : { reach: record.reach, bytes: this.meta.bytes - this.meta.baseBytes - bytes + record.base, base: record.base }
      })
      return { answers, missing: days.some((day) => !holds(records.get(day), all, day)), entries: all.reduce((sum, entry) => sum + entry.bytes, 0) }
    })
  }

  /** What the history takes now, and what its changes after the oldest state take. */
  get sizes(): { bytes: number; base: number } {
    return { bytes: this.meta.bytes, base: this.meta.baseBytes }
  }

  /** The start of the day the oldest entry still kept belongs to, or null when every change is folded into the base. */
  oldestDay(): Promise<number | null> {
    return this.inTurn(async () => {
      await this.write()
      const first = [...(await this.storage.list<StoredEntry>({ prefix: ENTRY, start: entryKey(this.meta.base + 1), end: entryKey(this.meta.next), limit: 1 })).values()][0]
      return first ? first.day : null
    })
  }

  /**
   * Fold `entries`, every entry after the base up to the last of them, into
   * the base, taking it from `doc`, the document as that last entry left it.
   * Answers false, and writes nothing, where the base would take more than
   * they and the base do now.
   */
  private async foldFrom(doc: Y.Doc, entries: Entry[]): Promise<boolean> {
    const last = entries[entries.length - 1]!
    const folded = entries.reduce((sum, entry) => sum + entry.bytes, 0)
    normalize(doc)
    const base = Y.encodeStateAsUpdate(doc)
    const room = this.meta.foldRoom ?? this.meta.baseBytes
    if (grows(base.byteLength, room, folded)) return false
    // Strays name one old base at a time: one a fold before this left is deleted first, as a tidy would.
    let earlier = this.meta.strays
    if (earlier && earlier.parts > 0) {
      await this.deleteAll(Array.from({ length: earlier.parts }, (_, part) => baseKey(earlier!.generation, part)))
      earlier = { ...earlier, parts: 0, bytes: Math.max(0, earlier.bytes - earlier.baseBytes) }
    }
    const generation = this.meta.baseGeneration + 1
    // The new base is written whole under its own keys before anything points
    // at it, and the old one goes only afterwards: a room stopped between the
    // two still has one complete base and the entries that follow it.
    const parts = await this.writeBase(base, generation)
    const strays: Strays = { generation: this.meta.baseGeneration, parts: this.meta.baseParts, baseBytes: this.meta.baseBytes, bytes: (earlier?.bytes ?? 0) + this.meta.baseBytes + folded }
    const meta: Meta = { ...this.meta, bytes: this.meta.bytes + base.byteLength - this.meta.baseBytes - folded, base: last.version, baseGeneration: generation, baseParts: parts, baseBytes: base.byteLength, strays }
    if ((meta.folding ?? 0) <= last.version) {
      delete meta.folding
      delete meta.foldAsked
      delete meta.foldRoom
    } else meta.foldRoom = room + folded
    await this.storage.put({ [META_KEY]: meta })
    this.meta = meta
    this.recent = null
    await this.tidy()
    return true
  }

  /** Write `base` as generation `generation`, a call's worth of chunks at a time, so only those are held beside it. Answers how many it took. */
  private async writeBase(base: Uint8Array, generation: number): Promise<number> {
    const parts = Math.ceil(base.byteLength / CHUNK_BYTES)
    for (let start = 0; start < parts; start += KEYS_PER_CALL) {
      const call: Record<string, ArrayBuffer> = {}
      for (let part = start; part < Math.min(parts, start + KEYS_PER_CALL); part++) call[baseKey(generation, part)] = base.slice(part * CHUNK_BYTES, (part + 1) * CHUNK_BYTES).buffer
      await this.storage.put(call)
    }
    return parts
  }

  /**
   * Delete a bounded part of what folds replaced: the old base, then
   * entries, each one's changes before the entry itself, so no row is left
   * that nothing names, then the values lost in them. What is still stored
   * is counted until it is deleted. Deleting what is gone changes nothing,
   * so a tidy stopped part-way is taken up by the next.
   */
  private async tidy(): Promise<void> {
    const strays = this.meta.strays
    if (!strays) return
    let bytes = strays.bytes
    if (strays.parts > 0) {
      await this.deleteAll(Array.from({ length: strays.parts }, (_, part) => baseKey(strays.generation, part)))
      bytes -= strays.baseBytes
    }
    let rows = 0
    let left = true
    while (left && rows < this.limits.tidyRows) {
      const page = [...(await this.storage.list<StoredEntry>({ prefix: ENTRY, end: entryKey(this.meta.base + 1), limit: Math.min(ENTRIES_PER_PAGE, this.limits.tidyRows - rows) })).values()]
      if (page.length === 0) {
        const lost = await this.storage.list<LostValue>({ prefix: LOST, end: lostKey(this.meta.base + 1, 0), limit: Math.min(KEYS_PER_CALL, this.limits.tidyRows - rows) })
        left = lost.size > 0
        await this.deleteAll([...lost.keys()])
        rows += lost.size
        continue
      }
      await this.deleteAll(page.flatMap((entry) => Array.from({ length: entry.parts }, (_, part) => updateKey(entry.version, part))))
      await this.deleteAll(page.map((entry) => entryKey(entry.version)))
      bytes -= page.reduce((sum, entry) => sum + entry.bytes, 0)
      rows += page.length
    }
    const { strays: _strays, ...rest } = this.meta
    this.meta = left ? { ...rest, strays: { ...strays, parts: 0, bytes: Math.max(0, bytes) } } : rest
    await this.storage.put({ [META_KEY]: this.meta })
  }

  private async mergeEntries(entries: Entry[]): Promise<void> {
    const last = entries[entries.length - 1]!
    // Merged in one call, which needs every one of them at once: a group is one day's entries. Entries outside
    // the group can sit among them.
    const merging = new Set(entries.map((entry) => entry.version))
    const updates: Uint8Array[] = []
    for await (const page of this.pages(entries[0]!.version, last.version)) for (const entry of page) if (merging.has(entry.version)) updates.push(await this.readUpdate(entry))
    const update = Y.mergeUpdates(updates)
    const parts = partsOf(update)
    const { place: _place, seen: _seen, ...rest } = last
    const merged: Entry = {
      ...rest,
      from: entries[0]!.from,
      by: [...new Set(entries.flatMap((entry) => entry.by))],
      bytes: update.byteLength,
      parts: parts.length,
      written: (this.meta.revision += 1),
    }
    this.meta.bytes += merged.bytes - entries.reduce((sum, entry) => sum + entry.bytes, 0)
    this.recent = null
    // The merged entry takes the last one's place before the others go, and
    // applying a change twice changes nothing, so a room stopped between the
    // two reads the same history.
    await this.putAll({ ...rowsOf(merged, update, parts), [META_KEY]: this.meta })
    await this.deleteAll([
      ...Array.from({ length: Math.max(0, last.parts - parts.length) }, (_, index) => updateKey(last.version, parts.length + index)),
      ...entries.slice(0, -1).flatMap((entry) => [entryKey(entry.version), ...Array.from({ length: entry.parts }, (_, part) => updateKey(entry.version, part))]),
    ])
  }
}

/**
 * Whether a base built from the old one and the entries it folds would take
 * more than they do. An encoding of the whole can be a few bytes longer than
 * the changes that made it, where later insertions split what one change
 * wrote; such a fold is not made, so folding never adds to what is stored.
 */
/** Whether someone changed `place` after the entry at `index` of `recent`, which ends that entry: nothing adds to it any more. */
function blocked(recent: { entry: Entry }[], index: number, place: string): boolean {
  return recent.slice(index + 1).some((other) => other.entry.place === place)
}

/** Whether `doc` holds no change waiting for one it builds on: a room's document stores such a change in no entry, yet encodes it. */
function settled(doc: Y.Doc): boolean {
  return doc.store.pendingStructs === null && doc.store.pendingDs === null
}

function grows(built: number, base: number, folded: number): boolean {
  return built > base + folded
}

/** The entries, oldest first, up to the first one whose day has not ended by `before`. */
function foldedBefore<T extends Entry>(entries: T[], before: number): T[] {
  const end = entries.findIndex((entry) => entry.day + DAY > before)
  return end === -1 ? entries : entries.slice(0, end)
}

/** Whether `record` is the record of `day`: it reaches the last step of that day. */
function holds(record: DayRecord | undefined, entries: Entry[], day: number): boolean {
  return record !== undefined && record.reach === foldedBefore(entries, day + DAY).pop()?.version
}

/** The rows of its own an entry's changes need: none when they fit beside the entry. */
function partsOf(update: Uint8Array): Uint8Array[] {
  return update.byteLength <= CHUNK_BYTES ? [] : splitSnapshot(update)
}

function rowsOf(entry: Entry, update: Uint8Array, parts: Uint8Array[]): Record<string, unknown> {
  const stored: StoredEntry = parts.length === 0 ? { ...entry, inline: update.slice().buffer as ArrayBuffer } : entry
  return { ...chunks(parts, (part) => updateKey(entry.version, part)), [entryKey(entry.version)]: stored }
}

/** Gather steps, given newest first, into stretches of work. */
export function sessionsOf(steps: Step[]): Session[] {
  const sessions: Session[] = []
  for (const step of steps) {
    const current = sessions[sessions.length - 1]
    if (current && current.from - step.to < SESSION_GAP_MS) {
      current.from = Math.min(current.from, step.from)
      current.to = Math.max(current.to, step.to)
      current.by = [...new Set([...current.by, ...step.by])]
      current.structure ||= step.structure
      current.steps.push(step)
    } else {
      sessions.push({ from: step.from, to: step.to, by: [...step.by], structure: step.structure, steps: [step] })
    }
  }
  return sessions
}

const PAGE_DEFAULT = 50
const PAGE_MOST = 200

function pageSize(limit: number | undefined): number {
  return Math.min(Math.max(1, Math.trunc(limit ?? PAGE_DEFAULT)), PAGE_MOST)
}

/** The one record and field a change was made to, or null when it was made to several or to none the app shows. */
function placeOf(tr: Y.Transaction): string | null {
  const places = new Set(spotsOf(tr).map(([record, field]) => `${record ?? ''}|${field ?? ''}`))
  return places.size === 1 ? [...places][0]! : null
}

function copyOf(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc({ gc: true })
  Y.applyUpdateV2(copy, Y.encodeStateAsUpdateV2(doc))
  return copy
}

function dayStart(time: number): number {
  return dayOf(time) * DAY
}

function dayOf(time: number): number {
  return Math.floor(time / DAY)
}

function chunks(parts: Uint8Array[], key: (part: number) => string): Record<string, ArrayBuffer> {
  return Object.fromEntries(parts.map((part, index) => [key(index), part.buffer as ArrayBuffer]))
}

/**
 * A page of a download holds at most this many bytes of changes, and this
 * many steps, so neither the room nor the Worker holds more than a page of
 * history at once to answer it, however long the history is. A step larger
 * than a page on its own is sent apart, as the oldest state is.
 */
export const STEPS_PAGE_BYTES = 1024 * 1024
export const STEPS_PAGE_COUNT = 500
/** Parts of the oldest state, or of a step sent apart, read from storage at once while they are sent. */
export const BYTES_PARTS_PER_READ = 8

/**
 * What a download checks each page against. Every field but `head` and
 * `revision` changes when the oldest state is replaced or entries are merged
 * or removed; `revision` is the history's when the page was read, so the next
 * page can tell whether an entry already sent was written since; `head` stays
 * the newest version when the download began, so it ends.
 */
export interface HistoryMark {
  generation: number
  oldest: number
  compacted: number
  head: number
  revision: number
}

/** A step of a download: its changes, or null when it is sent apart, with how much they take and how many values combining lost in it. */
export type PageStep = Step & { bytes: number; conflicts?: number; update: Uint8Array | null }

export interface StepsPage {
  mark: HistoryMark
  /** On the first page: what the oldest state takes, and what the oldest state and every step take together, for a device to show how far it has got. */
  oldestBytes?: number
  total?: number
  /** Empty once the download has every step up to the head it began at. */
  steps: PageStep[]
}

/** A mark as a device sent it back, or null when it is not one. */
export function readMark(value: unknown): HistoryMark | null {
  if (!value || typeof value !== 'object') return null
  const mark = value as Record<string, unknown>
  const fields = ['generation', 'oldest', 'compacted', 'head', 'revision'] as const
  if (!fields.every((field) => Number.isSafeInteger(mark[field]))) return null
  return Object.fromEntries(fields.map((field) => [field, mark[field]])) as unknown as HistoryMark
}
