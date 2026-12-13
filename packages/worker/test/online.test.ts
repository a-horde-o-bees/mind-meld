import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { makeContents, readDocuments, readFolders } from '@mind-meld/core/collab/contents'
import { NeedsAccepting, OperationError } from '@mind-meld/core/collab/operations'
import { LAST_EDITOR_LEAVING, MIXED, type OnlineChange } from '@mind-meld/core/collab/online'
import { answerRoomCall, type RoomCall } from '../src/agent'
import type { History } from '../src/history'
import { CAPS, RATES } from '../src/limits'
import { createCollection, EDIT_LIMIT_JOINING, listCollections, MOVE_REFUSED_DOCUMENTS, MOVE_REFUSED_STORAGE, resolveRoomAccess } from '../src/collections'
import { addPerson, LAST_EDITOR, listMembers } from '../src/members'
import { readCollectionRetention } from '../src/retention'
import { MOST_ONLINE, online, Refusal, TOO_MANY_ONLINE, type Runtime } from '../src/online'
import { listRoomOf } from '../src/routing'
import { addMember, addUser, counting, migratedDatabase } from './d1'

let db: D1Database
let household: string
let garden: string
/** Each room's document, as a list room holds it. */
let rooms: Map<string, Y.Doc>
/** What was asked of the runtime, in order. */
let asked: string[]
/** Makes a room call fail, as a room that cannot be reached would. */
let failing: (room: string, call: RoomCall) => boolean
let discarded: { storedBefore: number; storedAfter: number; underway?: true; reopened: boolean }

const roomOf = (name: string) => {
  if (!rooms.has(name)) rooms.set(name, new Y.Doc())
  return rooms.get(name)!
}

/** Work left running after an answer, which counts against the same request. */
let later: Promise<unknown>[] = []

const runtime: Runtime = {
  rooms: async (room, call) => {
    asked.push(`${room} ${call.call}`)
    if (failing(room, call)) throw new Error(`room ${room} answered 500`)
    return answerRoomCall(roomOf(room), call as Exclude<RoomCall, { call: 'writers' }>, undefined as unknown as History)
  },
  discard: async (room, before) => {
    asked.push(`${room} discard ${before}`)
    return discarded
  },
  sizes: async (room) => {
    asked.push(`${room} sizes`)
    return { stored: 300, contents: 100, days: [], complete: true }
  },
  wipe: async (room) => void asked.push(`${room} wipe`),
  recheck: async (each) => void asked.push(`recheck ${[...each].sort().join(' ')}`),
  tell: async (each) => void asked.push(`tell ${(await each).length}`),
  announce: async (collection, name, added) => void asked.push(`announce ${collection} ${name} ${added.email}`),
  later: (work) => void later.push(work),
}

const as = (userId: string) => online(db, userId, runtime)

/** A document listed in a collection's list and registered in the database. */
async function listed(collection: string, title: string, folder?: string): Promise<string> {
  const [made] = makeContents(roomOf(listRoomOf(collection)), [{ op: 'add_document', title, ...(folder ? { in: folder } : {}) }])
  await resolveRoomAccess(db, 'ana', `document_${made!.id}`, collection)
  return made!.id
}

const refusal = async (made: Promise<unknown>) => {
  const err = await made.then(
    () => null,
    (thrown: unknown) => thrown,
  )
  if (!(err instanceof OperationError)) throw new Error(`expected a refusal, got ${String(err)}`)
  return { message: err.message, reason: err.reason, ...(err instanceof Refusal ? { status: err.status } : {}) }
}

const nameOf = async (userId: string, collection: string) => (await listCollections(db, userId)).find((each) => each.id === collection)?.name
const roleOf = async (userId: string, collection: string) => (await listCollections(db, userId)).find((each) => each.id === collection)?.role

