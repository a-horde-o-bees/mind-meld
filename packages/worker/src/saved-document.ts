import * as Y from 'yjs'
import { compactionLog, compactionRule, type CompactionRule } from './compaction'
import { thinningFor, type History, type HistoryStorage } from './history'
import { CAPS, documentFull } from './limits'
import { joinSnapshot, snapshotKey, SNAPSHOT_COUNT_KEY, SNAPSHOT_THROUGH_KEY, splitSnapshot, staleKeys } from './snapshot'

const DAY = 24 * 60 * 60 * 1000

const dayStart = (time: number) => Math.floor(time / DAY) * DAY

/** What a document stores, as `SavedDocument.historySizes` answers it. */
export interface HistorySizes {
  /** Everything it stores: its snapshot and its history. */
  stored: number
  /** What it would store with all its history discarded, which no discard can free. */
  contents: number
  /**
   * Each day, oldest first: what a discard before its `start` frees, exactly,
   * and what the day's history adds, which is what a discard before the next
   * day frees beyond that.
   */
  days: { day: string; start: number; frees: number | null; bytes: number | null }[]
  /** False while some days are not yet measured: they read null, and asking again measures more of them. */
  complete: boolean
}

/**
 * The most a request for the figures encodes of the document's past states,
 * the cost of measuring them: about a second of a Worker's time. A document
 * measured before answers from what it kept, so only a large document with
 * many days not yet measured needs asking more than once.
 */
export const SIZES_BUDGET_BYTES = 128 * 1024 * 1024

/**
 * How a room's document is kept in its storage: a snapshot of the whole
 * document, and in the history every change made since. A change is saved by
 * storing it as history and nothing else, so a save writes the same few rows
 * whatever the document's size, and a load replays the changes the snapshot
 * does not hold. A fresh snapshot is saved only when a load says the replay
 * has grown too long (`compaction.ts`).
 *
 * Free of Worker-runtime imports, so loading and saving run over a plain map
 * in tests.
 */
export class SavedDocument {
  private snapshotBytes = 0
  /** The bytes of changes stored since the snapshot. */
  private pendingBytes = 0
  /** The last history entry the snapshot holds. */
  private through = 0
  private chunkCount = 0
  /**
   * Whether the history's oldest state is what the snapshot would hold, so
   * none is stored apart from it: a discard leaves the two the same.
   */
  private snapshotInBase = false

  constructor(
    private readonly storage: HistoryStorage,
    private readonly history: History,
    /** Read when needed: a room learns its name after it is built. */
    private readonly nameOf: () => string,
    private readonly log: (line: string) => void = console.log,
  ) {}

  /**
   * The most the document can be: its snapshot and every change since. Exact
   * just after a snapshot, and over by what later changes replaced until the next.
   */
  get bytes(): number {
    return this.snapshotBytes + this.pendingBytes
  }

  /** Everything the document takes in storage: its snapshot and its history, which holds the changes since. */
  get storedBytes(): number {
    return (this.snapshotInBase ? 0 : this.snapshotBytes) + this.history.bytes
  }

  /**
   * Fill `doc` with the document as it was last saved. Throws when the
   * history cannot be read: it is where changes are saved, so a room without
   * it would lose them.
   */
  async load(doc: Y.Doc, clock: () => number = Date.now): Promise<void> {
    const snapshot = await this.readSnapshot()
    if (snapshot) Y.applyUpdate(doc, snapshot)
    this.snapshotBytes = snapshot?.byteLength ?? 0
    await this.history.open(snapshot, clock())

    const through = await this.storage.get<number>(SNAPSHOT_THROUGH_KEY)
    // A snapshot from before changes were saved a row at a time holds all of them.
    this.through = through ?? this.history.head
    if (through === undefined) await this.storage.put({ [SNAPSHOT_THROUGH_KEY]: this.through })

    this.snapshotInBase = !snapshot && this.through === this.history.oldest && this.through > 0
    if (this.snapshotInBase) {
      Y.applyUpdate(doc, await this.history.oldestState())
      this.snapshotBytes = this.history.oldestBytes
    }

    const pending = await this.history.changesSince(this.through)
    for (const update of pending.updates) Y.applyUpdate(doc, update)
    this.pendingBytes = pending.bytes
    this.history.seal(this.through)

    const rule = compactionRule({ rows: pending.rows, bytes: pending.bytes, newestAt: pending.newestAt, now: clock() })
    if (rule) await this.saveSnapshot(doc, rule, { rows: pending.rows, bytes: pending.bytes })
  }

  /** Save the changes `doc` has taken since the last save. */
  async save(doc: Y.Doc): Promise<void> {
    try {
      this.pendingBytes += await this.history.flush()
    } catch (err) {
      // The change is in memory and nowhere else, so the whole document is saved instead.
      console.error(`[room ${this.nameOf()}] change not stored as history:`, err)
      await this.saveSnapshot(doc, 'history failed', { rows: 0, bytes: 0 })
    }
    // The size between snapshots is an upper bound, and a document is not
    // called full on a bound: it is measured first. One whose snapshot alone
    // is too large needs no measuring.
    if (this.pendingBytes > 0 && this.snapshotBytes <= CAPS.documentBytes && documentFull(this.bytes, 0)) {
      await this.saveSnapshot(doc, 'size check', { rows: 0, bytes: this.pendingBytes })
    }
  }

