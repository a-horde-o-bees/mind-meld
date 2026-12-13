import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { makeContents, readFolders } from '@mind-meld/core/collab/contents'
import { OperationError } from '@mind-meld/core/collab/operations'
import type { OnlineChange, OnlineChangeRecord } from '@mind-meld/core/collab/online'
import type { CollectionHistoryEntry } from '@mind-meld/core/collab/collection-history'
import { answerRoomCall, type RoomCall } from '../src/agent'
import { deleteAccount } from '../src/account'
import type { History } from '../src/history'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { addPerson, listMembers } from '../src/members'
import { online, type Runtime } from '../src/online'
import { PAGE_MOST } from '../src/collection-history'
import { listRoomOf } from '../src/routing'
import { addMember, addUser, migratedDatabase } from './d1'

const DAY = 24 * 60 * 60 * 1000
const START = Date.UTC(2026, 11, 1, 12)

let db: D1Database
let household: string
let garden: string
let rooms: Map<string, Y.Doc>

const roomOf = (name: string) => {
  if (!rooms.has(name)) rooms.set(name, new Y.Doc())
  return rooms.get(name)!
}

const quiet = async () => {}
const runtime: Runtime = {
  writer: 'agent',
  // A list with no history of its contents: only the record speaks here.
  rooms: async (room, call) => (call.call === 'contents_history' ? { entries: [], mark: '0.0.0', titles: {} } : answerRoomCall(roomOf(room), call as Exclude<RoomCall, { call: 'writers' }>, undefined as unknown as History)),
  discard: async () => ({ storedBefore: 0, storedAfter: 0, reopened: false }),
  sizes: async () => ({ stored: 0, contents: 0, days: [], complete: true }),
  wipe: quiet,
  recheck: quiet,
  tell: quiet,
  announce: quiet,
  later: () => {},
}

const as = (userId: string, writer = userId) => online(db, userId, { ...runtime, writer })
const change = (who: string, changes: OnlineChange[], collection = household, confirm = true) => as(who).change(collection, changes, { confirm })
/** An entry of the history as the record holds it, without what the list adds to a move. */
const recordOf = ({ kind: _kind, titles: _titles, ...each }: Extract<CollectionHistoryEntry, { kind: 'online' }>) => each as OnlineChangeRecord
/** The collection's history as `who` reads it, its record's entries alone. */
const record = async (who: string, query: { cursor?: string; limit?: number } = {}, collection = household) => {
  const { entries: found, ...page } = await as(who).read(collection, { of: 'history', ...query })
  return { ...page, changes: found.flatMap((each) => (each.kind === 'online' ? [recordOf(each)] : [])) }
}
/** The record's entries as `who` reads them, newest first, without their ids and instants. */
const entries = async (who: string, collection = household) => (await record(who, { limit: PAGE_MOST }, collection)).changes.map(({ id: _id, at: _at, ...rest }) => rest)
const rows = () => db.prepare(`select * from "online_change" order by "id"`).all<Record<string, unknown>>().then((found) => found.results)
const inviteOf = async (email: string) => (await listMembers(db, 'ana', household)).invites.find((each) => each.email === email)!.id