beforeEach(async () => {
  db = migratedDatabase()
  for (const id of ['ana', 'ben', 'cy']) await addUser(db, id)
  household = (await createCollection(db, 'ana', 'Household')).id
  garden = (await createCollection(db, 'ana', 'Garden')).id
  rooms = new Map()
  asked = []
  failing = () => false
  discarded = { storedBefore: 300, storedAfter: 100, reopened: false }
  later = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('a list of online changes', () => {
  it('is refused before anything is made when it mixes in a change to the contents, saying to send two lists', async () => {
    const changes = [{ op: 'rename_collection', name: 'Home' }, { op: 'add_folder', title: 'Bills' }]
    expect(await refusal(as('ana').change(household, changes, {}))).toMatchObject({ reason: MIXED })
    expect(await as('ana').whatIf(household, changes)).toMatchObject({ would: 'refuse', reason: MIXED })
    expect(await nameOf('ana', household)).toBe('Household')
  })

  it('changes nothing when one change of it is refused, and says which and why', async () => {
    const changes: OnlineChange[] = [
      { op: 'rename_collection', name: 'Home' },
      { op: 'keep_history', days: 30 },
      { op: 'invite', email: 'not an address', role: 'reader' },
    ]
    expect(await refusal(as('ana').change(household, changes, { confirm: true }))).toEqual({ message: 'change 2 (invite): That is not an email address.', reason: 'That is not an email address.', status: 400 })
    expect(await nameOf('ana', household)).toBe('Household')
    expect(await readCollectionRetention(db, 'ana', household)).toBe(365)
    expect(asked).toEqual([])
  })

  it('makes what it changes in the database together or not at all, even where a rule only the database holds refuses a later change', async () => {
    await addMember(db, household, 'ben', 'editor')
    // Each demotion alone leaves another editor; the second, made after the first, would leave none.
    const changes: OnlineChange[] = [
      { op: 'rename_collection', name: 'Home' },
      { op: 'change_role', member: 'ben', role: 'reader' },
      { op: 'change_role', member: 'ana', role: 'reader' },
    ]
    expect(await as('ana').whatIf(household, changes)).toEqual({ would: 'refuse', message: `change 2 (change_role): ${LAST_EDITOR}`, reason: LAST_EDITOR })
    expect(await refusal(as('ana').change(household, changes, {}))).toEqual({ message: `change 2 (change_role): ${LAST_EDITOR}`, reason: LAST_EDITOR, status: 400 })
    expect([await nameOf('ana', household), await roleOf('ana', household), await roleOf('ben', household)]).toEqual(['Household', 'editor', 'editor'])

    expect(await as('ana').change(household, changes.slice(0, 2), {})).toEqual([
      { change: 0, op: 'rename_collection' },
      { change: 1, op: 'change_role' },
    ])
    expect([await nameOf('ana', household), await roleOf('ben', household)]).toEqual(['Home', 'reader'])
  })

  it('refuses a list that holds anything beside a change that is sent alone, saying so', async () => {
    await addMember(db, household, 'ben', 'reader')
    const alone: [string, OnlineChange, string][] = [
      ['ana', { op: 'delete_collection' }, 'Deleting a collection is sent on its own, in a list with nothing else.'],
      ['ben', { op: 'remove_member', member: 'ben' }, 'Leaving a collection is sent on its own, in a list with nothing else.'],
      ['cy', { op: 'join' }, 'Joining a collection is sent on its own, in a list with nothing else.'],
      ['cy', { op: 'decline' }, 'Declining an invite is sent on its own, in a list with nothing else.'],
    ]
    for (const [who, change, reason] of alone) {
      expect(await refusal(as(who).change(household, [{ op: 'keep_history', days: 400 }, change], { confirm: true }))).toMatchObject({ reason, message: `change 1 (${change.op}): ${reason}` })
    }
    expect(await readCollectionRetention(db, 'ana', household)).toBe(365)
    expect(await listCollections(db, 'ana')).toHaveLength(3)
  })

  it('names an operation it does not know', async () => {
    expect(await refusal(as('ana').change(household, [{ op: 'rename' }], {}))).toMatchObject({ reason: 'There is no operation rename on a collection.' })
  })
})

describe('what a list of online changes would do', () => {
  it('is answered in the shapes the channel answers, with nothing made', async () => {
    await listed(household, 'Bills')
    expect(await as('ana').whatIf(household, [{ op: 'rename_collection', name: 'Home' }, { op: 'keep_history', days: 400 }])).toEqual({ would: 'go_through', created: [] })
    expect(await as('ana').whatIf(household, [{ op: 'rename_collection', name: 'Household' }, { op: 'keep_history', days: 365 }])).toEqual({ would: 'change_nothing' })
    const deleting = await as('ana').whatIf(household, [{ op: 'delete_collection' }])
    expect(deleting).toMatchObject({ would: 'need_accepting', consequences: [{ change: 0, op: 'delete_collection', of: { kind: 'collection', id: household, name: 'Household' }, documents: 1 }] })
    expect(await as('ben').whatIf(household, [{ op: 'rename_collection', name: 'Home' }])).toEqual({ would: 'refuse', message: 'change 0 (rename_collection): No such collection.', reason: 'No such collection.' })
    expect([await nameOf('ana', household), await readCollectionRetention(db, 'ana', household)]).toEqual(['Household', 365])
    expect(asked).toEqual([])
  })

  it('counts no invite against the day’s limit', async () => {
    for (let index = 0; index < RATES.invite.max + 1; index += 1) await as('ana').whatIf(household, [{ op: 'invite', email: `p${index}@example.com`, role: 'reader' }])
    expect(await as('ana').change(household, [{ op: 'invite', email: 'cy@example.com', role: 'reader' }], {})).toHaveLength(1)
  })
})

describe('what is hard to reverse', () => {
  it('holds deleting a collection until it is accepted, saying how many documents go', async () => {
    await listed(household, 'Bills')
    await listed(household, 'Recipes')
    const held = await as('ana').change(household, [{ op: 'delete_collection' }], {}).catch((err: unknown) => err)
    expect(held).toBeInstanceOf(NeedsAccepting)
    expect((held as NeedsAccepting).reason).toBe('deleting the collection “Household”: 2 documents deleted with it for all its members, for good')
    expect(asked).toEqual([])
    expect(await as('ana').change(household, [{ op: 'delete_collection' }], { confirm: true })).toEqual([{ change: 0, op: 'delete_collection' }])
    expect(asked.filter((each) => each.endsWith('wipe'))).toHaveLength(3)
    expect(await nameOf('ana', household)).toBeUndefined()
  })

  it('holds the last editor leaving, in the words the app always showed, and deletes the collection once accepted', async () => {
    await addMember(db, household, 'ben', 'reader')
    await listed(household, 'Bills')
    const held = (await as('ana').change(household, [{ op: 'remove_member', member: 'ana' }], {}).catch((err: unknown) => err)) as NeedsAccepting
    expect(held).toBeInstanceOf(NeedsAccepting)
    expect(held.reason).toBe(LAST_EDITOR_LEAVING)
    expect(held.consequences).toEqual([{ change: 0, op: 'remove_member', of: { kind: 'collection', id: household, name: 'Household' }, documents: 1 }])
    expect(await roleOf('ben', household)).toBe('reader')
    expect(await as('ana').change(household, [{ op: 'remove_member', member: 'ana' }], { confirm: true })).toEqual([{ change: 0, op: 'remove_member', deleted: true }])
    expect(await nameOf('ben', household)).toBeUndefined()
  })

  it('lets someone leave unasked where another editor stays', async () => {
    await addMember(db, household, 'ben', 'editor')
    expect(await as('ana').change(household, [{ op: 'remove_member', member: 'ana' }], {})).toEqual([{ change: 0, op: 'remove_member' }])
    expect(await nameOf('ben', household)).toBe('Household')
  })

  it('holds discarding a document’s history, naming it and when from', async () => {
    const bills = await listed(household, 'Bills')
    const before = Date.UTC(2026, 11, 1)
    const held = (await as('ana').change(household, [{ op: 'discard_history', document: bills, before }], {}).catch((err: unknown) => err)) as NeedsAccepting
    expect(held.reason).toBe('discarding the history of “Bills” made before 2026-12-01T00:00:00.000Z: it cannot be brought back')
    expect(asked.some((each) => each.includes('discard'))).toBe(false)
  })

  it('holds keeping history for fewer days, and not for more', async () => {
    const held = (await as('ana').change(household, [{ op: 'keep_history', days: 30 }], {}).catch((err: unknown) => err)) as NeedsAccepting
    expect(held.reason).toBe('keeping history for 30 days instead of 365 days: what is older is discarded for good, for every document in “Household”')
    expect(await readCollectionRetention(db, 'ana', household)).toBe(365)
    expect(await as('ana').change(household, [{ op: 'keep_history', days: 400 }], {})).toEqual([{ change: 0, op: 'keep_history', days: 400 }])
    expect(await as('ana').change(household, [{ op: 'keep_history', days: 30 }], { confirm: true })).toEqual([{ change: 0, op: 'keep_history', days: 30 }])
  })
})

describe('the refusals online changes give', () => {
  const one = (who: string, change: OnlineChange, collection = household) => refusal(as(who).change(collection, [change], { confirm: true }))

  it('are those the rules always gave, in the same words', async () => {
    await addMember(db, household, 'ben', 'reader')
    expect(await one('ben', { op: 'rename_collection', name: 'Home' })).toMatchObject({ reason: 'Only an editor can do that.', status: 403 })
    expect(await one('ben', { op: 'keep_history', days: 30 })).toMatchObject({ reason: 'Only an editor can change how long history is kept.', status: 403 })
    expect(await one('ben', { op: 'invite', email: 'cy@example.com', role: 'reader' })).toMatchObject({ reason: 'Only an editor can do that.', status: 403 })
    expect(await one('ana', { op: 'rename_collection', name: 'x'.repeat(81) })).toMatchObject({ reason: 'A collection name is 1 to 80 characters.', status: 400 })
    expect(await one('ana', { op: 'keep_history', days: 3651 })).toMatchObject({ reason: 'History is kept for a whole number of days, from 0 to 3650.', status: 400 })
    expect(await one('ana', { op: 'invite', email: 'nobody', role: 'reader' })).toMatchObject({ reason: 'That is not an email address.', status: 400 })
    expect(await one('ana', { op: 'change_role', member: 'ana', role: 'reader' })).toMatchObject({ reason: LAST_EDITOR, status: 400 })
    expect(await one('ben', { op: 'remove_member', member: 'ana' })).toMatchObject({ reason: 'Only an editor can remove another member.', status: 403 })
    expect(await one('cy', { op: 'join' })).toMatchObject({ reason: 'No such invite.', status: 404 })
  })

  it('refuses joining as an editor, or being made one, past what an account may edit', async () => {
    for (let index = 0; index < CAPS.editedCollectionsPerAccount; index += 1) await createCollection(db, 'ben', `b${index}`)
    await addPerson(db, 'ana', household, 'ben@example.com', 'editor')
    expect(await one('ben', { op: 'join' })).toMatchObject({ reason: EDIT_LIMIT_JOINING, status: 403 })
    expect(await as('ben').whatIf(household, [{ op: 'join' }])).toMatchObject({ would: 'refuse', reason: EDIT_LIMIT_JOINING })
    await addMember(db, garden, 'ben', 'reader')
    expect(await one('ana', { op: 'change_role', member: 'ben', role: 'editor' }, garden)).toMatchObject({
      reason: 'ben already edits 10 collections, the most an account can. They can leave one, or stay a reader here.',
      status: 403,
    })
  })

  it('refuses an invite past the day’s limit', async () => {
    for (let index = 0; index < RATES.invite.max; index += 1) await as('ana').change(household, [{ op: 'invite', email: `p${index}@example.com`, role: 'reader' }], {})
    expect(await one('ana', { op: 'invite', email: 'cy@example.com', role: 'reader' })).toMatchObject({ reason: `An account can invite ${RATES.invite.max} people a day. Try again tomorrow.`, status: 429 })
  })
})

describe('what an online change answers', () => {
  it('answers every invite the same, whether the address has an account or is a member, and announces only an invite it makes', async () => {
    await addMember(db, household, 'cy', 'reader')
    const changes: OnlineChange[] = [
      { op: 'invite', email: 'ben@example.com', role: 'reader' },
      { op: 'invite', email: 'dee@example.com', role: 'editor' },
      { op: 'invite', email: 'cy@example.com', role: 'editor' },
      { op: 'invite', email: 'ana@example.com', role: 'reader' },
    ]
    for (const change of changes) expect(await as('ana').whatIf(household, [change])).toEqual({ would: 'go_through', created: [] })
    expect(await as('ana').change(household, changes, {})).toEqual(changes.map((_, change) => ({ change, op: 'invite' })))
    await Promise.all(later)
    expect(asked.filter((each) => each.startsWith('announce'))).toEqual([`announce ${household} Household ben@example.com`, `announce ${household} Household dee@example.com`])
    expect(await roleOf('cy', household)).toBe('reader')
    expect((await listMembers(db, 'ana', household)).invites.map((invite) => invite.email).sort()).toEqual(['ben@example.com', 'dee@example.com'])
  })

  it('lets an editor who did not send an invite change its role and withdraw it by its id, and refuses a reader and an id not of this collection alike', async () => {
    await addMember(db, household, 'ben', 'editor')
    await addMember(db, household, 'cy', 'reader')
    await as('ana').change(household, [{ op: 'invite', email: 'dee@example.com', role: 'reader' }], {})
    await as('ana').change(garden, [{ op: 'invite', email: 'eve@example.com', role: 'reader' }], {})
    const [invite] = (await as('ben').read(household, { of: 'members' })).invites
    const [elsewhere] = (await as('ana').read(garden, { of: 'members' })).invites
    expect(invite).toEqual({ id: expect.any(String), role: 'reader', invitedBy: ['ana'] })

    for (const change of [{ op: 'change_invite_role', invite: invite!.id, role: 'editor' }, { op: 'cancel_invite', invite: invite!.id }] as OnlineChange[]) {
      expect(await refusal(as('cy').change(household, [change], {}))).toMatchObject({ reason: 'Only an editor can do that.', status: 403 })
    }
    for (const id of [elsewhere!.id, 'nothing']) {
      for (const change of [{ op: 'change_invite_role', invite: id, role: 'editor' }, { op: 'cancel_invite', invite: id }] as OnlineChange[]) {
        expect(await refusal(as('ben').change(household, [change], {}))).toMatchObject({ reason: 'No such invite.', status: 404 })
      }
    }

    expect(await as('ben').whatIf(household, [{ op: 'change_invite_role', invite: invite!.id, role: 'reader' }])).toEqual({ would: 'change_nothing' })
    expect(await as('ben').change(household, [{ op: 'change_invite_role', invite: invite!.id, role: 'editor' }], {})).toEqual([{ change: 0, op: 'change_invite_role' }])
    expect((await as('ben').read(household, { of: 'members' })).invites).toEqual([{ ...invite, role: 'editor' }])
    expect(await as('ben').change(household, [{ op: 'cancel_invite', invite: invite!.id }], {})).toEqual([{ change: 0, op: 'cancel_invite' }])
    expect((await as('ana').read(household, { of: 'members' })).invites).toEqual([])
    expect((await as('ana').read(garden, { of: 'members' })).invites).toHaveLength(1)
  })

  it('announces an invite under the name the collection is given earlier in the same list', async () => {
    await as('ana').change(household, [{ op: 'rename_collection', name: 'Home' }, { op: 'invite', email: 'ben@example.com', role: 'reader' }], {})
    await Promise.all(later)
    expect(asked.filter((each) => each.startsWith('announce'))).toEqual([`announce ${household} Home ben@example.com`])
  })

  it('says what a discard stored before and after, and whether some is still under way', async () => {
    const bills = await listed(household, 'Bills')
    discarded = { storedBefore: 900, storedAfter: 700, underway: true, reopened: false }
    expect(await as('ana').change(household, [{ op: 'discard_history', document: bills, before: 5 }], { confirm: true })).toEqual([
      { change: 0, op: 'discard_history', storedBefore: 900, storedAfter: 700, underway: true },
    ])
    discarded = { storedBefore: 700, storedAfter: 500, reopened: false }
    expect(await as('ana').change(household, [{ op: 'discard_history', document: bills, before: 5 }], { confirm: true })).toEqual([{ change: 0, op: 'discard_history', storedBefore: 700, storedAfter: 500 }])
  })
})

describe('moving to another collection', () => {
  it('moves a document with its id, listing it there before unlisting it here', async () => {
    const bills = await listed(household, 'Bills')
    const [done] = await as('ana').change(household, [{ op: 'move_document_to', document: bills, collection: garden }], {})
    expect(done).toMatchObject({ change: 0, op: 'move_document_to', documents: [{ id: bills, title: 'Bills', folder: null }] })
    expect(asked).toEqual([`${listRoomOf(household)} read_moving`, `${listRoomOf(garden)} take_moved`, `${listRoomOf(household)} let_go`, `recheck document_${bills}`])
    expect(readDocuments(roomOf(listRoomOf(household)))).toEqual([])
    expect(readDocuments(roomOf(listRoomOf(garden))).map((each) => each.id)).toEqual([bills])
    expect(await resolveRoomAccess(db, 'ana', `document_${bills}`, null)).toEqual({ collectionId: garden, role: 'editor' })
  })

  it('moves a folder with every folder and document under it', async () => {
    const [made] = makeContents(roomOf(listRoomOf(household)), [{ op: 'add_folder', title: 'Home', as: 'home' }, { op: 'add_folder', title: 'Bills', in: '@home' }])
    const folder = made!.id
    const inner = readFolders(roomOf(listRoomOf(household))).find((each) => each.parent === folder)!.id
    const one = await listed(household, 'Rent', folder)
    const two = await listed(household, 'Water', inner)
    await as('ana').change(household, [{ op: 'move_folder_to', folder, collection: garden }], {})
    expect(readDocuments(roomOf(listRoomOf(household)))).toEqual([])
    expect(readFolders(roomOf(listRoomOf(household)))).toEqual([])
    const there = roomOf(listRoomOf(garden))
    const folders = readFolders(there)
    expect(folders.map((each) => each.title).sort()).toEqual(['Bills', 'Home'])
    const byTitle = new Map(readDocuments(there).map((each) => [each.title, each]))
    expect(byTitle.get('Rent')!.folder).toBe(folders.find((each) => each.title === 'Home')!.id)
    expect(byTitle.get('Water')!.folder).toBe(folders.find((each) => each.title === 'Bills')!.id)
    for (const id of [one, two]) expect((await resolveRoomAccess(db, 'ana', `document_${id}`, null))?.collectionId).toBe(garden)
  })

  it('leaves a document listed twice, never unlisted, when unlisting it fails', async () => {
    const bills = await listed(household, 'Bills')
    failing = (_room, call) => call.call === 'let_go'
    await expect(as('ana').change(household, [{ op: 'move_document_to', document: bills, collection: garden }], {})).rejects.toThrow()
    expect(readDocuments(roomOf(listRoomOf(household))).map((each) => each.id)).toEqual([bills])
    expect(readDocuments(roomOf(listRoomOf(garden))).map((each) => each.id)).toEqual([bills])
  })

  it('leaves a document listed where it was when listing it there fails', async () => {
    const bills = await listed(household, 'Bills')
    failing = (_room, call) => call.call === 'take_moved'
    await expect(as('ana').change(household, [{ op: 'move_document_to', document: bills, collection: garden }], {})).rejects.toThrow()
    expect(readDocuments(roomOf(listRoomOf(household))).map((each) => each.id)).toEqual([bills])
  })

  it('refuses a collection with no room for it, in the words it always gave, moving and listing nothing', async () => {
    const bills = await listed(household, 'Bills')
    const rent = await listed(household, 'Rent')
    await db.prepare(`update "document" set "bytes" = ? where "room" = ?`).bind(CAPS.storageBytesPerCollection / 2 + 1, `document_${bills}`).run()
    await db.prepare(`update "document" set "bytes" = ? where "room" = ?`).bind(CAPS.storageBytesPerCollection / 2, `document_${rent}`).run()
    const both: OnlineChange[] = [
      { op: 'move_document_to', document: bills, collection: garden },
      { op: 'move_document_to', document: rent, collection: garden },
    ]
    expect(await refusal(as('ana').change(household, both, {}))).toMatchObject({ message: `change 1 (move_document_to): ${MOVE_REFUSED_STORAGE}`, status: 409 })
    expect(readDocuments(roomOf(listRoomOf(garden)))).toEqual([])
    expect((await resolveRoomAccess(db, 'ana', `document_${bills}`, null))?.collectionId).toBe(household)
    expect(MOVE_REFUSED_DOCUMENTS).toContain('1,000 documents')
  })

  it('refuses a reader, and a collection the account can only read', async () => {
    const bills = await listed(household, 'Bills')
    await addMember(db, household, 'ben', 'reader')
    await addMember(db, garden, 'ben', 'reader')
    expect(await refusal(as('ben').change(household, [{ op: 'move_document_to', document: bills, collection: garden }], {}))).toMatchObject({ reason: 'Readers cannot move documents.', status: 403 })
    const mine = (await createCollection(db, 'ben', 'Mine')).id
    await addMember(db, mine, 'ana', 'reader')
    expect(await refusal(as('ana').change(household, [{ op: 'move_document_to', document: bills, collection: mine }], {}))).toMatchObject({ reason: 'You can only read that collection.', status: 403 })
  })
})

describe('what is read online of a collection', () => {
  it('gives a reader the members, how long history is kept and what a document’s history adds, and no more than before', async () => {
    const bills = await listed(household, 'Bills')
    await addMember(db, household, 'ben', 'reader')
    await addPerson(db, 'ana', household, 'dee@example.com', 'reader')
    expect(await as('ben').read(household, { of: 'members' })).toEqual(await listMembers(db, 'ben', household))
    expect((await as('ben').read(household, { of: 'members' })).invites).toEqual([{ id: expect.any(String), role: 'reader', invitedBy: ['ana'] }])
    expect(await as('ben').read(household, { of: 'history_days' })).toEqual({ days: 365 })
    expect(await as('ben').read(household, { of: 'history_sizes', document: bills })).toMatchObject({ stored: 300 })
    expect(await refusal(as('ben').read(household, { of: 'storage' }))).toMatchObject({ reason: 'Only an editor can free a collection’s storage.', status: 403 })
    expect(await as('ana').read(household, { of: 'storage' })).toEqual({ used: 0, limit: CAPS.storageBytesPerCollection, documents: [{ room: `document_${bills}`, bytes: 0 }] })
  })

  it('answers anyone else as for a collection or a document that does not exist', async () => {
    const bills = await listed(household, 'Bills')
    expect(await refusal(as('cy').read(household, { of: 'members' }))).toMatchObject({ reason: 'No such collection.', status: 404 })
    expect(await refusal(as('cy').read(household, { of: 'history_sizes', document: bills }))).toMatchObject({ reason: 'unknown room', status: 404 })
    expect(await refusal(as('ana').read(garden, { of: 'history_sizes', document: bills }))).toMatchObject({ reason: 'unknown room', status: 404 })
  })

  it('lists the account’s collections and its invites, and makes a collection beside them', async () => {
    await addPerson(db, 'ana', household, 'ben@example.com', 'editor')
    const made = await as('ben').make('Allotment')
    expect(await as('ben').collections()).toEqual({
      collections: [expect.objectContaining({ name: 'Private' }), made],
      invites: [{ collectionId: household, name: 'Household', role: 'editor', invitedBy: ['ana'] }],
    })
    expect(await refusal(as('ben').make(''))).toMatchObject({ reason: 'A collection name is 1 to 80 characters.', status: 400 })
  })
})

describe('the database queries one online list makes', () => {
  // A Worker invocation on the free plan makes at most 50; the request's own sign-in lookup takes a few of them.
  const MOST = 45

  /** The queries a list makes as `who`, everything it leaves running included. */
  async function queriesOf(who: string, collection: string, changes: OnlineChange[], confirm = true): Promise<number> {
    const { db: watched, queries } = counting(db)
    await online(watched, who, runtime)
      .change(collection, changes, { confirm })
      .catch(() => {})
    await Promise.all(later)
    return queries()
  }

  /** A folder holding `count` documents, listed and registered in a collection. */
  async function folderOf(collection: string, count: number): Promise<string> {
    const list = roomOf(listRoomOf(collection))
    const [folder] = makeContents(list, [{ op: 'add_folder', title: `Folder of ${count}` }])
    for (let index = 0; index < count; index += 1) await listed(collection, `Doc ${index}`, folder!.id)
    return folder!.id
  }

  it('is the same for a move however many documents it carries, and the move is made', async () => {
    const small = await folderOf(household, 2)
    const large = await folderOf(household, 60)
    const forSmall = await queriesOf('ana', household, [{ op: 'move_folder_to', folder: small, collection: garden }])
    const forLarge = await queriesOf('ana', household, [{ op: 'move_folder_to', folder: large, collection: garden }])
    expect(forLarge).toBe(forSmall)
    expect(forLarge).toBeLessThanOrEqual(5)
    expect(readDocuments(roomOf(listRoomOf(garden)))).toHaveLength(62)
    const { results } = await db.prepare(`select count(*) as "moved" from "document" where "collectionId" = ?`).bind(garden).all<{ moved: number }>()
    expect(results[0]!.moved).toBe(62)
  })

  it('holds a move of many documents to the target’s room as a whole, in the words it always gave', async () => {
    const folder = await folderOf(household, 3)
    const full = (await createCollection(db, 'ana', 'Full')).id
    for (let index = 0; index < CAPS.documentsPerCollection - 2; index += 1) await resolveRoomAccess(db, 'ana', `document_full${index}`, full)
    expect(await refusal(as('ana').change(household, [{ op: 'move_folder_to', folder, collection: full }], {}))).toMatchObject({ reason: MOVE_REFUSED_DOCUMENTS, status: 409 })
    const bytes = (CAPS.storageBytesPerCollection / 3) | 0
    await db.prepare(`update "document" set "bytes" = ? where "collectionId" = ?`).bind(bytes + 1, household).run()
    expect(await refusal(as('ana').change(household, [{ op: 'move_folder_to', folder, collection: garden }], {}))).toMatchObject({ reason: MOVE_REFUSED_STORAGE, status: 409 })
    expect(readDocuments(roomOf(listRoomOf(garden)))).toEqual([])
    expect(readDocuments(roomOf(listRoomOf(household)))).toHaveLength(3)
  })

  it('stays under the limit for the longest list of the costliest change, held or made', async () => {
    const invites: OnlineChange[] = Array.from({ length: MOST_ONLINE }, (_, index) => ({ op: 'invite', email: `p${index}@example.com`, role: 'reader' }))
    expect(await queriesOf('ana', household, invites)).toBeLessThanOrEqual(MOST)
    const others: OnlineChange[] = [{ op: 'keep_history', days: 30 }, ...invites.slice(1).map((each, index) => ({ ...each, email: `q${index}@example.com` }))]
    expect(await queriesOf('ana', household, others, false)).toBeLessThanOrEqual(MOST)
    expect(await queriesOf('ana', household, others, true)).toBeLessThanOrEqual(MOST)
  })

  it('refuses a longer list, saying how many it may hold', async () => {
    const invites: OnlineChange[] = Array.from({ length: MOST_ONLINE + 1 }, (_, index) => ({ op: 'invite', email: `p${index}@example.com`, role: 'reader' }))
    expect(await refusal(as('ana').change(household, invites, {}))).toEqual({ message: TOO_MANY_ONLINE, reason: TOO_MANY_ONLINE, status: 400 })
    expect(TOO_MANY_ONLINE).toBe('A list of online changes holds at most 6 changes.')
    expect((await listMembers(db, 'ana', household)).invites).toEqual([])
  })
})