  /** Thin out the history that has aged, keeping `days` of it, never past what the snapshot holds. */
  async thinHistory(now: number, days: number): Promise<void> {
    await this.history.compact(now, thinningFor(days), this.through)
  }

  /**
   * Discard the history made before `before`, keeping the document as it stood
   * then as the oldest state. The history folds nothing a snapshot does not
   * hold, so a snapshot is saved first when changes have come since the last.
   * An instant at or after `now` discards every change, those made this very
   * millisecond included.
   */
  async discardHistory(doc: Y.Doc, before: number, now = Date.now()): Promise<void> {
    await this.save(doc)
    const upTo = before >= now ? Number.POSITIVE_INFINITY : before
    if ((await this.history.reachBefore(upTo)) > this.through) await this.saveSnapshot(doc, 'history discarded', { rows: 0, bytes: this.pendingBytes })
    const oldest = this.history.oldest
    await this.history.discard(upTo, this.through)
    if (this.history.oldest !== oldest && this.history.oldest === this.through) {
      // After the history's base is written, so a room stopped between the two still loads the whole document.
      await this.writeSnapshot(new Uint8Array())
      this.snapshotInBase = true
      this.snapshotBytes = this.history.oldestBytes
    }
  }

  /**
   * What the document stores, and how much of it a discard before the start
   * of each day would free, from the day its oldest kept change began to the
   * day of `now`, in UTC as the history merges a day's changes. Each figure is
   * what a discard would free now, as it measures the base that discard would
   * build; a discard frees the sum of the days before its own.
   */
  async historySizes(doc: Y.Doc, now: number, budget = SIZES_BUDGET_BYTES): Promise<HistorySizes> {
    await this.save(doc)
    const stored = this.storedBytes
    const oldest = await this.history.oldestChange()
    if (oldest === null) return { stored, contents: stored, days: [], complete: true }
    const starts: number[] = []
    for (let start = dayStart(oldest); start <= now; start += DAY) starts.push(start)
    const kept = await this.history.keptAfterDiscards([...starts, starts[starts.length - 1]! + DAY], budget)
    // What the snapshot takes after each discard: none once it is the oldest state kept.
    const snapshotNow = this.snapshotInBase ? 0 : this.snapshotBytes
    let retaken: number | null = null
    const snapshotAfter = (reach: number) => {
      if (reach <= this.through) return reach === this.through && reach > this.history.oldest ? 0 : snapshotNow
      if (reach === this.history.head) return 0
      return (retaken ??= Y.encodeStateAsUpdate(doc).byteLength)
    }
    const freed = kept.map(({ reach, bytes }) => (bytes === null ? null : stored - snapshotAfter(reach) - bytes))
    const days = starts.map((start, index) => {
      const [frees, next] = [freed[index]!, freed[index + 1]!]
      return { day: new Date(start).toISOString().slice(0, 10), start, frees, bytes: frees === null || next === null ? null : next - frees }
    })
    return { stored, contents: stored - freed[freed.length - 1]!, days, complete: freed.every((each) => each !== null) }
  }

  /**
   * Save the whole document as the snapshot the next load starts from, and
   * say why in the log. The changes it now holds stay in the history.
   */
  private async saveSnapshot(doc: Y.Doc, rule: CompactionRule, pending: { rows: number; bytes: number }): Promise<void> {
    const update = Y.encodeStateAsUpdate(doc)
    const through = this.history.head
    await this.writeSnapshot(update)
    this.snapshotInBase = false
    // After the snapshot it describes: a room stopped between the two replays
    // changes the snapshot already holds, which changes nothing.
    await this.storage.put({ [SNAPSHOT_THROUGH_KEY]: through })
    this.through = through
    this.history.seal(through)
    this.snapshotBytes = update.byteLength
    this.pendingBytes = 0
    this.log(compactionLog(this.nameOf(), rule, pending, update.byteLength))
  }

  private async readSnapshot(): Promise<Uint8Array | null> {
    const count = (await this.storage.get<number>(SNAPSHOT_COUNT_KEY)) ?? 0
    this.chunkCount = count
    if (count === 0) return null

    const keys = Array.from({ length: count }, (_, index) => snapshotKey(index))
    const stored = await this.storage.get<ArrayBuffer>(keys)
    const parts: Uint8Array[] = []
    for (const key of keys) {
      const chunk = stored.get(key)
      if (!chunk) {
        // A partially written snapshot is not safe to apply — treat the
        // document as empty rather than as silently truncated history.
        console.error(`[room ${this.nameOf()}] snapshot chunk ${key} missing; ignoring snapshot`)
        return null
      }
      parts.push(new Uint8Array(chunk))
    }
    return joinSnapshot(parts)
  }

  private async writeSnapshot(update: Uint8Array): Promise<void> {
    const parts = splitSnapshot(update)
    const chunks: Record<string, ArrayBuffer> = {}
    parts.forEach((part, index) => {
      chunks[snapshotKey(index)] = part.buffer as ArrayBuffer
    })

    const previous = this.chunkCount
    // Write chunks before the count so a crash mid-write leaves the old, still
    // complete snapshot addressable rather than a half-updated one.
    if (parts.length > 0) await this.storage.put(chunks)
    if (parts.length !== previous) await this.storage.put({ [SNAPSHOT_COUNT_KEY]: parts.length })
    this.chunkCount = parts.length
    const stale = staleKeys(previous, parts.length)
    if (stale.length > 0) await this.storage.delete(stale)
  }
}
