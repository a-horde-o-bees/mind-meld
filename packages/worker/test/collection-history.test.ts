import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { makeContents } from '@mind-meld/core/collab/contents'
import { CONTENTS_PLACES } from '@mind-meld/core/collab/contents-conflicts'
import { addPlaceConflict } from '@mind-meld/core/collab/place-conflicts'
import type { CollectionHistoryContents, CollectionHistoryEntry, CollectionHistoryPage } from '@mind-meld/core/collab/collection-history'
import type { OnlineChange } from '@mind-meld/core/collab/online'
import { answerRoomCall, OperationError, type RoomCall } from '../src/agent'
import { deleteAccount } from '../src/account'
import { ContentsHistory } from '../src/collection-history'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { History, thinningFor } from '../src/history'
import { online, type Runtime } from '../src/online'
import { listRoomOf } from '../src/routing'
import { addMember, addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'

const DAY = 24 * 60 * 60 * 1000
const START = Date.UTC(2026, 11, 1, 12)

let db: D1Database
let household: string

/** Rooms as plain documents with their histories, each change recorded as `said.writer`'s, as a room records who sent it. */
function rooms() {
  const docs = new Map<string, Y.Doc>()
  const histories = new Map<string, History>()
  const contents = new Map<string, ContentsHistory>()
  const said = { writer: 'ana' }
  /** Every room a call reached, in order. */
  const asked: string[] = []
  const open = async (room: string) => {
    if (!docs.has(room)) {
      docs.set(room, new Y.Doc())
      histories.set(room, new History(memoryStorage()))
      await histories.get(room)!.open(null, Date.now())
      histories.get(room)!.watch(docs.get(room)!, () => said.writer)
    }
    return { doc: docs.get(room)!, history: histories.get(room)! }
  }
  const ask = async (room: string, call: RoomCall) => {
    asked.push(room)
    const { doc, history } = await open(room)
    if (call.call === 'contents_history' && !contents.has(room)) contents.set(room, new ContentsHistory(room, history))
    // What only the room may write, it writes as the system.
    const writing = <T>(write: () => T, writer?: string): T => {
      const was = said.writer
      said.writer = writer ?? was
      try {
        return write()
      } finally {
        said.writer = was
      }
    }
    return answerRoomCall(doc, call as Exclude<RoomCall, { call: 'writers' }>, history, writing, undefined, undefined, contents.get(room))
  }
  return { said, open, ask, histories, asked }
}

let world: ReturnType<typeof rooms>

const quiet = async () => {}
const runtimeOf = (writer: string): Runtime => ({
  writer,
  rooms: world.ask,
  discard: async () => ({ storedBefore: 0, storedAfter: 0, reopened: false }),
  sizes: async () => ({ stored: 0, contents: 0, days: [], complete: true }),
  wipe: quiet,
  recheck: quiet,
  tell: quiet,
  announce: quiet,
  later: () => {},
})

const as = (userId: string, writer = userId) => online(db, userId, runtimeOf(writer))
const change = (who: string, changes: OnlineChange[], collection = household) => as(who).change(collection, changes, { confirm: true })
const history = (who: string, query: { cursor?: string; limit?: number } = {}, collection = household) => as(who).read(collection, { of: 'history', ...query }) as Promise<CollectionHistoryPage>

/** Make changes to a collection's contents as `who`, the way the room records them. */
async function contents(who: string, changes: unknown[], collection = household) {
  world.said.writer = who
  const { doc } = await world.open(listRoomOf(collection))
  const made = makeContents(doc, changes, {}, { confirm: true })
  for (const each of made) await resolveRoomAccess(db, who.replace(/^agent:/, ''), `document_${each.id}`, collection).catch(() => {})
  return made
}

const pass = (ms: number) => vi.setSystemTime(Date.now() + ms)

/** Each entry in brief: what it is and who made it. */
const brief = (entries: CollectionHistoryEntry[]) =>
  entries.map((entry) => (entry.kind === 'online' ? `${entry.writer} ${entry.op}` : `${entry.writers.join('+')} ${entry.differences.map((each) => `${each.change} ${each.name}`).join(', ')}`))

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  db = migratedDatabase()
  world = rooms()
  for (const id of ['ana', 'ben', 'cal', 'dee']) await addUser(db, id)
  household = (await createCollection(db, 'ana', 'Household')).id
  await addMember(db, household, 'ben', 'editor')
  await addMember(db, household, 'cal', 'reader')
})

