import * as Y from 'yjs'
import { compactionLog, compactionRule, type CompactionRule } from './compaction'
import type { History, HistoryStorage, Retention } from './history'
import { CAPS, documentFull } from './limits'
import { joinSnapshot, snapshotKey, SNAPSHOT_COUNT_KEY, SNAPSHOT_THROUGH_KEY, splitSnapshot, staleKeys } from './snapshot'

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
    return this.snapshotBytes + this.history.bytes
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

    const started = clock()
    const pending = await this.history.changesSince(this.through)
    for (const update of pending.updates) Y.applyUpdate(doc, update)
    // The clock a Worker reads stands still while it computes and moves on
    // only when something is read or written, so the replay is timed across
    // a read made after it.
    await this.storage.get(SNAPSHOT_COUNT_KEY)
    const replayMs = clock() - started
    this.pendingBytes = pending.bytes
    this.history.seal(this.through)

    const rule = compactionRule({ rows: pending.rows, replayMs, newestAt: pending.newestAt, now: clock() })
    if (rule) await this.saveSnapshot(doc, rule, { rows: pending.rows, bytes: pending.bytes, replayMs })
  }

  /** Save the changes `doc` has taken since the last save. */
  async save(doc: Y.Doc): Promise<void> {
    try {
      this.pendingBytes += await this.history.flush()
    } catch (err) {
      // The change is in memory and nowhere else, so the whole document is saved instead.
      console.error(`[room ${this.nameOf()}] change not stored as history:`, err)
      await this.saveSnapshot(doc, 'history failed', { rows: 0, bytes: 0, replayMs: null })
    }
    // The size between snapshots is an upper bound, and a document is not
    // called full on a bound: it is measured first. One whose snapshot alone
    // is too large needs no measuring.
    if (this.pendingBytes > 0 && this.snapshotBytes <= CAPS.documentBytes && documentFull(this.bytes, 0)) {
      await this.saveSnapshot(doc, 'size check', { rows: 0, bytes: this.pendingBytes, replayMs: null })
    }
  }

  /** Thin out the history that has aged, never past what the snapshot holds. */
  async thinHistory(now: number, retention: Retention): Promise<void> {
    await this.history.compact(now, retention, this.through)
  }

  /**
   * Save the whole document as the snapshot the next load starts from, and
   * say why in the log. The changes it now holds stay in the history.
   */
  private async saveSnapshot(doc: Y.Doc, rule: CompactionRule, pending: { rows: number; bytes: number; replayMs: number | null }): Promise<void> {
    const update = Y.encodeStateAsUpdate(doc)
    const through = this.history.head
    await this.writeSnapshot(update)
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
