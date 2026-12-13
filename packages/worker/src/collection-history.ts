import {
  ContentsReplay,
  type CollectionHistoryContents,
  type CollectionHistoryEntry,
  type CollectionHistoryPage,
  type CollectionHistoryThing,
  type CollectionHistoryDifference,
} from '@mind-meld/core/collab/collection-history'
import type { OnlineChangeRecordCollection } from '@mind-meld/core/collab/online'
import { accountOf } from '@mind-meld/core/lib/writers'
import { CollectionError, membership } from './collections'
import { HistoryError, type History, type HistoryMark } from './history'
import { namesOf } from './history-names'
import { collectionsNamed, movesBetween, readOnlineRecord, type RecordedMove } from './online-record'
import { collectionOfListRoom, listRoomOf } from './routing'

/**
 * A collection's history as one list, newest first: the steps of its list's
 * history, each as the differences it made, merged with the record of its
 * online changes. The Worker asks the list's room for its part and the
 * database for the other, and merges a page of each.
 *
 * Kept free of Worker-runtime imports beyond the D1 types, so it runs against
 * a real SQLite database and a plain history in tests.
 */

const DAY = 24 * 60 * 60 * 1000

export const PAGE_DEFAULT = 50
export const PAGE_MOST = 200

/** A move and the list's step that carried it out are written a moment apart: a step this long after a move, or less, can be its part. */
const MOVE_REACH_MS = 10 * 60 * 1000

/** Where a page of the list's part ends: older than `at`, or stored at `at` as an earlier step. */
export interface ContentsBefore {
  at: number
  version: number
}

/** What the list's room answers for its part of a page of the history. */
export type ContentsHistoryAnswer =
  | {
      /** Newest first: at most one more than asked, which says there are more. */
      entries: CollectionHistoryContents[]
      /** The history as it stood when read: a page after this one is read against it. */
      mark: string
      /** What each document and folder asked for was last called, by id, where the list knew it. */
      titles: Record<string, string>
    }
  | { changed: true }

const markOf = (mark: HistoryMark) => `${mark.generation}.${mark.oldest}.${mark.compacted}`

/** Whether `entry` comes after `before` in the order a page is read in: newest first, then the later step first. */
const olderThan = (entry: CollectionHistoryContents, before: ContentsBefore) => entry.at < before.at || (entry.at === before.at && entry.version < before.version)

/**
 * The differences each step of a collection's list made, worked out once by
 * replaying its history and kept in the room's memory while it is awake:
 * steps stored since are replayed onto it as a page is read, and a history
 * thinned or folded since is replayed again whole. Nothing of it is stored.
 * Only a collection's list keeps one: a document's room holds one copy of its
 * document, never a second.
 */
export class ContentsHistory {
  private replay: ContentsReplay | null = null
  private mark: HistoryMark | null = null
  /** The newest step replayed. */
  private version = 0
  /** The steps that made a difference, oldest first by when they were stored. */
  private entries: CollectionHistoryContents[] = []

  constructor(
    room: string,
    private readonly history: History,
  ) {
    if (collectionOfListRoom(room) === null) throw new Error(`${room} is not a collection’s list, and keeps no history of contents`)
  }

  /** The steps stored at `since` or after and before `before`, newest first, at most `limit` and one more. */
  async page(query: { since: number; limit: number; before?: ContentsBefore; mark?: string; titled?: string[] }): Promise<ContentsHistoryAnswer> {
    await this.catchUp()
    const mark = markOf(this.mark!)
    if (query.before && query.mark !== mark) return { changed: true }
    const entries: CollectionHistoryContents[] = []
    for (let at = this.entries.length - 1; at >= 0 && entries.length <= query.limit; at -= 1) {
      const entry = this.entries[at]!
      if (entry.at < query.since) break
      if (!query.before || olderThan(entry, query.before)) entries.push(entry)
    }
    const titles: Record<string, string> = {}
    for (const id of query.titled ?? []) {
      const called = this.replay!.calledNow(id)
      if (called !== undefined) titles[id] = called
    }
    return { entries, mark, titles }
  }

