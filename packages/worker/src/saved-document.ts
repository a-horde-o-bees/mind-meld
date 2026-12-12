import * as Y from 'yjs'
import { compactionLog, compactionRule, PENDING_ROWS, replayFits, type CompactionRule } from './compaction'
import { newFillRun, thinningFor, type History, type HistoryStorage } from './history'
import { CAPS, documentFull } from './limits'
import { joinSnapshot, snapshotKey, SNAPSHOT_COUNT_KEY, SNAPSHOT_THROUGH_KEY, splitSnapshot, staleKeys } from './snapshot'

const DAY = 24 * 60 * 60 * 1000

const dayStart = (time: number) => Math.floor(time / DAY) * DAY

/**
 * Set once a snapshot holds a change the history failed to store: the
 * history then no longer makes the whole document, so that snapshot is never
 * let go.
 */
const SNAPSHOT_NEEDED_KEY = 'snapshot:needed'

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
  /** The clock the room loaded with, which says when a day has ended. */
  private clock: () => number = Date.now

  constructor(
    private readonly storage: HistoryStorage,
    private readonly history: History,
    /** Read when needed: a room learns its name after it is built. */
    private readonly nameOf: () => string,
    private readonly log: (line: string) => void = console.log,
    /** Lets the room take what is waiting for it, between one day's record and the next. */
    private readonly pause: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0)),
  ) {}

  /** The fill of the days' records under way, if one is. One at a time. */
  private filling: Promise<void> | null = null

  /** Settles once no fill is under way. */
  whenFilled(): Promise<void> {
    return this.filling ?? Promise.resolve()
  }

  /**
   * Start writing the records of every day that had changes and ended
   * without one, oldest first, unless a fill is under way already. Not
   * awaited by whoever starts it: it runs on its own, a day at a time,
   * pausing between days so changes and requests waiting for the room are
   * taken in between. A room stopped part-way keeps the records written,
   * and the next change or request for the figures starts again from there.
   */
  startFill(): Promise<void> {
    this.filling ??= (async () => {
      const run = newFillRun()
      try {
        while (await this.history.recordNextDay(this.clock(), run)) await this.pause()
      } catch (err) {
        console.error(`[room ${this.nameOf()}] day records not filled:`, err)
      } finally {
        this.filling = null
      }
    })()
    return this.filling
  }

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
    this.clock = clock
    const snapshot = await this.readSnapshot()
    if (snapshot) Y.applyUpdate(doc, snapshot)
    this.snapshotBytes = snapshot?.byteLength ?? 0
    await this.history.open(snapshot, clock())

    const through = await this.storage.get<number>(SNAPSHOT_THROUGH_KEY)
    // A snapshot from before changes were saved a row at a time holds all of them.
    this.through = through ?? this.history.head
    if (through === undefined) await this.storage.put({ [SNAPSHOT_THROUGH_KEY]: this.through })

    this.snapshotInBase = !snapshot && this.through === this.history.oldest
    if (this.snapshotInBase) {
      if (this.history.oldestBytes > 0) Y.applyUpdate(doc, await this.history.oldestState())
      this.snapshotBytes = this.history.oldestBytes
    }

    const pending = await this.history.changesSince(this.through)
    for (const update of pending.updates) Y.applyUpdate(doc, update)
    this.pendingBytes = pending.bytes
    this.history.seal(this.through)

    if (!this.holdsSnapshot) {
      // The history alone makes the document: a snapshot is taken only once replaying it would make a load slow.
      const replay = this.replayFromOldest()
      if (!replayFits(replay)) await this.saveSnapshot(doc, replay.rows > PENDING_ROWS ? 'pending rows' : 'pending bytes', replay)
      return
    }
    if (await this.mayLetSnapshotGo(doc)) {
      await this.letSnapshotGo()
      return
    }
    const rule = compactionRule({ rows: pending.rows, bytes: pending.bytes, newestAt: pending.newestAt, now: clock() })
    if (rule) await this.saveSnapshot(doc, rule, { rows: pending.rows, bytes: pending.bytes })
  }

  /** Whether a snapshot is stored apart from the history. */
  private get holdsSnapshot(): boolean {
    return !this.snapshotInBase && this.snapshotBytes > 0
  }

  /** What a load replays without a snapshot: the oldest state, then every change after it, counted at most. */
  private replayFromOldest(): { rows: number; bytes: number } {
    return { rows: this.history.head - this.history.oldest, bytes: this.history.bytes - this.history.oldestBytes }
  }

  private async mayLetSnapshotGo(doc: Y.Doc): Promise<boolean> {
    return replayFits(this.replayFromOldest()) && !(await this.storage.get<boolean>(SNAPSHOT_NEEDED_KEY)) && (await this.historyMakes(doc))
  }

  /** Set once this room has shown its history makes the whole document; a change the history then fails to store unsets it. */
  private proven = false

  /**
   * Whether the history alone, its oldest state and every change after it,
   * makes `doc`, shown by rebuilding it: a snapshot can hold changes the
   * history never stored, as one saved when storing them failed does, or one
   * older than the history. Compared by what each holds and has deleted, not
   * by its encoding, which can differ for the same document. Where it does
   * not, the snapshot is marked as needed and never let go.
   */
  private async historyMakes(doc: Y.Doc): Promise<boolean> {
    if (this.proven) return true
    const built = await this.history.at(this.history.head)
    this.proven = Y.equalSnapshots(Y.snapshot(built), Y.snapshot(doc))
    if (!this.proven) await this.storage.put({ [SNAPSHOT_NEEDED_KEY]: true })
    return this.proven
  }

  /**
   * Keep the document as its history alone. The snapshot is emptied before
   * the load point moves, so a room stopped between the two replays the
   * oldest state and every change after it, which is the whole document.
   */
  private async letSnapshotGo(): Promise<void> {
    await this.writeSnapshot(new Uint8Array())
    await this.storage.put({ [SNAPSHOT_THROUGH_KEY]: this.history.oldest })
    this.through = this.history.oldest
    this.history.seal(this.through)
    this.snapshotInBase = true
    this.snapshotBytes = this.history.oldestBytes
    this.pendingBytes = this.history.bytes - this.history.oldestBytes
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
    if (this.history.daysUnrecorded) void this.startFill()
  }

  /**
   * Thin out the history that has aged, keeping `days` of it, never past what
   * a snapshot holds. Without one, the history alone makes the document, so
   * any of it may fold.
   */
  async thinHistory(now: number, days: number): Promise<void> {
    const snapshot = this.holdsSnapshot
    const oldest = this.history.oldest
    await this.history.compact(now, thinningFor(days), snapshot ? this.through : this.history.head)
    if (!snapshot && this.history.oldest !== oldest) await this.letSnapshotGo()
  }

  /**
   * Discard the history made before `before`, keeping the document as it stood
   * then as the oldest state. Nothing is written but the new oldest state, so
   * a discard never stores more than before: the oldest state and the changes
   * after it already make the whole document. A snapshot goes as a load would
   * let it go, once replaying the history no longer needs one. An instant at
   * or after `now` discards every change, those made this very millisecond
   * included.
   */
  async discardHistory(doc: Y.Doc, before: number, now = Date.now()): Promise<void> {
    await this.save(doc)
    const upTo = before >= now ? Number.POSITIVE_INFINITY : before
    const oldest = this.history.oldest
    await this.history.discard(upTo, this.history.head)
    if (this.history.oldest === oldest) return
    // A snapshot held is never let go unproven, so folding past what it holds loses nothing: a load applies it first.
    if (!this.holdsSnapshot || (await this.mayLetSnapshotGo(doc))) await this.letSnapshotGo()
  }

  /**
   * What the document stores, and how much of it a discard before the start
   * of each day would free, from the day its oldest kept change began to the
   * day of `now`, in UTC as the history merges a day's changes. Each figure is
   * what a discard would free now, as it measures the base that discard would
   * build; a discard frees the sum of the days before its own.
   */
  async historySizes(doc: Y.Doc, now: number): Promise<HistorySizes> {
    await this.save(doc)
    const stored = this.storedBytes
    const oldest = await this.history.oldestChange()
    if (oldest === null) return { stored, contents: stored, days: [], complete: true }
    const starts: number[] = []
    for (let start = dayStart(oldest); start <= now; start += DAY) starts.push(start)
    const { answers, missing, entries } = await this.history.cutsBefore(starts, now)
    if (missing) void this.startFill()
    // Held apart from a history that does not make the whole document, a snapshot is never let go.
    const snapshotNow = this.holdsSnapshot ? this.snapshotBytes : 0
    const needed = snapshotNow > 0 && (Boolean(await this.storage.get<boolean>(SNAPSHOT_NEEDED_KEY)) || !(await this.historyMakes(doc)))
    // Dropping everything folds every change into one oldest state: the document as the history makes it.
    const whole = Y.encodeStateAsUpdate(needed ? await this.history.at(this.history.head) : doc).byteLength
    const history = this.history.sizes
    // As `fold` counts it: what the history takes, less the oldest state and every entry it folds, plus the state built from them.
    const dropAll = whole > history.base + entries ? { reach: this.history.oldest, bytes: history.bytes, base: history.base } : { reach: this.history.head, bytes: history.bytes - history.base - entries + whole, base: whole }
    const fits = (kept: { reach: number; bytes: number; base: number }) => kept.reach > this.history.oldest && replayFits({ rows: this.history.head - kept.reach, bytes: kept.bytes - kept.base })
    // What the snapshot takes after each discard, which lets it go as `discardHistory` does.
    const snapshotAfter = (kept: { reach: number; bytes: number; base: number }) => (snapshotNow > 0 && (needed || !fits(kept)) ? snapshotNow : 0)
    const freed = [...answers, dropAll].map((kept) => (kept === null ? null : stored - snapshotAfter(kept) - kept.bytes))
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
    if (rule === 'history failed') {
      this.proven = false
      await this.storage.put({ [SNAPSHOT_NEEDED_KEY]: true })
    }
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