async function listed(collection: string, title: string, folder?: string): Promise<string> {
  const [made] = makeContents(roomOf(listRoomOf(collection)), [{ op: 'add_document', title, ...(folder ? { in: folder } : {}) }])
  await resolveRoomAccess(db, 'ana', `document_${made!.id}`, collection)
  return made!.id
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  db = migratedDatabase()
  for (const id of ['ana', 'ben', 'cy', 'dee']) await addUser(db, id)
  household = (await createCollection(db, 'ana', 'Household')).id
  garden = (await createCollection(db, 'ana', 'Garden')).id
  await addMember(db, household, 'ben', 'editor')
  await addMember(db, household, 'cy', 'reader')
  rooms = new Map()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the record of a collection’s online changes', () => {
  it('records the collection being made, by its maker, or its maker’s agent', async () => {
    const work = (await as('ana', 'agent:ana').make('Work')).id
    expect(await entries('ana', work)).toEqual([{ writer: 'agent:ana', op: 'make_collection' }])
    expect(await entries('ana')).toEqual([{ writer: 'ana', op: 'make_collection' }])
  })

  it('records a rename and a number of days with the value before and after, and the instant and writer of each', async () => {
    vi.setSystemTime(START + 1000)
    await change('ben', [{ op: 'rename_collection', name: ' Home ', was: 'Household' }, { op: 'keep_history', days: 400, was: 365 }])
    const { changes } = await record('cy')
    expect(changes.slice(0, 2)).toMatchObject([
      { at: START + 1000, writer: 'ben', op: 'keep_history', was: 365, days: 400 },
      { at: START + 1000, writer: 'ben', op: 'rename_collection', was: 'Household', name: 'Home' },
    ])
  })

  it('records every change of a list, one entry each in the list’s order, at one instant, read newest first by the order they were made in', async () => {
    await change('ana', [
      { op: 'rename_collection', name: 'A', was: 'Household' },
      { op: 'rename_collection', name: 'B', was: 'A' },
      { op: 'rename_collection', name: 'C', was: 'B' },
    ])
    const { changes } = await record('ana')
    expect(changes.slice(0, 3).map((each) => [each.op === 'rename_collection' && each.name, each.at])).toEqual([
      ['C', START],
      ['B', START],
      ['A', START],
    ])
    expect(changes[0]!.id).toBeGreaterThan(changes[1]!.id)
  })

  it('records an invite, a second sender inviting it too, a change of the role it offers and its withdrawal, by the invite’s id', async () => {
    await change('ana', [{ op: 'invite', email: 'eve@example.com', role: 'reader' }])
    const invite = await inviteOf('eve@example.com')
    await change('ben', [{ op: 'invite', email: 'eve@example.com', role: 'editor' }])
    await change('ben', [{ op: 'change_invite_role', invite, role: 'editor', was: 'reader' }])
    await change('ben', [{ op: 'cancel_invite', invite }])
    expect((await entries('cy')).slice(0, 4)).toEqual([
      { writer: 'ben', op: 'cancel_invite', invited: { invite }, role: 'editor' },
      { writer: 'ben', op: 'change_invite_role', invited: { invite }, was: 'reader', role: 'editor' },
      { writer: 'ben', op: 'invite', invited: { invite }, role: 'reader', again: true },
      { writer: 'ana', op: 'invite', invited: { invite }, role: 'reader' },
    ])
  })

  it('records nothing where a sender invites an address again, or an address of a member is invited', async () => {
    await change('ana', [{ op: 'invite', email: 'eve@example.com', role: 'reader' }])
    const before = await rows()
    await change('ana', [{ op: 'invite', email: 'eve@example.com', role: 'reader' }])
    await change('ana', [{ op: 'invite', email: 'cy@example.com', role: 'editor' }])
    expect(await rows()).toEqual(before)
  })

  it('records joining with the member who joined and their role, and declining by the invite’s id', async () => {
    await addPerson(db, 'ana', household, 'dee@example.com', 'editor')
    const invite = await inviteOf('dee@example.com')
    await change('dee', [{ op: 'join' }])
    await addPerson(db, 'ana', garden, 'cy@example.com', 'reader')
    const declined = (await listMembers(db, 'ana', garden)).invites[0]!.id
    await change('cy', [{ op: 'decline' }], garden)
    expect((await entries('ana'))[0]).toEqual({ writer: 'dee', op: 'join', invited: { member: 'dee' }, role: 'editor' })
    expect((await entries('ana', garden))[0]).toEqual({ writer: 'cy', op: 'decline', invited: { invite: declined } })
    expect((await rows()).find((row) => row.op === 'join')).toMatchObject({ invite, member: 'dee' })
  })

  it('records a change of role with the role before and after, and a removal and a leaving with the role the member had', async () => {
    await addMember(db, household, 'dee', 'reader')
    await change('ana', [{ op: 'change_role', member: 'cy', role: 'editor', was: 'reader' }])
    await change('ana', [{ op: 'remove_member', member: 'dee' }])
    await change('ben', [{ op: 'remove_member', member: 'ben' }])
    expect((await entries('ana')).slice(0, 3)).toEqual([
      { writer: 'ben', op: 'remove_member', member: 'ben', role: 'editor' },
      { writer: 'ana', op: 'remove_member', member: 'dee', role: 'reader' },
      { writer: 'ana', op: 'change_role', member: 'cy', was: 'reader', role: 'editor' },
    ])
  })

  it('records a move in both collections, naming each the other by id, and the other’s name only for a member of it', async () => {
    const bills = await listed(household, 'Bills')
    const [made] = makeContents(roomOf(listRoomOf(household)), [{ op: 'add_folder', title: 'Home', as: 'home' }, { op: 'add_folder', title: 'Rent', in: '@home' }])
    const home = made!.id
    const rent = readFolders(roomOf(listRoomOf(household))).find((each) => each.parent === home)!.id
    const water = await listed(household, 'Water', rent)
    await change('ana', [{ op: 'move_document_to', document: bills, collection: garden }])
    await change('ana', [{ op: 'move_folder_to', folder: home, collection: garden }])
    expect((await entries('ana')).slice(0, 2)).toEqual([
      { writer: 'ana', op: 'move_folder_to', documents: [water], folders: [home, rent], to: { id: garden, name: 'Garden' } },
      { writer: 'ana', op: 'move_document_to', documents: [bills], folders: [], to: { id: garden, name: 'Garden' } },
    ])
    expect((await entries('ana', garden)).slice(0, 2)).toEqual([
      { writer: 'ana', op: 'move_folder_to', documents: [water], folders: [home, rent], from: { id: household, name: 'Household' } },
      { writer: 'ana', op: 'move_document_to', documents: [bills], folders: [], from: { id: household, name: 'Household' } },
    ])
    expect((await entries('ben'))[0]).toMatchObject({ to: { id: garden } })
    expect((await entries('ben'))[0]).not.toHaveProperty('to.name')
  })

  it('records leaving when a member’s account is deleted, and nothing for the collection that goes with them', async () => {
    const own = (await createCollection(db, 'ben', 'Ben’s')).id
    await addMember(db, own, 'ana', 'reader')
    await deleteAccount(db, { id: 'ben', email: 'ben@example.com' }, 'ben@example.com')
    expect((await entries('ana'))[0]).toEqual({ writer: 'ben', op: 'remove_member', member: 'ben', role: 'editor' })
    expect((await rows()).filter((row) => row.collectionId === own)).toEqual([])
    expect(await db.prepare(`select count(*) as "n" from "online_change" where "collectionId" not in (select "id" from "collection")`).first()).toEqual({ n: 0 })
  })

  it('leaves no entry of a collection deleted by its last editor leaving, or by an editor deleting it', async () => {
    const solo = (await createCollection(db, 'ben', 'Solo')).id
    await addMember(db, solo, 'cy', 'reader')
    await change('ben', [{ op: 'rename_collection', name: 'Solo 2', was: 'Solo' }], solo)
    await change('ben', [{ op: 'remove_member', member: 'ben' }], solo)
    await change('ana', [{ op: 'delete_collection' }], garden)
    expect((await rows()).filter((row) => row.collectionId === solo || row.collectionId === garden)).toEqual([])
  })
})