  /** Replay what was stored since the last page, or everything again where the history was thinned or folded meanwhile. */
  private async catchUp(): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!this.replay) {
        const oldest = this.history.oldest
        this.replay = new ContentsReplay(await this.history.oldestState())
        this.version = oldest
        this.mark = null
        this.entries = []
      }
      if (await this.replayStored()) return
      this.replay = null
    }
    throw new HistoryError('The history kept changing while it was read. Try again.')
  }

  /** Replay every step stored after the newest replayed, answering false where the history no longer follows on from it. */
  private async replayStored(): Promise<boolean> {
    // What the room has recorded and not yet stored is stored first, so the newest step is the one to read up to.
    await this.history.flush()
    for (;;) {
      const page = await this.history.stepsPage(this.mark ? { after: this.version, mark: { ...this.mark, head: this.history.head } } : {})
      if ('changed' in page) return false
      if (!this.mark && page.mark.oldest !== this.version) return false
      this.mark = page.mark
      if (page.steps.length === 0) return true
      for (const step of page.steps) {
        const update = step.update ?? (await this.whole(step.version))
        if (!update) return false
        const differences = this.replay!.step(update)
        this.version = step.version
        if (differences.length === 0) continue
        const entry: CollectionHistoryContents = { kind: 'contents', version: step.version, from: step.from, at: step.to, writers: step.by, differences }
        // Steps are stored in the order they are made, and nearly always by when: one that is not goes where its time puts it.
        let at = this.entries.length
        while (at > 0 && !olderThan(this.entries[at - 1]!, entry)) at -= 1
        this.entries.splice(at, 0, entry)
      }
    }
  }

  /** A step too large for a page of steps, read whole, or null where it has gone since. */
  private async whole(version: number): Promise<Uint8Array | null> {
    const parts = await this.history.bytesOf(version, this.mark!.generation)
    if (!parts) return null
    const read: Uint8Array[] = []
    for await (const part of parts) read.push(part)
    const joined = new Uint8Array(read.reduce((sum, part) => sum + part.byteLength, 0))
    let at = 0
    for (const part of read) {
      joined.set(part, at)
      at += part.byteLength
    }
    return joined
  }
}

/** Where a page of the history ends, as `next` and `cursor` carry it. */
interface Cursor {
  at: number
  /** Which part the last entry of the page came from: at one instant, the list's steps come before the record's entries. */
  kind: 'contents' | 'online'
  /** The step's version, or the record entry's id. */
  n: number
  /** The list's history as the page was read. */
  mark: string
}

function cursorOf(entry: CollectionHistoryEntry, mark: string): string {
  return [entry.at, entry.kind === 'contents' ? 'c' : 'o', entry.kind === 'contents' ? entry.version : entry.id, mark].join(':')
}

function readCursor(text: unknown): Cursor | null {
  if (typeof text !== 'string') return null
  const [at, kind, n, mark] = text.split(':')
  if (!at || !n || mark === undefined || (kind !== 'c' && kind !== 'o') || !Number.isSafeInteger(Number(at)) || !Number.isSafeInteger(Number(n))) return null
  return { at: Number(at), kind: kind === 'c' ? 'contents' : 'online', n: Number(n), mark }
}

/** Newest first; at one instant the list's steps first, then the later of each. */
function newer(a: CollectionHistoryEntry, b: CollectionHistoryEntry): number {
  if (a.at !== b.at) return b.at - a.at
  if (a.kind !== b.kind) return a.kind === 'contents' ? -1 : 1
  return a.kind === 'contents' ? (b as CollectionHistoryContents).version - a.version : (b as { id: number }).id - a.id
}

function pageSize(limit: unknown): number {
  return Math.min(Math.max(1, Math.trunc(typeof limit === 'number' && Number.isFinite(limit) ? limit : PAGE_DEFAULT)), PAGE_MOST)
}

/** How a member reaches a room: the list's room, for its part of the history. */
export type ReachRoom = (room: string, call: { call: 'contents_history'; since: number; limit: number; before?: ContentsBefore; mark?: string; titled?: string[] }) => Promise<unknown>

/**
 * A page of a collection's history as one member reads it, newest first:
 * what was kept of the collection's history days, from both parts. The
 * record's entries are named as `readOnlineRecord` names them, and every
 * account the page names is named as it is called today.
 */
