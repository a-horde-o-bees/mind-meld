import * as Y from 'yjs'
import { normalize } from '@mind-meld/document/collab/normalize'
import { compactionLog, compactionRule, PENDING_ROWS, replayFits, type CompactionRule } from './compaction'
import { newFillRun, thinningFor, type History, type HistoryStorage } from './history'
import { CHUNK_BYTES, snapshotKey, SNAPSHOT_COUNT_KEY, SNAPSHOT_THROUGH_KEY, splitSnapshot, staleKeys } from './snapshot'

const DAY = 24 * 60 * 60 * 1000

const dayStart = (time: number) => Math.floor(time / DAY) * DAY

/**
 * The most a document may count as (`SavedDocument.bytes`: its whole
 * history, which every past version of it is built from) for a room to build
 * a second copy of it beside its own: an isolate holds 128 MB, and measured in workerd two copies of a
 * document of many short records fit up to about 6 MB of it; this keeps a
 * third below that. A larger document's days without a record stay without
 * one, and a cut at them is not offered with a figure; it is let go while a
 * past version is built from it (`Room.readApart`).
 */
export const TWICE_MOST_BYTES = 4 * 1024 * 1024

/**
 * How long a fold the history's thinning left to the next load waits for a
 * room to load of itself, as one does once nobody has changed its document
 * for a while. A room changed without a pause for longer loads its document
 * again in place, holding changes back while it does (`Room.reload`).
 */
export const FOLD_WAIT_MS = DAY

/**
 * Stages of a fold (`History.foldInStages`) a load carries out before it
 * loads the document: a wake takes one, a few seconds, so a room opens
 * however long the fold; a load a person asked for, as a cut is, takes a
 * few more and answers what it has freed so far.
 */
export const FOLD_WAKE_STAGES = 1
export const FOLD_ASKED_STAGES = 4

/** Storage takes and gives a bounded number of keys in one call. */
const KEYS_PER_CALL = 100

/**
 * Set while a snapshot holds what the history does not, as one saved when
 * storing a change failed does, until a room stores that as a step of the
 * history. Until then the snapshot is never let go.
 */
const SNAPSHOT_NEEDED_KEY = 'snapshot:needed'

/**
 * Set once the history is shown to make the document the snapshot holds, so
 * the snapshot is kept only for load speed and is not counted. Kept between
 * wakes because showing it rebuilds the whole history, which is the slow load
 * a busy document's snapshot is there to spare.
 */
const SNAPSHOT_MADE_KEY = 'snapshot:made'

/** What a document stores, as `SavedDocument.historySizes` answers it. */
export interface HistorySizes {
  /** What it counts as now: `SavedDocument.bytes`. */
  stored: number
  /** What it would count as with all its history discarded, which no discard can free. */
  contents: number
  /**
   * Each day, oldest first: what a discard before its `start` frees, exactly,
   * and what the day's history adds, which is what a discard before the next
   * day frees beyond that.
   */
  days: { day: string; start: number; frees: number | null; bytes: number | null }[]
  /**
   * False while the room is measuring days that read null, so asking again
   * finds more of them. A day that reads null in a complete answer has no
   * record and none will be measured: the document is too large for a fill.
   */
  complete: boolean
}

