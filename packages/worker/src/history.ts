import * as Y from 'yjs'
import { changesShape, lateValues, mergeLosses, traceWhere, type Found, type Where } from './history-flags'
import { CHUNK_BYTES, joinSnapshot, splitSnapshot } from './snapshot'

/**
 * A document's change history, kept in its room's storage beside the document
 * and never inside it.
 *
 * Every change a room applies is stored as one entry, in the order the room
 * applied it, with who sent it. This is also how the room saves: its document
 * is a snapshot and the entries made since, so nothing that keeps a change may
 * fail quietly here. That order is the history's clock: an entry
 * only ever builds on the ones before it. A run of one person's changes is
 * kept as a single entry, entries past the detailed period are merged into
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

export interface Retention {
  /** Days every run of changes is kept as it was made. */
  detailDays: number
  /** Days after that a day's changes are kept as one entry. */
  snapshotDays: number
}

export const DEFAULT_RETENTION: Retention = { detailDays: 30, snapshotDays: 365 }
export const RETENTION_MOST_DAYS = 3650

/** One stored step of the history. */
export interface Entry {
  version: number
  from: number
  to: number
  /** Who sent the changes: an account id, or `agent:` and the account an agent acted for. */
  by: string[]
  /** Whether fields, choices or tables changed, as opposed to records only. */
  shape: boolean
  bytes: number
  parts: number
  flags: number
}

export interface Flag {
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
  shape: boolean
  steps: Step[]
}

export type Step = Omit<Entry, 'bytes' | 'parts' | 'flags'>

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
}

interface Recorded {
  at: number
  by: string
  shape: boolean
  update: Uint8Array
  found: Found[]
}

const META_KEY = 'history:meta'
const AUTHORS_KEY = 'history:authors'
const ENTRY = 'history:entry:'
const UPDATE = 'history:update:'
const FLAG = 'history:flag:'
const BASE = 'history:base:'

const pad = (value: number) => String(value).padStart(12, '0')
const entryKey = (version: number) => `${ENTRY}${pad(version)}`
const updateKey = (version: number, part: number) => `${UPDATE}${pad(version)}:${pad(part)}`
const flagKey = (version: number, index: number) => `${FLAG}${pad(version)}:${pad(index)}`
const baseKey = (generation: number, part: number) => `${BASE}${pad(generation)}:${pad(part)}`

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE

/** A quiet stretch this long separates one stretch of work from the next. */
export const SESSION_GAP_MS = 60 * MINUTE

/** A person's changes join their run while they keep coming this close together. */
export const RUN_GAP_MS = 5 * MINUTE
/** However steadily they come, a run ends after this long, so a day of work is more than one step. */
export const RUN_SPAN_MS = 60 * MINUTE
/**
 * A run is rewritten whole each time it grows, and storage bills by the row
 * written: kept to one chunk, a change costs two rows (the run and the
 * totals) however long the run has become.
 */
export const RUN_BYTES = CHUNK_BYTES

export const COMPACT_INTERVAL_MS = 60 * MINUTE

/** Storage takes and gives a bounded number of keys in one call. */
const KEYS_PER_CALL = 100

export const UNKNOWN_AUTHOR = 'unknown'