export async function readCollectionHistory(db: D1Database, userId: string, collection: string, query: { cursor?: unknown; limit?: unknown }, reach: ReachRoom): Promise<CollectionHistoryPage> {
  if (!(await membership(db, userId, collection))) throw new CollectionError(404, 'No such collection.')
  const cursor = query.cursor === undefined ? null : readCursor(query.cursor)
  if (query.cursor !== undefined && cursor === null) throw new CollectionError(400, 'That cursor is not one this history gave: give the "next" of the page before.')
  const limit = pageSize(query.limit)
  const days = (await db.prepare(`select "historyDays" from "collection" where "id" = ?`).bind(collection).first<{ historyDays: number }>())?.historyDays ?? 0
  const since = Date.now() - days * DAY

  const online = await readOnlineRecord(db, userId, collection, {
    since,
    before: cursor ? { at: cursor.at, id: cursor.kind === 'contents' ? Number.MAX_SAFE_INTEGER : cursor.n } : null,
    limit,
  })
  const moving = online.changes.flatMap((change) => (change.op === 'move_document_to' || change.op === 'move_folder_to' ? [...change.documents, ...change.folders] : []))
  const contents = (await reach(listRoomOf(collection), {
    call: 'contents_history',
    since,
    limit,
    ...(cursor ? { before: { at: cursor.at, version: cursor.kind === 'contents' ? cursor.n : 0 }, mark: cursor.mark } : {}),
    ...(moving.length > 0 ? { titled: [...new Set(moving)] } : {}),
  })) as ContentsHistoryAnswer
  if ('changed' in contents) return { entries: [], names: {}, changed: true }

  const steps = await withMoves(db, userId, collection, contents.entries.slice(0, limit))
  const merged: CollectionHistoryEntry[] = [
    ...steps,
    ...online.changes.map((change): CollectionHistoryEntry => {
      if (change.op !== 'move_document_to' && change.op !== 'move_folder_to') return { kind: 'online', ...change }
      const titles = Object.fromEntries([...change.documents, ...change.folders].flatMap((id) => (contents.titles[id] === undefined ? [] : [[id, contents.titles[id]!]])))
      return { kind: 'online', ...change, titles }
    }),
  ].sort(newer)
  const entries = merged.slice(0, limit)
  const more = merged.length > limit || online.more || contents.entries.length > limit
  const accounts = [...online.accounts, ...steps.flatMap((step) => [...step.writers, ...step.differences.flatMap((each) => ('candidates' in each ? each.candidates.map((candidate) => candidate.by) : []))])]
  const names = await namesOf(db, accounts.map((writer) => accountOf(writer)).filter((account): account is string => account !== null))
  return { entries, names, ...(more && entries.length > 0 ? { next: cursorOf(entries[entries.length - 1]!, contents.mark) } : {}) }
}

/**
 * The steps of a page with what a move to or from another collection took
 * out of the list, or put in it, said as that move: a document or folder the
 * record moved, taken out or put in by the step that carried the move out,
 * or a folder put in beside a document that arrived.
 */
async function withMoves(db: D1Database, userId: string, collection: string, steps: CollectionHistoryContents[]): Promise<CollectionHistoryContents[]> {
  const ins = steps.filter((step) => step.differences.some((each) => each.change === 'added' || each.change === 'deleted'))
  if (ins.length === 0) return steps
  const moves = await movesBetween(db, collection, Math.min(...ins.map((step) => step.at)) - MOVE_REACH_MS, Math.max(...ins.map((step) => step.at)))
  if (moves.length === 0) return steps
  const named = await collectionsNamed(db, userId, [...new Set(moves.flatMap((move) => [move.to, move.from].filter((id): id is string => id !== undefined)))])
  const carried = (step: CollectionHistoryContents, id: string): RecordedMove | undefined =>
    [...moves].reverse().find((move) => move.at <= step.at && step.at - move.at <= MOVE_REACH_MS && step.writers.includes(move.writer) && (move.documents.includes(id) || move.folders.includes(id)))
  return steps.map((step) => {
    if (!ins.includes(step)) return step
    const arrivedFrom = step.differences.flatMap((each) => (each.change === 'added' && each.thing === 'document' ? (carried(step, each.id)?.from ?? []) : []))[0]
    const differences = step.differences.map((each): CollectionHistoryDifference => {
      const move = carried(step, each.id)
      if (each.change === 'deleted' && move?.to !== undefined) return { thing: each.thing, id: each.id, name: each.name, change: 'left', before: each.before, to: named(move.to) as OnlineChangeRecordCollection }
      const from = move?.from ?? (each.thing === 'folder' ? arrivedFrom : undefined)
      if (each.change === 'added' && from !== undefined) return { thing: each.thing, id: each.id, name: each.name, change: 'arrived', after: each.after as CollectionHistoryThing, from: named(from) }
      return each
    })
    return { ...step, differences }
  })
}