/** What a document took as it was loaded: what it was loaded from, or exactly when it was encoded whole as it loaded. */
export interface Loaded {
  bytes: number
  exact: boolean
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
  /** The snapshot stored apart from the history, 0 when there is none. */
  private snapshotBytes = 0
  /** The last history entry the snapshot holds. */
  private through = 0
  private chunkCount = 0
  /** Mirror `SNAPSHOT_NEEDED_KEY` and `SNAPSHOT_MADE_KEY`; at most one is set. */
  private needed = false
  private madeByHistory = false
  /** Set once storing what the history lacks has failed, so it is tried again only at the next load or after the next failed save. */
  private mendFailed = false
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
    if (!this.fitsTwice) return this.whenFilled()
    this.filling ??= (async () => {
      const run = newFillRun()
      try {
        while (await this.history.recordNextDay(run)) await this.pause()
      } catch (err) {
        console.error(`[room ${this.nameOf()}] day records not filled:`, err)
      } finally {
        this.filling = null
      }
    })()
    return this.filling
  }

  /** Whether a second copy of the document may be built beside the room's own. */
  get fitsTwice(): boolean {
    return this.bytes <= TWICE_MOST_BYTES
  }

  /**
   * What the document counts as against its collection's storage, and in
   * every figure a user is shown: its history, the oldest state and every
   * change after it, which makes the whole document. A snapshot the history
   * makes is kept only so a load is fast, which is the system's choice, so it
   * is not counted. One the history is not shown to make holds what the
   * history does not, until a room stores that as a step, and counts in full
   * until then: the document is at most the two together, so it cannot pass
   * a limit uncounted.
   */
  get bytes(): number {
    return this.history.bytes + this.history.strayBytes + (this.holdsSnapshot && !this.madeByHistory ? this.snapshotBytes : 0)
  }

  /** Whether a fold, or deleting what one replaced, is still to be carried out. */
  get underway(): boolean {
    return this.history.foldPending || this.history.strayBytes > 0
  }

  /** Delete a bounded part of what folds replaced. */
  tidyStep(): Promise<void> {
    return this.history.tidyStep()
  }

  /** Count the wait of a fold still left from `now`, once a room has carried out what it could of it. */
  waitAgain(now: number): Promise<void> {
    return this.history.waitAgain(now)
  }

  /**
   * Fill `doc` with the document as it was last saved. Throws when the
   * history cannot be read: it is where changes are saved, so a room without
   * it would lose them. Answers what the document took as loaded, which its
   * contents do not pass. `beforeFilling` is told, before anything is put
   * in `doc`, whether the document as stored fits twice.
   */
  async load(doc: Y.Doc, clock: () => number = Date.now, stages = FOLD_WAKE_STAGES, beforeFilling?: (fitsTwice: boolean) => Promise<void>): Promise<Loaded> {
    this.clock = clock
    this.mendFailed = false
    const loaded = await this.loadFrom(doc, clock, stages, beforeFilling)
    // A day that ended while the room slept closes on the document as loaded, building nothing.
    this.history.makesDocument(!this.needed)
    await this.history.closeEnded(doc, clock())
    return loaded
  }

  private async loadFrom(doc: Y.Doc, clock: () => number, stages: number, beforeFilling?: (fitsTwice: boolean) => Promise<void>): Promise<Loaded> {
    const loaded: Loaded = { bytes: 0, exact: false }
    const take = (update: Uint8Array) => {
      Y.applyUpdate(doc, update)
      loaded.bytes += update.byteLength
    }
    let snapshot: Uint8Array | null | undefined
    await this.history.open(async () => (snapshot = await this.readSnapshot()), clock())
    // In a document of the history's own, gone before this one holds anything, so the two are never held at once.
    await this.history.foldInStages(stages)
    await this.readThrough()
    this.needed = Boolean(await this.storage.get<boolean>(SNAPSHOT_NEEDED_KEY))
    this.madeByHistory = !this.needed && Boolean(await this.storage.get<boolean>(SNAPSHOT_MADE_KEY))
    // Counted as `bytes` will count it once the snapshot is read.
    if (beforeFilling) await beforeFilling(this.history.bytes + this.history.strayBytes + (this.madeByHistory ? 0 : await this.storedSnapshotBytes()) <= TWICE_MOST_BYTES)
    // A snapshot older than the oldest state, which the history makes, holds nothing the oldest state does not, and
    // applying both would hold the document's state twice as the second is read.
    if (this.through < this.history.oldest && this.madeByHistory) this.snapshotBytes = await this.storedSnapshotBytes()
    else {
      if (snapshot === undefined) snapshot = await this.readSnapshot()
      if (snapshot) take(snapshot)
      this.snapshotBytes = snapshot?.byteLength ?? 0
    }
    snapshot = null
    if (!this.holdsSnapshot && this.through === this.history.oldest && this.history.oldestBytes > 0) take(await this.history.oldestState())
    const pending = await this.history.changesSince(this.through, take)
    this.history.seal(this.through)
    // A snapshot saved here encodes the document as loaded.
    const exactly = (bytes: number): Loaded => ({ bytes, exact: true })

    if (!this.holdsSnapshot) {
      // Left by a room stopped before the snapshot it marked was written: no snapshot holds anything the history lacks.
      if (this.needed) await this.storage.delete([SNAPSHOT_NEEDED_KEY])
      this.needed = false
      // The history alone makes the document: a snapshot is taken only once replaying it would make a load slow.
      const replay = this.replayFromOldest()
      if (!replayFits(replay)) return exactly(await this.saveSnapshot(doc, replay.rows > PENDING_ROWS ? 'pending rows' : 'pending bytes', replay))
      return loaded
    }
    // Whether the snapshot counts depends on this, so it is shown once even where replaying the history is slow.
    if (!this.madeByHistory) await this.mend(doc)
    if (await this.mayLetSnapshotGo(doc)) {
      await this.letSnapshotGo()
      return loaded
    }
    const rule = compactionRule({ rows: pending.rows, bytes: pending.bytes, newestAt: pending.newestAt, now: clock() })
    return rule ? exactly(await this.saveSnapshot(doc, rule, { rows: pending.rows, bytes: pending.bytes })) : loaded
  }

  /** Read the last history entry the snapshot holds. */
  private async readThrough(): Promise<void> {
    const through = await this.storage.get<number>(SNAPSHOT_THROUGH_KEY)
    // A snapshot from before changes were saved a row at a time holds all of them.
    this.through = through ?? this.history.head
    if (through === undefined) await this.storage.put({ [SNAPSHOT_THROUGH_KEY]: this.through })
  }

  /** What the stored snapshot takes, read from its last chunk alone: every other is a whole chunk. */
  private async storedSnapshotBytes(): Promise<number> {
    const count = (await this.storage.get<number>(SNAPSHOT_COUNT_KEY)) ?? 0
    this.chunkCount = count
    if (count === 0) return 0
    const last = await this.storage.get<ArrayBuffer>(snapshotKey(count - 1))
    return last ? (count - 1) * CHUNK_BYTES + last.byteLength : 0
  }

  /** Whether a snapshot is stored apart from the history. */
  private get holdsSnapshot(): boolean {
    return this.snapshotBytes > 0
  }

  /** What a load replays without a snapshot: the oldest state, then every change after it, counted at most. */
  private replayFromOldest(): { rows: number; bytes: number } {
    return { rows: this.history.head - this.history.oldest, bytes: this.history.bytes - this.history.oldestBytes }
  }

  private async mayLetSnapshotGo(doc: Y.Doc): Promise<boolean> {
    return replayFits(this.replayFromOldest()) && (await this.mend(doc))
  }

  /**
   * Set once this room has shown its history makes the whole document; a
   * change the history then fails to store unsets it. Kept apart from
   * `madeByHistory`, which an earlier room may have set: a snapshot is let go
   * only on what this room has shown.
   */
  private proven = false

  /**
   * Whether the history alone, its oldest state and every change after it,
   * makes `doc`, once what `doc` holds that the history lacks is stored as a
   * step of its own: a snapshot can hold changes the history never stored, as
   * one saved when storing them failed does, or one older than the history.
   * Where it then does, the snapshot is marked as made by the history; where
   * it does not, or the step cannot be stored, as needed, and it is kept.
   */
  private async mend(doc: Y.Doc): Promise<boolean> {
    if (this.proven) return true
    if (this.mendFailed) return false
    try {
      this.proven = await this.history.mend(doc, this.clock())
    } catch (err) {
      console.error(`[room ${this.nameOf()}] history not repaired:`, err)
    }
    if (this.proven) await this.markMade()
    else {
      this.mendFailed = true
      if (!this.needed) await this.markNeeded()
    }
    return this.proven
  }

  /** Mark the snapshot as holding what the history does not, before anything relies on it. */
  private async markNeeded(): Promise<void> {
    this.proven = false
    this.madeByHistory = false
    this.needed = true
    this.history.makesDocument(false)
    await this.storage.put({ [SNAPSHOT_NEEDED_KEY]: true })
    await this.storage.delete([SNAPSHOT_MADE_KEY])
  }

  /** Mark the snapshot as one the history makes. Made first: a room stopped between the two finds it still needed, and shows it again. */
  private async markMade(): Promise<void> {
    if (!this.madeByHistory) await this.storage.put({ [SNAPSHOT_MADE_KEY]: true })
    this.madeByHistory = true
    if (this.needed) await this.storage.delete([SNAPSHOT_NEEDED_KEY])
    this.needed = false
    this.history.makesDocument(true)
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
    this.snapshotBytes = 0
    await this.storage.delete([SNAPSHOT_MADE_KEY])
    this.madeByHistory = false
  }

  /** Save the changes `doc` has taken since the last save. */
  async save(doc: Y.Doc): Promise<void> {
    try {
      await this.history.flush()
    } catch (err) {
      // The change is in memory and nowhere else, so the whole document is saved instead, until the history takes it.
      console.error(`[room ${this.nameOf()}] change not stored as history:`, err)
      await this.saveSnapshot(doc, 'history failed', { rows: 0, bytes: 0 })
      return
    }
    // Storing works again, so what the snapshot holds beyond the history is stored there now, not at the next load.
    if (this.needed && (await this.mend(doc)) && replayFits(this.replayFromOldest())) await this.letSnapshotGo()
  }

  /**
   * Thin out the history that has aged, keeping `days` of it, never past what
   * a snapshot holds. Without one, the history alone makes the document, so
   * any of it may fold.
   */
  async thinHistory(now: number, days: number, live: Y.Doc | null = null): Promise<void> {
    const snapshot = this.holdsSnapshot
    const folded = await this.history.compact(now, thinningFor(days), snapshot ? this.through : this.history.head, live)
    if (folded === 'folded') await this.folded(live!)
  }

  /** Whether a fold is left to the next load, which must then be made into a fresh document. */
  get foldPending(): boolean {
    return this.history.foldPending
  }

  /** Whether a fold has been left to the next load for longer than a room waits for one to come of itself. */
  foldOverdue(now: number): boolean {
    return (this.history.foldWaited(now) ?? 0) >= FOLD_WAIT_MS
  }

  /**
   * Discard the history made before `before`, keeping the document as it stood
   * then as the oldest state. Nothing is written but the new oldest state, so
   * a discard never stores more than before: the oldest state and the changes
   * after it already make the whole document. A snapshot goes as a load would
   * let it go, once replaying the history no longer needs one. An instant at
   * or after `now` discards every change, those made this very millisecond
   * included. Answers true where the discard is carried out by the next load,
   * which the caller then makes into a fresh document in place of `doc`: only
   * a discard of every change takes its oldest state from `doc` itself.
   */
  async discardHistory(doc: Y.Doc, before: number, now = Date.now()): Promise<boolean> {
    await this.save(doc)
    const upTo = before >= now ? Number.POSITIVE_INFINITY : before
    const folded = await this.history.discard(upTo, this.history.head, now, doc)
    if (folded === 'folded') await this.folded(doc)
    return folded === 'at load'
  }

  /**
   * After `doc` became the oldest state, the history alone makes it, as a
   * load would show. A snapshot held is never let go unproven, so folding
   * past what it holds loses nothing: a load applies it as well as the base.
   */
  private async folded(doc: Y.Doc): Promise<void> {
    this.proven = true
    if (!this.holdsSnapshot || (await this.mayLetSnapshotGo(doc))) await this.letSnapshotGo()
  }

  /**
   * What the document counts as, and how much of that a discard before the start
   * of each day would free, from the day its oldest kept change belongs to,
   * to the day of `now`, in UTC as the history closes its days. Each figure is
   * what a discard would free now, as it measures the base that discard would
   * build; a discard frees the sum of the days before its own.
   */
  async historySizes(doc: Y.Doc, now: number): Promise<HistorySizes> {
    await this.save(doc)
    const stored = this.bytes
    const oldest = await this.history.oldestDay()
    if (oldest === null) return { stored, contents: stored, days: [], complete: true }
    const starts: number[] = []
    for (let start = dayStart(oldest); start <= now; start += DAY) starts.push(start)
    // A counted snapshot holds what the history does not, and no discard lets it go, so every discard frees only history.
    const counted = stored > this.history.bytes + this.history.strayBytes
    // Dropping everything folds every change into one oldest state: the document as the history makes it.
    const made = counted ? await this.history.at(this.history.head) : doc
    normalize(made)
    const whole = Y.encodeStateAsUpdate(made).byteLength
    const { answers, missing, entries } = await this.history.cutsBefore(starts, now, whole)
    const measuring = missing && this.fitsTwice
    if (measuring) void this.startFill()
    const history = this.history.sizes
    // As `fold` counts it: what the history takes, less the oldest state and every entry it folds, plus the state built from them.
    const dropAll = whole > history.base + entries ? history.bytes : history.bytes - history.base - entries + whole
    // What folds replaced and is not yet deleted goes with any discard, which tidies until none is left.
    const held = history.bytes + this.history.strayBytes
    const freed = [...answers.map((kept) => kept && kept.bytes), dropAll].map((kept) => (kept === null ? null : held - kept))
    const days = starts.map((start, index) => {
      const [frees, next] = [freed[index]!, freed[index + 1]!]
      return { day: new Date(start).toISOString().slice(0, 10), start, frees, bytes: frees === null || next === null ? null : next - frees }
    })
    // A day short of a fold under way reads null until the fold is carried out, which asking again brings closer.
    return { stored, contents: stored - freed[freed.length - 1]!, days, complete: !this.history.foldPending && (!measuring || freed.every((each) => each !== null)) }
  }

  /**
   * Save the whole document as the snapshot the next load starts from, and
   * say why in the log. The changes it now holds stay in the history.
   * Answers what the document takes.
   */
  private async saveSnapshot(doc: Y.Doc, rule: CompactionRule, pending: { rows: number; bytes: number }): Promise<number> {
    normalize(doc)
    const update = Y.encodeStateAsUpdate(doc)
    const through = this.history.head
    // Marked first: a room stopped before the snapshot is written keeps the one before, which is kept until the history is shown to make the document.
    if (rule === 'history failed') {
      this.mendFailed = false
      await this.markNeeded()
    }
    const fromHistory = !this.holdsSnapshot && !this.needed
    await this.writeSnapshot(update)
    if (fromHistory) {
      await this.storage.put({ [SNAPSHOT_MADE_KEY]: true })
      this.madeByHistory = true
    }
    // After the snapshot it describes: a room stopped between the two replays
    // changes the snapshot already holds, which changes nothing.
    await this.storage.put({ [SNAPSHOT_THROUGH_KEY]: through })
    this.through = through
    this.history.seal(through)
    this.snapshotBytes = update.byteLength
    this.log(compactionLog(this.nameOf(), rule, pending, update.byteLength))
    return update.byteLength
  }

  private async readSnapshot(): Promise<Uint8Array | null> {
    const count = (await this.storage.get<number>(SNAPSHOT_COUNT_KEY)) ?? 0
    this.chunkCount = count
    if (count === 0) return null

    // Read a call's worth of chunks at a time into the one copy the document is loaded from, so only those
    // chunks are held beside it.
    let whole = new Uint8Array(count * CHUNK_BYTES)
    let length = 0
    for (let start = 0; start < count; start += KEYS_PER_CALL) {
      const keys = Array.from({ length: Math.min(KEYS_PER_CALL, count - start) }, (_, index) => snapshotKey(start + index))
      const stored = await this.storage.get<ArrayBuffer>(keys)
      for (const key of keys) {
        const chunk = stored.get(key)
        if (!chunk) {
          // A partially written snapshot is not safe to apply — treat the
          // document as empty rather than as silently truncated history.
          console.error(`[room ${this.nameOf()}] snapshot chunk ${key} missing; ignoring snapshot`)
          return null
        }
        if (length + chunk.byteLength > whole.byteLength) {
          const grown = new Uint8Array(Math.max(2 * whole.byteLength, length + chunk.byteLength))
          grown.set(whole.subarray(0, length))
          whole = grown
        }
        whole.set(new Uint8Array(chunk), length)
        length += chunk.byteLength
      }
    }
    return whole.subarray(0, length)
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