describe('what the record leaves out', () => {
  it('records nothing for a change that changes nothing', async () => {
    await addPerson(db, 'ana', household, 'eve@example.com', 'reader')
    const invite = await inviteOf('eve@example.com')
    const before = await rows()
    await change('ana', [
      { op: 'rename_collection', name: 'Household', was: 'Household' },
      { op: 'keep_history', days: 365, was: 365 },
      { op: 'change_role', member: 'cy', role: 'reader', was: 'reader' },
      { op: 'change_invite_role', invite, role: 'reader', was: 'reader' },
    ])
    expect(await rows()).toEqual(before)
  })

  it('records nothing of a list refused whole, nor of a what-if, nor of a list held until accepted', async () => {
    const before = await rows()
    const refused = await change('ana', [{ op: 'rename_collection', name: 'Home', was: 'Household' }, { op: 'change_role', member: 'ben', role: 'reader', was: 'reader' }]).catch((err: unknown) => err)
    expect(refused).toBeInstanceOf(OperationError)
    expect(await as('ana').whatIf(household, [{ op: 'rename_collection', name: 'Home', was: 'Household' }])).toEqual({ would: 'go_through', created: [] })
    await change('ana', [{ op: 'keep_history', days: 30, was: 365 }], household, false).catch(() => {})
    await change('cy', [{ op: 'rename_collection', name: 'Home', was: 'Household' }]).catch(() => {})
    expect(await rows()).toEqual(before)
  })

  it('records exactly one of two changes sent together against the same value', async () => {
    const pairs: [string, OnlineChange, string, OnlineChange][] = [
      ['ana', { op: 'rename_collection', name: 'Travel', was: 'Household' }, 'ben', { op: 'rename_collection', name: 'Trips', was: 'Household' }],
      ['ana', { op: 'keep_history', days: 90, was: 365 }, 'ben', { op: 'keep_history', days: 30, was: 365 }],
      ['ana', { op: 'change_role', member: 'cy', role: 'editor', was: 'reader' }, 'ben', { op: 'change_role', member: 'cy', role: 'editor', was: 'reader' }],
      ['ana', { op: 'remove_member', member: 'cy' }, 'ben', { op: 'remove_member', member: 'cy' }],
    ]
    for (const [first, one, second, other] of pairs) {
      const before = (await rows()).length
      const outcomes = await Promise.allSettled([change(first, [one]), change(second, [other])])
      expect(outcomes.filter((outcome) => outcome.status === 'fulfilled').length).toBeGreaterThanOrEqual(1)
      expect((await rows()).length - before).toBe(1)
    }
  })

  it('holds no address, and no name but the collection’s own', async () => {
    await change('ana', [{ op: 'invite', email: 'eve@example.com', role: 'reader' }])
    const invite = await inviteOf('eve@example.com')
    await change('ben', [{ op: 'change_invite_role', invite, role: 'editor', was: 'reader' }])
    await change('ben', [{ op: 'cancel_invite', invite }])
    await db.prepare(`update "user" set "name" = 'Benedict Example' where "id" = 'ben'`).run()
    await change('ben', [{ op: 'change_role', member: 'cy', role: 'editor', was: 'reader' }])
    const stored = JSON.stringify(await rows())
    expect(stored).not.toContain('eve@example.com')
    expect(stored).not.toContain('@')
    expect(stored).not.toContain('Benedict')
  })
})