export class History {
  private meta: Meta = { next: 1, base: 0, baseGeneration: 0, baseParts: 0, baseBytes: 0, bytes: 0, compactedAt: 0 }
  private authors: Record<string, string> = {}
  private authorsChanged = false
  private tail: { entry: Entry; update: Uint8Array } | null = null
  private pending: Recorded[] = []
  /** No entry up to this one takes further changes: a room's snapshot already holds them. */
  private sealed = 0
  private late: Found[] = []
  private readonly seen = new WeakMap<Y.Transaction, { shape: boolean; found: Found[] }>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly storage: HistoryStorage) {}

  /**
   * Load what is stored, or start a history at the document as it stands:
   * `state` is the document before anything recorded here.
   */
  async open(state: Uint8Array | null, now: number): Promise<void> {
    const stored = await this.storage.get<Meta>(META_KEY)
    this.authors = (await this.storage.get<Record<string, string>>(AUTHORS_KEY)) ?? {}
    if (stored) {
      this.meta = stored
      return
    }
    const parts = splitSnapshot(state ?? new Uint8Array())
    this.meta = { next: 1, base: 0, baseGeneration: 0, baseParts: parts.length, baseBytes: state?.byteLength ?? 0, bytes: state?.byteLength ?? 0, compactedAt: now }
    await this.putAll({ ...chunks(parts, (part) => baseKey(0, part)), [META_KEY]: this.meta })
  }

  /** The newest entry's version, whether or not it is stored yet. */
  get head(): number {
    return this.meta.next - 1
  }

  /** The oldest state still kept. */
  get oldest(): number {
    return this.meta.base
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
   * Record every change the document takes from here on. `authorOf` names who
   * sent a change from the origin its transaction carries.
   */
  watch(doc: Y.Doc, authorOf: (origin: unknown) => string, clock: () => number = Date.now): void {
    doc.on('afterTransaction', (tr: Y.Transaction) => {
      const author = authorOf(tr.origin)
      for (const [client, state] of tr.afterState) {
        if (state === (tr.beforeState.get(client) ?? 0) || this.authors[client] !== undefined) continue
        this.authors[client] = author
        this.authorsChanged = true
      }
      // Looking for what a merge lost reads Yjs's own structures, and runs
      // while the document is finishing a change: a failure here must cost a
      // flag, never the change.
      try {
        this.seen.set(tr, { shape: changesShape(tr), found: mergeLosses(tr) })
      } catch (err) {
        console.error('[history] change not examined:', err)
      }
    })
    doc.on('update', (update: Uint8Array, origin: unknown, _doc: Y.Doc, tr: Y.Transaction) => {
      const seen = this.seen.get(tr)
      this.pending.push({ at: clock(), by: authorOf(origin), shape: seen?.shape ?? false, update, found: [...this.late, ...(seen?.found ?? [])] })
      this.late = []
    })
  }

  /** Read an arriving update before the document takes it, for what the document will discard. */
  arriving(doc: Y.Doc, update: Uint8Array): void {
    try {
      this.late.push(...lateValues(doc, update))
    } catch (err) {
      console.error('[history] arriving change not examined:', err)
    }
  }

  /** Store what has been recorded since the last call. Answers with the bytes of changes stored. */
  flush(): Promise<number> {
    return this.inTurn(() => this.write())
  }

  /** Every change stored after `version`, oldest first. */
  changesSince(version: number): Promise<Pending> {
    return this.inTurn(async () => {
      const updates: Uint8Array[] = []
      // Entries a snapshot never saw were folded away: the base holds them.
      if (version < this.meta.base && this.meta.baseParts > 0) updates.push(await this.readBase())
      const stored = await this.stored(Math.max(version, this.meta.base) + 1, this.meta.next)
      for (const entry of stored) updates.push(await this.readUpdate(entry))
      return { rows: stored.length, bytes: stored.reduce((sum, entry) => sum + entry.bytes, 0), newestAt: stored[stored.length - 1]?.to ?? 0, updates }
    })
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.queue.then(work)
    this.queue = turn.catch(() => undefined)
    return turn
  }

  private async write(): Promise<number> {
    const pending = this.pending
    this.pending = []
    if (pending.length === 0) return 0

    const puts: Record<string, unknown> = {}
    const stale: string[] = []
    let remembers: Y.Doc | null = null
    for (const each of pending) {
      const tail = await this.loadTail()
      const joins =
        tail !== null &&
        tail.entry.version > this.sealed &&
        tail.entry.by.length === 1 &&
        tail.entry.by[0] === each.by &&
        tail.entry.shape === each.shape &&
        each.at - tail.entry.to <= RUN_GAP_MS &&
        each.at - tail.entry.from <= RUN_SPAN_MS &&
        tail.entry.bytes + each.update.byteLength <= RUN_BYTES
      const update = joins ? Y.mergeUpdates([tail.update, each.update]) : each.update
      const parts = partsOf(update)
      const entry: Entry = joins
        ? { ...tail.entry, to: each.at, bytes: update.byteLength, parts: parts.length }
        : { version: this.meta.next++, from: each.at, to: each.at, by: [each.by], shape: each.shape, bytes: update.byteLength, parts: parts.length, flags: 0 }
      if (joins) {
        this.meta.bytes -= tail.entry.bytes
        for (let part = parts.length; part < tail.entry.parts; part++) stale.push(updateKey(entry.version, part))
      }
      this.meta.bytes += entry.bytes

      for (const found of each.found) {
        let where = found.where
        if (where === null && found.kind === 'late' && found.trace) {
          remembers ??= await this.build(this.meta.next - 1, false)
          where = traceWhere(remembers, found.trace)
        }
        const by = (written: { client: number; value: unknown }) => ({ by: this.authors[written.client] ?? UNKNOWN_AUTHOR, value: written.value })
        const flag: Flag =
          found.kind === 'conflict'
            ? { kind: 'conflict', version: entry.version, at: each.at, where, kept: found.kept && by(found.kept), dropped: by(found.dropped) }
            : { kind: 'late', version: entry.version, at: each.at, where, reason: found.reason, dropped: by(found.dropped) }
        puts[flagKey(entry.version, entry.flags++)] = flag
      }

      Object.assign(puts, rowsOf(entry, update, parts))
      this.tail = { entry, update }
    }
    puts[META_KEY] = this.meta
    if (this.authorsChanged) puts[AUTHORS_KEY] = this.authors
    this.authorsChanged = false
    await this.putAll(puts)
    await this.deleteAll(stale.filter((key) => !(key in puts)))
    return pending.reduce((sum, each) => sum + each.update.byteLength, 0)
  }

  private async loadTail(): Promise<{ entry: Entry; update: Uint8Array } | null> {
    if (this.tail) return this.tail
    const version = this.meta.next - 1
    if (version <= this.meta.base) return null
    const entry = await this.storage.get<StoredEntry>(entryKey(version))
    if (!entry) return null
    this.tail = { entry: entryOf(entry), update: await this.readUpdate(entry) }
    return this.tail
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

  private async stored(from: number, to: number): Promise<StoredEntry[]> {
    const stored = await this.storage.list<StoredEntry>({ prefix: ENTRY, start: entryKey(from), end: entryKey(to + 1) })
    return [...stored.values()].filter((entry) => entry.version > this.meta.base)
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
    for (const entry of await this.stored(this.meta.base + 1, version)) Y.applyUpdate(doc, await this.readUpdate(entry))
    return doc
  }

  /** The document as it stood after `version`, to read from. */
  at(version: number): Promise<Y.Doc> {
    return this.inTurn(async () => {
      await this.write()
      if (version !== this.meta.base && !(version > this.meta.base && (await this.storage.get<StoredEntry>(entryKey(version))))) {
        throw new HistoryError(`There is no version ${version}. Versions are listed by read_history, and the oldest state still kept is version ${this.meta.base}.`)
      }
      return this.build(version, true)
    })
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
      const page = found.slice(0, limit).map(({ version, from, to, by, shape }) => ({ version, from, to, by, shape }))
      return { sessions: sessionsOf(page), ...(found.length > limit ? { next: page[page.length - 1]!.version } : {}), oldest: this.meta.base }
    })
  }

  /** Where a merge lost something, newest first. Each names the version that still exists and holds its change. */
  flags(query: { cursor?: string; limit?: number } = {}): Promise<{ flags: Flag[]; next?: string }> {
    return this.inTurn(async () => {
      await this.write()
      const limit = pageSize(query.limit)
      const end = query.cursor?.startsWith(FLAG) ? query.cursor : flagKey(this.meta.next, 0)
      const stored = await this.storage.list<Flag>({ prefix: FLAG, start: flagKey(this.meta.base + 1, 0), end, reverse: true, limit: limit + 1 })
      const found = [...stored]
      const versions = (await this.stored(this.meta.base + 1, this.meta.next)).map((entry) => entry.version)
      const page = found.slice(0, limit).map(([, flag]) => ({ ...flag, version: versions.find((version) => version >= flag.version) ?? flag.version }))
      return { flags: page, ...(found.length > limit ? { next: found[limit - 1]![0] } : {}) }
    })
  }

  /**
   * Merge what has aged out of the detailed period into one entry a day, and
   * fold what has aged out of the history into the base. Nothing after
   * `through` is folded: a room's snapshot holds only what came before it,
   * and reads the rest from here.
   */
  compact(now: number, retention: Retention, through: number): Promise<void> {
    return this.inTurn(async () => {
      await this.write()
      const all = await this.stored(this.meta.base + 1, this.meta.next)
      // Left by a fold that was stopped before it finished clearing up.
      const stray = await this.storage.list<StoredEntry>({ prefix: ENTRY, end: entryKey(this.meta.base + 1) })
      await this.deleteAll([...stray.values()].flatMap((entry) => [entryKey(entry.version), ...Array.from({ length: entry.parts }, (_, part) => updateKey(entry.version, part))]))
      const dropBefore = now - (retention.detailDays + retention.snapshotDays) * DAY
      const mergeBefore = now - retention.detailDays * DAY

      const folded = all.filter((entry) => entry.to < dropBefore && entry.version <= through)
      if (folded.length > 0) await this.fold(folded)

      const aged = all.filter((entry) => !folded.includes(entry) && entry.to < mergeBefore)
      let group: StoredEntry[] = []
      const groups: StoredEntry[][] = []
      for (const entry of aged) {
        const first = group[0]
        // A change of shape stays a step of its own, so the state on either side of it can still be read.
        if (first && dayOf(first.from) === dayOf(entry.from) && first.shape === entry.shape) group.push(entry)
        else groups.push((group = [entry]))
      }
      for (const each of groups) if (each.length > 1) await this.mergeEntries(each)

      this.meta.compactedAt = now
      await this.storage.put({ [META_KEY]: this.meta })
    })
  }

  private async fold(entries: StoredEntry[]): Promise<void> {
    const last = entries[entries.length - 1]!
    const doc = await this.build(last.version, true)
    const base = Y.encodeStateAsUpdate(doc)
    const parts = splitSnapshot(base)
    const previous = { generation: this.meta.baseGeneration, parts: this.meta.baseParts }
    const generation = previous.generation + 1

    this.meta.bytes += base.byteLength - this.meta.baseBytes - entries.reduce((sum, entry) => sum + entry.bytes, 0)
    this.meta = { ...this.meta, base: last.version, baseGeneration: generation, baseParts: parts.length, baseBytes: base.byteLength }
    if (this.tail && this.tail.entry.version <= last.version) this.tail = null
    // The new base is written whole under its own keys before anything points
    // at it, and the old one goes only afterwards: a room stopped between the
    // two still has one complete base and the entries that follow it.
    await this.putAll(chunks(parts, (part) => baseKey(generation, part)))
    await this.storage.put({ [META_KEY]: this.meta })
    const flags = await this.storage.list<Flag>({ prefix: FLAG, end: flagKey(last.version + 1, 0) })
    await this.deleteAll([
      ...Array.from({ length: previous.parts }, (_, part) => baseKey(previous.generation, part)),
      ...entries.flatMap((entry) => [entryKey(entry.version), ...Array.from({ length: entry.parts }, (_, part) => updateKey(entry.version, part))]),
      ...flags.keys(),
    ])
  }

  private async mergeEntries(entries: StoredEntry[]): Promise<void> {
    const last = entries[entries.length - 1]!
    const update = Y.mergeUpdates(await Promise.all(entries.map((entry) => this.readUpdate(entry))))
    const parts = partsOf(update)
    const merged: Entry = {
      ...entryOf(last),
      from: entries[0]!.from,
      by: [...new Set(entries.flatMap((entry) => entry.by))],
      bytes: update.byteLength,
      parts: parts.length,
    }
    this.meta.bytes += merged.bytes - entries.reduce((sum, entry) => sum + entry.bytes, 0)
    if (this.tail && this.tail.entry.version <= last.version) this.tail = null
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
      current.from = step.from
      current.by = [...new Set([...current.by, ...step.by])]
      current.shape ||= step.shape
      current.steps.push(step)
    } else {
      sessions.push({ from: step.from, to: step.to, by: [...step.by], shape: step.shape, steps: [step] })
    }
  }
  return sessions
}

const PAGE_DEFAULT = 50
const PAGE_MOST = 200

function pageSize(limit: number | undefined): number {
  return Math.min(Math.max(1, Math.trunc(limit ?? PAGE_DEFAULT)), PAGE_MOST)
}

function dayOf(time: number): number {
  return Math.floor(time / DAY)
}

function chunks(parts: Uint8Array[], key: (part: number) => string): Record<string, ArrayBuffer> {
  return Object.fromEntries(parts.map((part, index) => [key(index), part.buffer as ArrayBuffer]))
}