afterEach(() => {
  vi.useRealTimers()
})

describe('a collection’s history', () => {
  it('lists every change of either kind in one order, newest first, by when it was made, each with who made it', async () => {
    pass(1000)
    await change('ana', [{ op: 'rename_collection', name: 'Home', was: 'Household' }])
    pass(1000)
    const [{ id: plan }] = (await contents('ana', [{ op: 'add_document', title: 'Plan' }])) as [{ id: string }, ...unknown[]]
    pass(1000)
    await contents('ben', [{ op: 'change_document', document: plan, title: 'Packing' }])
    pass(1000)
    await change('ana', [{ op: 'change_role', member: 'cal', role: 'editor', was: 'reader' }])
    const page = await history('cal')
    expect(brief(page.entries)).toEqual(['ana change_role', 'ben renamed Packing', 'ana added Plan', 'ana rename_collection', 'ana make_collection'])
    expect(page.entries.map((entry) => entry.at)).toEqual([START + 4000, START + 3000, START + 2000, START + 1000, START])
    expect(page.entries[1]).toMatchObject({ kind: 'contents', writers: ['ben'], differences: [{ thing: 'document', id: plan, change: 'renamed', before: 'Plan', after: 'Packing' }] })
    expect(page.names).toEqual({ ana: 'ana', ben: 'ben', cal: 'cal' })
    expect(page).not.toHaveProperty('next')
  })

  it('wakes the collection’s list for its part and no document’s room', async () => {
    await contents('ana', [{ op: 'add_document', title: 'Plan' }])
    world.asked.length = 0
    await history('ben')
    expect(world.asked).toEqual([listRoomOf(household)])
  })

  it('is read by every member, a reader included, the same, and refused to anyone else as any read is', async () => {
    await contents('ana', [{ op: 'add_folder', title: 'Trips' }])
    const [ana, cal] = [await history('ana'), await history('cal')]
    expect(cal).toEqual(ana)
    expect(await history('dee').catch((err: unknown) => err)).toMatchObject({ reason: 'No such collection.', status: 404 })
  })

  it('names no address but that of an invite the reader sent, while it waits, and the member who joined by it once they have', async () => {
    await change('ana', [{ op: 'invite', email: 'eve@example.com', role: 'reader' }])
    expect(JSON.stringify(await history('ana'))).toContain('eve@example.com')
    for (const who of ['ben', 'cal']) expect(JSON.stringify(await history(who))).not.toMatch(/@example\.com/)
    await addUser(db, 'eve')
    await db.prepare(`update "user" set "email" = 'eve@example.com' where "id" = 'eve'`).run()
    await change('eve', [{ op: 'join' }])
    const page = await history('ana')
    expect(page.entries.slice(0, 2)).toMatchObject([{ op: 'join', invited: { member: 'eve' } }, { op: 'invite', invited: { member: 'eve' } }])
    expect(JSON.stringify(page)).not.toContain('eve@example.com')
  })

  it('pages newest first without repeating or skipping an entry when changes are made between pages, many of them at one instant', async () => {
    pass(1000)
    await change('ana', [
      { op: 'rename_collection', name: 'A', was: 'Household' },
      { op: 'rename_collection', name: 'B', was: 'A' },
      { op: 'rename_collection', name: 'C', was: 'B' },
    ])
    // A step stored at the very instant of the list above.
    await contents('ben', [{ op: 'add_folder', title: 'Same instant' }])
    pass(1000)
    await contents('ben', [{ op: 'add_folder', title: 'Later' }])
    const every = brief((await history('cal', { limit: 200 })).entries)
    expect(every).toEqual(['ben added Later', 'ben added Same instant', 'ana rename_collection', 'ana rename_collection', 'ana rename_collection', 'ana make_collection'])

    const read: string[] = []
    let page = await history('cal', { limit: 2 })
    read.push(...brief(page.entries))
    pass(1000)
    await change('ana', [{ op: 'rename_collection', name: 'D', was: 'C' }])
    await contents('ben', [{ op: 'add_folder', title: 'Between pages' }])
    while (page.next) {
      page = await history('cal', { limit: 2, cursor: page.next })
      read.push(...brief(page.entries))
    }
    expect(read).toEqual(every)
    expect((await history('cal', { limit: 2 })).entries.map((entry) => (entry.kind === 'online' ? entry.op : entry.differences[0]!.name))).toEqual(['Between pages', 'rename_collection'])
  })

  it('says the history changed when it was thinned between two pages, and reads again from the newest', async () => {
    await contents('ana', [{ op: 'add_folder', title: 'One' }])
    pass(1000)
    await contents('ana', [{ op: 'add_folder', title: 'Two' }])
    const first = await history('ben', { limit: 1 })
    pass(DAY)
    await world.histories.get(listRoomOf(household))!.compact(Date.now(), thinningFor(365), Number.MAX_SAFE_INTEGER)
    expect(await history('ben', { limit: 1, cursor: first.next })).toEqual({ entries: [], names: {}, changed: true })
    expect(brief((await history('ben')).entries)).toEqual(['ana added Two', 'ana added One', 'ana make_collection'])
    expect(await history('ben', { cursor: 'not one' }).catch((err: unknown) => err)).toMatchObject({ status: 400 })
  })

  it('shows nothing older than the collection keeps history for, from either part, even before it is thinned', async () => {
    await contents('ana', [{ op: 'add_folder', title: 'Old' }])
    await change('ana', [{ op: 'rename_collection', name: 'Old name', was: 'Household' }])
    pass(11 * DAY)
    await contents('ana', [{ op: 'add_folder', title: 'New' }])
    await db.prepare(`update "collection" set "historyDays" = 10 where "id" = ?`).bind(household).run()
    expect(brief((await history('ben')).entries)).toEqual(['ana added New'])
  })

  it('reads a collection with only online changes, and one whose online changes are no longer recorded', async () => {
    expect(brief((await history('ben')).entries)).toEqual(['ana make_collection'])
    await contents('ben', [{ op: 'add_folder', title: 'Trips' }])
    await db.prepare(`delete from "online_change"`).run()
    expect(brief((await history('ben')).entries)).toEqual(['ben added Trips'])
  })

  it('keeps the entries of an account deleted since, with nobody named for it', async () => {
    await addMember(db, household, 'dee', 'editor')
    await contents('dee', [{ op: 'add_folder', title: 'Trips' }])
    await deleteAccount(db, { id: 'dee', email: 'dee@example.com' }, 'dee@example.com')
    const page = await history('ben')
    expect(brief(page.entries)[0]).toBe('dee added Trips')
    expect(page.names).not.toHaveProperty('dee')
  })

  it('reads a day folded into one step as what it changed overall, made by everyone who changed it that day', async () => {
    await contents('ana', [{ op: 'add_folder', title: 'Draft' }])
    pass(60_000)
    await contents('ben', [{ op: 'add_folder', title: 'Kept' }])
    const draft = [...(await world.open(listRoomOf(household))).doc.getMap<Y.Map<unknown>>('folders')].find(([, entry]) => entry.get('title') === 'Draft')![0]
    pass(60_000)
    await contents('ana', [{ op: 'delete_folder', folder: draft }])
    pass(40 * DAY)
    await world.histories.get(listRoomOf(household))!.compact(Date.now(), thinningFor(365), Number.MAX_SAFE_INTEGER)
    const [folded] = (await history('ben')).entries.filter((entry): entry is CollectionHistoryContents => entry.kind === 'contents')
    expect(folded).toMatchObject({ writers: ['ana', 'ben'], from: START, differences: [{ change: 'added', name: 'Kept' }] })
    expect(folded!.differences).toHaveLength(1)
  })

  it('says a document moved to another collection as the move, in both, with what it was called', async () => {
    const garden = (await createCollection(db, 'ana', 'Garden')).id
    const [{ id: plan }] = (await contents('ana', [{ op: 'add_document', title: 'Plan' }])) as [{ id: string }, ...unknown[]]
    pass(1000)
    world.said.writer = 'ana'
    await change('ana', [{ op: 'move_document_to', document: plan, collection: garden }])
    const left = (await history('ana')).entries.slice(0, 2)
    expect(left).toMatchObject([
      { kind: 'contents', writers: ['ana'], differences: [{ thing: 'document', id: plan, name: 'Plan', change: 'left', to: { id: garden, name: 'Garden' } }] },
      { kind: 'online', op: 'move_document_to', documents: [plan], to: { id: garden, name: 'Garden' }, titles: { [plan]: 'Plan' } },
    ])
    const arrived = (await history('ana', {}, garden)).entries.slice(0, 2)
    expect(arrived).toMatchObject([
      { kind: 'contents', differences: [{ thing: 'document', id: plan, change: 'arrived', from: { id: household, name: 'Household' } }] },
      { kind: 'online', op: 'move_document_to', from: { id: household }, titles: { [plan]: 'Plan' } },
    ])
    // Ben is not a member of the garden, so it is not named for him.
    expect(JSON.stringify((await history('ben')).entries.slice(0, 2))).not.toContain('Garden')
  })

  it('says a document whose title is in conflict moved as "Unsettled", in both, with the conflict it brought kept where it went', async () => {
    const garden = (await createCollection(db, 'ana', 'Garden')).id
    const [{ id: plan }] = (await contents('ana', [{ op: 'add_document', title: 'Plan' }])) as [{ id: string }, ...unknown[]]
    world.said.writer = 'system'
    addPlaceConflict((await world.open(listRoomOf(household))).doc, { map: 'documents', id: plan, key: 'title' }, [{ value: 'Plan B', by: 'ben' }], CONTENTS_PLACES)
    pass(1000)
    world.said.writer = 'ana'
    await change('ana', [{ op: 'move_document_to', document: plan, collection: garden }])
    expect((await history('ana')).entries[0]).toMatchObject({ kind: 'contents', differences: [{ id: plan, name: 'Unsettled', change: 'left', before: { name: 'Unsettled' } }] })
    const [arrived] = (await history('ana', {}, garden)).entries
    expect(arrived).toMatchObject({ kind: 'contents', writers: ['ana'] })
    expect((arrived as CollectionHistoryContents).differences).toEqual([
      { thing: 'document', id: plan, name: 'Unsettled', change: 'arrived', after: expect.objectContaining({ name: 'Unsettled' }), from: { id: household, name: 'Household' } },
      { thing: 'document', id: plan, name: 'Unsettled', change: 'conflict_kept', part: 'name', candidates: [{ value: 'Plan B', by: 'ben' }, { value: 'Plan', by: 'unknown' }] },
    ])
  })

  it('reads the Private collection’s contents as its person’s and their agent’s, with no rename to read', async () => {
    const own = (await as('ana').collections()).collections.find((collection) => collection.personal)!.id
    await contents('ana', [{ op: 'add_folder', title: 'Mine' }], own)
    pass(1000)
    await contents('agent:ana', [{ op: 'add_folder', title: 'Agent’s' }], own)
    expect(await change('ana', [{ op: 'rename_collection', name: 'Other', was: 'Private' }], own).catch((err: unknown) => err)).toBeInstanceOf(OperationError)
    const page = await history('ana', {}, own)
    expect(brief(page.entries).slice(0, 2)).toEqual(['agent:ana added Agent’s', 'ana added Mine'])
    expect(page.entries.some((entry) => entry.kind === 'online' && entry.op === 'rename_collection')).toBe(false)
  })
})

describe('what holds a collection’s history of its contents', () => {
  it('is a collection’s list alone: a document’s room never holds a second copy of its document for it', async () => {
    const history = new History(memoryStorage())
    await history.open(null, Date.now())
    expect(() => new ContentsHistory('document_abc', history)).toThrow(/not a collection’s list/)
    expect(() => new ContentsHistory(listRoomOf('abc'), history)).not.toThrow()
    await expect(answerRoomCall(new Y.Doc(), { call: 'contents_history', since: 0, limit: 1 }, history)).rejects.toThrow('Only a collection’s list keeps a history of its contents.')
  })
})