describe('how long the record is kept', () => {
  const ops = async (who = 'ana') => (await entries(who)).map((each) => each.op)

  it('never answers an entry older than the collection keeps history, though nothing has deleted it yet', async () => {
    vi.setSystemTime(START + DAY)
    await change('ana', [{ op: 'keep_history', days: 10, was: 365 }])
    vi.setSystemTime(START + 11 * DAY)
    expect(await ops()).toEqual(['keep_history'])
    vi.setSystemTime(START + 11 * DAY + 1)
    expect(await ops()).toEqual([])
    expect((await rows()).length).toBe(3)
  })

  it('deletes what is older as the next change to that collection is recorded, and no other collection’s', async () => {
    await change('ana', [{ op: 'keep_history', days: 10, was: 365 }])
    await change('ana', [{ op: 'keep_history', days: 10, was: 365 }], garden)
    vi.setSystemTime(START + 11 * DAY)
    await change('ana', [{ op: 'rename_collection', name: 'Home', was: 'Household' }])
    expect((await rows()).map((row) => [row.collectionId === household ? 'household' : 'garden', row.op])).toEqual([
      ['garden', 'make_collection'],
      ['garden', 'keep_history'],
      ['household', 'rename_collection'],
    ])
  })

  it('discards what is older with the very change that shortens it', async () => {
    vi.setSystemTime(START + 5 * DAY)
    await change('ana', [{ op: 'keep_history', days: 2, was: 365 }])
    expect(await ops()).toEqual(['keep_history'])
    expect((await rows()).filter((row) => row.collectionId === household).map((row) => row.op)).toEqual(['keep_history'])
  })

  it('brings nothing back when lengthened after entries were deleted', async () => {
    vi.setSystemTime(START + 5 * DAY)
    await change('ana', [{ op: 'keep_history', days: 2, was: 365 }])
    await change('ana', [{ op: 'keep_history', days: 365, was: 2 }])
    expect(await ops()).toEqual(['keep_history', 'keep_history'])
  })

  it('keeps nothing older than the instant it is read at where history is kept for 0 days, as a document’s history keeps nothing', async () => {
    vi.setSystemTime(START + 1)
    await change('ana', [{ op: 'keep_history', days: 0, was: 365 }])
    expect(await ops()).toEqual(['keep_history'])
    vi.setSystemTime(START + 2)
    expect(await ops()).toEqual([])
    await change('ana', [{ op: 'rename_collection', name: 'Home', was: 'Household' }])
    expect((await rows()).filter((row) => row.collectionId === household).map((row) => row.op)).toEqual(['rename_collection'])
  })
})

describe('reading the record', () => {
  it('is open to every member, a reader included, and refused to anyone else as any read is', async () => {
    expect((await record('cy')).changes).toHaveLength(1)
    const refused = await record('dee').catch((err: unknown) => err)
    expect(refused).toMatchObject({ reason: 'No such collection.', status: 404 })
  })

  it('names each account it holds as it is called today, a former member too, and an account that is gone with no name', async () => {
    await addMember(db, household, 'dee', 'reader')
    await db.prepare(`update "user" set "name" = 'Dee Day' where "id" = 'dee'`).run()
    await change('ana', [{ op: 'remove_member', member: 'dee' }])
    await as('ben', 'agent:ben').change(household, [{ op: 'rename_collection', name: 'Home', was: 'Household' }], {})
    let page = await record('cy')
    expect(page.changes[0]).toMatchObject({ writer: 'agent:ben', op: 'rename_collection' })
    expect(page.names).toEqual({ ana: 'ana', ben: 'ben', dee: 'Dee Day' })
    await deleteAccount(db, { id: 'dee', email: 'dee@example.com' }, 'dee@example.com')
    page = await record('cy')
    expect(page.changes[1]).toMatchObject({ op: 'remove_member', member: 'dee' })
    expect(page.names).toEqual({ ana: 'ana', ben: 'ben' })
  })

  it('reads every entry of an invite as the member who joined by it, to every member, once they have', async () => {
    await change('ana', [{ op: 'invite', email: 'dee@example.com', role: 'reader' }])
    const invite = await inviteOf('dee@example.com')
    await change('ben', [{ op: 'change_invite_role', invite, role: 'editor', was: 'reader' }])
    const waiting = (who: string) => entries(who).then((found) => found.slice(0, 2).map((each) => (each as { invited: unknown }).invited))
    expect(await waiting('ana')).toEqual([{ invite, email: 'dee@example.com' }, { invite, email: 'dee@example.com' }])
    expect(await waiting('ben')).toEqual([{ invite }, { invite }])
    expect(await waiting('cy')).toEqual([{ invite }, { invite }])
    await change('dee', [{ op: 'join' }])
    for (const who of ['ana', 'ben', 'cy', 'dee']) {
      const found = (await entries(who)).slice(0, 3) as OnlineChangeRecord[]
      expect(found.map((each) => [each.op, 'invited' in each && each.invited])).toEqual([
        ['join', { member: 'dee' }],
        ['change_invite_role', { member: 'dee' }],
        ['invite', { member: 'dee' }],
      ])
      expect((await record(who)).names.dee).toBe('dee')
    }
  })

  it('gives an invite’s address to nobody once its only sender has left', async () => {
    await addMember(db, household, 'dee', 'editor')
    await change('dee', [{ op: 'invite', email: 'eve@example.com', role: 'reader' }])
    await change('dee', [{ op: 'remove_member', member: 'dee' }])
    for (const who of ['ana', 'ben', 'cy']) expect(JSON.stringify(await record(who))).not.toContain('eve@example.com')
  })

  it('reads in pages, newest first, continuing without repeating or skipping when changes are recorded between pages', async () => {
    let name = 'Household'
    for (let at = 0; at < 5; at += 1) {
      await change('ana', [{ op: 'rename_collection', name: `Name ${at}`, was: name }])
      name = `Name ${at}`
    }
    const first = await record('ben', { limit: 2 })
    expect(first.changes.map((each) => each.op === 'rename_collection' && each.name)).toEqual(['Name 4', 'Name 3'])
    await change('ana', [{ op: 'rename_collection', name: 'Name 5', was: name }])
    const second = await record('ben', { limit: 2, cursor: first.next })
    expect(second.changes.map((each) => each.op === 'rename_collection' && each.name)).toEqual(['Name 2', 'Name 1'])
    const third = await record('ben', { limit: 2, cursor: second.next })
    expect(third.changes.map((each) => each.op)).toEqual(['rename_collection', 'make_collection'])
    expect(third).not.toHaveProperty('next')
    expect((await record('ben', { limit: 1 })).changes.map((each) => each.op === 'rename_collection' && each.name)).toEqual(['Name 5'])
  })
})
