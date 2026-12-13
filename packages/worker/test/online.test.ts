import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { makeContents, readConflicts, readDocument, readDocuments, readFolders } from '@mind-meld/core/collab/contents'
import { CONTENTS_PLACES } from '@mind-meld/core/collab/contents-conflicts'
import { conflictsMap } from '@mind-meld/core/collab/conflict-entries'
import { addPlaceConflict } from '@mind-meld/core/collab/place-conflicts'
import { addConflict, addField, addRecord, addTable, inTable } from '@mind-meld/core/collab/records'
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
  writer: 'agent',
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

const as = (userId: string) => online(db, userId, { ...runtime, writer: userId })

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
    const changes = [{ op: 'rename_collection', name: 'Home', was: 'Household' }, { op: 'add_folder', title: 'Bills' }]
    expect(await refusal(as('ana').change(household, changes, {}))).toMatchObject({ reason: MIXED })
    expect(await as('ana').whatIf(household, changes)).toMatchObject({ would: 'refuse', reason: MIXED })
    expect(await nameOf('ana', household)).toBe('Household')
  })

  it('changes nothing when one change of it is refused, and says which and why', async () => {
    const changes: OnlineChange[] = [
      { op: 'rename_collection', name: 'Home', was: 'Household' },
      { op: 'keep_history', days: 30, was: 365 },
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
      { op: 'rename_collection', name: 'Home', was: 'Household' },
      { op: 'change_role', member: 'ben', role: 'reader', was: 'editor' },
      { op: 'change_role', member: 'ana', role: 'reader', was: 'editor' },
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
      expect(await refusal(as(who).change(household, [{ op: 'keep_history', days: 400, was: 365 }, change], { confirm: true }))).toMatchObject({ reason, message: `change 1 (${change.op}): ${reason}` })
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
    expect(await as('ana').whatIf(household, [{ op: 'rename_collection', name: 'Home', was: 'Household' }, { op: 'keep_history', days: 400, was: 365 }])).toEqual({ would: 'go_through', created: [] })
    expect(await as('ana').whatIf(household, [{ op: 'rename_collection', name: 'Household', was: 'Household' }, { op: 'keep_history', days: 365, was: 365 }])).toEqual({ would: 'change_nothing' })
    const deleting = await as('ana').whatIf(household, [{ op: 'delete_collection' }])
    expect(deleting).toMatchObject({ would: 'need_accepting', consequences: [{ change: 0, op: 'delete_collection', of: { kind: 'collection', id: household, name: 'Household' }, documents: 1 }] })
    expect(await as('ben').whatIf(household, [{ op: 'rename_collection', name: 'Home', was: 'Household' }])).toEqual({ would: 'refuse', message: 'change 0 (rename_collection): No such collection.', reason: 'No such collection.' })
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
    const held = (await as('ana').change(household, [{ op: 'keep_history', days: 30, was: 365 }], {}).catch((err: unknown) => err)) as NeedsAccepting
    expect(held.reason).toBe('keeping history for 30 days instead of 365 days: what is older is discarded for good, for “Household” and every document in it')
    expect(await readCollectionRetention(db, 'ana', household)).toBe(365)
    expect(await as('ana').change(household, [{ op: 'keep_history', days: 400, was: 365 }], {})).toEqual([{ change: 0, op: 'keep_history', days: 400 }])
    expect(await as('ana').change(household, [{ op: 'keep_history', days: 30, was: 400 }], { confirm: true })).toEqual([{ change: 0, op: 'keep_history', days: 30 }])
  })
})

describe('the refusals online changes give', () => {
  const one = (who: string, change: OnlineChange, collection = household) => refusal(as(who).change(collection, [change], { confirm: true }))

  it('are those the rules always gave, in the same words', async () => {
    await addMember(db, household, 'ben', 'reader')
    expect(await one('ben', { op: 'rename_collection', name: 'Home', was: 'Household' })).toMatchObject({ reason: 'Only an editor can do that.', status: 403 })
    expect(await one('ben', { op: 'keep_history', days: 30, was: 365 })).toMatchObject({ reason: 'Only an editor can change how long history is kept.', status: 403 })
    expect(await one('ben', { op: 'invite', email: 'cy@example.com', role: 'reader' })).toMatchObject({ reason: 'Only an editor can do that.', status: 403 })
    expect(await one('ana', { op: 'rename_collection', name: 'x'.repeat(81), was: 'Household' })).toMatchObject({ reason: 'A collection name is 1 to 80 characters.', status: 400 })
    expect(await one('ana', { op: 'keep_history', days: 3651, was: 365 })).toMatchObject({ reason: 'History is kept for a whole number of days, from 0 to 3650.', status: 400 })
    expect(await one('ana', { op: 'invite', email: 'nobody', role: 'reader' })).toMatchObject({ reason: 'That is not an email address.', status: 400 })
    expect(await one('ana', { op: 'change_role', member: 'ana', role: 'reader', was: 'editor' })).toMatchObject({ reason: LAST_EDITOR, status: 400 })
    expect(await one('ben', { op: 'remove_member', member: 'ana' })).toMatchObject({ reason: 'Only an editor can remove another member.', status: 403 })
    expect(await one('cy', { op: 'join' })).toMatchObject({ reason: 'No such invite.', status: 404 })
  })

  it('refuses joining as an editor, or being made one, past what an account may edit', async () => {
    for (let index = 0; index < CAPS.editedCollectionsPerAccount; index += 1) await createCollection(db, 'ben', `b${index}`)
    await addPerson(db, 'ana', household, 'ben@example.com', 'editor')
    expect(await one('ben', { op: 'join' })).toMatchObject({ reason: EDIT_LIMIT_JOINING, status: 403 })
    expect(await as('ben').whatIf(household, [{ op: 'join' }])).toMatchObject({ would: 'refuse', reason: EDIT_LIMIT_JOINING })
    await addMember(db, garden, 'ben', 'reader')
    expect(await one('ana', { op: 'change_role', member: 'ben', role: 'editor', was: 'reader' }, garden)).toMatchObject({
      reason: 'ben already edits 10 collections, the most an account can. They can leave one, or stay a reader here.',
      status: 403,
    })
  })

  it('refuses an invite past the day’s limit', async () => {
    for (let index = 0; index < RATES.invite.max; index += 1) await as('ana').change(household, [{ op: 'invite', email: `p${index}@example.com`, role: 'reader' }], {})
    expect(await one('ana', { op: 'invite', email: 'cy@example.com', role: 'reader' })).toMatchObject({ reason: `An account can invite ${RATES.invite.max} people a day. Try again tomorrow.`, status: 429 })
  })
})

describe('a change that replaces a value', () => {
  let invite: string
  const one = (who: string, change: Record<string, unknown>, accepting = { confirm: true }) => refusal(as(who).change(household, [change], accepting))
  const days = () => readCollectionRetention(db, 'ana', household)
  const inviteRole = async () => (await listMembers(db, 'ana', household)).invites[0]!.role

  beforeEach(async () => {
    await addMember(db, household, 'ben', 'editor')
    await addMember(db, household, 'cy', 'reader')
    await as('ana').change(household, [{ op: 'invite', email: 'dee@example.com', role: 'reader' }], {})
    invite = (await listMembers(db, 'ana', household)).invites[0]!.id
  })

  it('is refused without was, or with one of the wrong kind, saying what the value is now, and a what-if says the same', async () => {
    const said: [Record<string, unknown>, string][] = [
      [{ op: 'rename_collection', name: 'Home' }, 'Say as was the name this replaces: the collection is called “Household”.'],
      [{ op: 'keep_history', days: 30 }, 'Say as was how many days this replaces: history is kept for 365 days here.'],
      [{ op: 'change_role', member: 'cy', role: 'editor' }, 'Say as was the role this replaces: cy is a reader here.'],
      [{ op: 'change_invite_role', invite, role: 'editor' }, 'Say as was the role this replaces: that invite offers the reader role.'],
    ]
    for (const [change, reason] of said) {
      for (const was of [undefined, null, 365, 'Household', 'owner']) {
        const sent = was === undefined ? change : { ...change, was }
        if (sent.op === 'rename_collection' && typeof was === 'string') continue
        if (sent.op === 'keep_history' && typeof was === 'number') continue
        expect(await one('ben', sent)).toEqual({ message: `change 0 (${String(change.op)}): ${reason}`, reason, status: 400 })
        expect(await as('ben').whatIf(household, [sent])).toEqual({ would: 'refuse', message: `change 0 (${String(change.op)}): ${reason}`, reason })
      }
    }
    expect([await nameOf('ana', household), await days(), await roleOf('cy', household), await inviteRole()]).toEqual(['Household', 365, 'reader', 'reader'])
  })

  it('is refused when made against a value someone has since changed, naming the value as it is now, and goes through made against that', async () => {
    await as('ana').change(
      household,
      [
        { op: 'rename_collection', name: 'Travel', was: 'Household' },
        { op: 'keep_history', days: 90, was: 365 },
        { op: 'change_role', member: 'cy', role: 'editor', was: 'reader' },
        { op: 'change_invite_role', invite, role: 'editor', was: 'reader' },
      ],
      { confirm: true },
    )
    const stale: [OnlineChange, OnlineChange, string][] = [
      [{ op: 'rename_collection', name: 'Trips', was: 'Household' }, { op: 'rename_collection', name: 'Trips', was: 'Travel' }, 'This collection is now called “Travel”. Rename it from that.'],
      [{ op: 'keep_history', days: 30, was: 365 }, { op: 'keep_history', days: 30, was: 90 }, 'History is now kept for 90 days here. Change it from that.'],
      [{ op: 'change_role', member: 'cy', role: 'reader', was: 'reader' }, { op: 'change_role', member: 'cy', role: 'reader', was: 'editor' }, 'cy is now an editor here. Change their role from that.'],
      [{ op: 'change_invite_role', invite, role: 'reader', was: 'reader' }, { op: 'change_invite_role', invite, role: 'reader', was: 'editor' }, 'That invite now offers the editor role. Change it from that.'],
    ]
    for (const [made, retried, reason] of stale) {
      expect(await one('ben', made)).toEqual({ message: `change 0 (${made.op}): ${reason}`, reason, status: 409 })
      expect(await as('ben').whatIf(household, [made])).toEqual({ would: 'refuse', message: `change 0 (${made.op}): ${reason}`, reason })
    }
    expect([await nameOf('ana', household), await days(), await roleOf('cy', household), await inviteRole()]).toEqual(['Travel', 90, 'editor', 'editor'])
    for (const [, retried] of stale) expect(await as('ben').change(household, [retried], { confirm: true })).toMatchObject([{ change: 0, op: retried.op }])
    expect([await nameOf('ana', household), await days(), await roleOf('cy', household), await inviteRole()]).toEqual(['Trips', 30, 'reader', 'reader'])
  })

  it('names a member by name, and the one making the change as you', async () => {
    expect(await one('ana', { op: 'change_role', member: 'ana', role: 'reader', was: 'reader' })).toMatchObject({ reason: 'You are now an editor here. Change your role from that.', status: 409 })
    expect(await one('ana', { op: 'change_role', member: 'ana', role: 'reader' })).toMatchObject({ reason: 'Say as was the role this replaces: you are an editor here.', status: 400 })
  })

  it('makes exactly one of two renames, two numbers of days or two roles of an invite sent together against the same value, refusing the other with the value the first made', async () => {
    const pairs: [OnlineChange, OnlineChange, () => Promise<unknown>, (made: unknown) => string][] = [
      [
        { op: 'rename_collection', name: 'Travel', was: 'Household' },
        { op: 'rename_collection', name: 'Trips', was: 'Household' },
        () => nameOf('ana', household),
        (name) => `This collection is now called “${String(name)}”. Rename it from that.`,
      ],
      [{ op: 'keep_history', days: 90, was: 365 }, { op: 'keep_history', days: 30, was: 365 }, days, (kept) => `History is now kept for ${String(kept)} days here. Change it from that.`],
      [
        { op: 'change_invite_role', invite, role: 'editor', was: 'reader' },
        { op: 'change_invite_role', invite, role: 'editor', was: 'reader' },
        inviteRole,
        () => 'That invite now offers the editor role. Change it from that.',
      ],
    ]
    for (const [first, second, now, reason] of pairs) {
      const outcomes = await Promise.allSettled([as('ana').change(household, [first], { confirm: true }), as('ben').change(household, [second], { confirm: true })])
      const refused = outcomes.filter((outcome) => outcome.status === 'rejected')
      expect(refused).toHaveLength(1)
      expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({ reason: reason(await now()), status: 409 })
    }
    expect(['Travel', 'Trips']).toContain(await nameOf('ana', household))
    expect([90, 30]).toContain(await days())
  })

  it('makes exactly one of two role changes sent together against the same role', async () => {
    const outcomes = await Promise.allSettled([
      as('ana').change(household, [{ op: 'change_role', member: 'cy', role: 'editor', was: 'reader' }], {}),
      as('ben').change(household, [{ op: 'change_role', member: 'cy', role: 'editor', was: 'reader' }], {}),
    ])
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect((outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ reason: 'cy is now an editor here. Change their role from that.', status: 409 })
  })

  it('changes nothing where was is the value and the new value is the same', async () => {
    const same: OnlineChange[] = [
      { op: 'rename_collection', name: 'Household', was: 'Household' },
      { op: 'keep_history', days: 365, was: 365 },
      { op: 'change_role', member: 'cy', role: 'reader', was: 'reader' },
      { op: 'change_invite_role', invite, role: 'reader', was: 'reader' },
    ]
    for (const change of same) expect(await as('ben').whatIf(household, [change])).toEqual({ would: 'change_nothing' })
    expect(await as('ben').whatIf(household, same)).toEqual({ would: 'change_nothing' })
  })

  it('refuses keeping history for fewer days against a number since changed before asking to accept it', async () => {
    await as('ana').change(household, [{ op: 'keep_history', days: 400, was: 365 }], {})
    const reason = 'History is now kept for 400 days here. Change it from that.'
    expect(await one('ben', { op: 'keep_history', days: 30, was: 365 }, { confirm: false })).toMatchObject({ reason, status: 409 })
    expect(await as('ben').whatIf(household, [{ op: 'keep_history', days: 30, was: 365 }])).toMatchObject({ would: 'refuse', reason })
    expect(await as('ben').whatIf(household, [{ op: 'keep_history', days: 30, was: 400 }])).toMatchObject({ would: 'need_accepting' })
    expect(await days()).toBe(400)
    expect(await one('ana', { op: 'keep_history', days: 1, was: 400 }, { confirm: true }).catch(() => null)).toBeNull()
  })

  it('compares a name it expects as a name is cleaned, its surrounding spaces dropped and its case kept', async () => {
    expect(await one('ben', { op: 'rename_collection', name: 'Home', was: 'household' })).toMatchObject({ reason: 'This collection is now called “Household”. Rename it from that.', status: 409 })
    expect(await as('ben').change(household, [{ op: 'rename_collection', name: ' Home ', was: '  Household ' }], {})).toEqual([{ change: 0, op: 'rename_collection' }])
    expect(await nameOf('ana', household)).toBe('Home')
  })

  it('refuses a reader as it always did, whatever was says, before saying what anything is now', async () => {
    for (const was of [undefined, 'stale']) {
      const changes: [Record<string, unknown>, string][] = [
        [{ op: 'rename_collection', name: 'Home' }, 'Only an editor can do that.'],
        [{ op: 'keep_history', days: 30 }, 'Only an editor can change how long history is kept.'],
        [{ op: 'change_role', member: 'ben', role: 'reader' }, 'Only an editor can do that.'],
        [{ op: 'change_invite_role', invite, role: 'editor' }, 'Only an editor can do that.'],
      ]
      for (const [change, reason] of changes) expect(await one('cy', was === undefined ? change : { ...change, was })).toMatchObject({ reason, status: 403 })
    }
  })

  it('refuses renaming the Private collection as it always did, whatever was says', async () => {
    const personal = (await listCollections(db, 'ana')).find((each) => each.personal)!.id
    for (const change of [{ op: 'rename_collection', name: 'Mine' }, { op: 'rename_collection', name: 'Mine', was: 'Private' }]) {
      expect(await refusal(as('ana').change(personal, [change], {}))).toMatchObject({ reason: 'The Private collection cannot be renamed or deleted.', status: 403 })
    }
  })

  it('refuses a member removed meanwhile, or an invite withdrawn meanwhile, as missing, whatever was says', async () => {
    await as('ana').change(household, [{ op: 'remove_member', member: 'cy' }], {})
    await as('ana').change(household, [{ op: 'cancel_invite', invite }], {})
    for (const was of ['reader', 'editor']) {
      expect(await one('ben', { op: 'change_role', member: 'cy', role: 'editor', was })).toMatchObject({ reason: 'No such member.', status: 404 })
      expect(await one('ben', { op: 'change_invite_role', invite, role: 'editor', was })).toMatchObject({ reason: 'No such invite.', status: 404 })
    }
  })

  it('checks was before the limits on roles, which are about the roles as they are', async () => {
    await as('ana').change(household, [{ op: 'change_role', member: 'ben', role: 'reader', was: 'editor' }], {})
    expect(await one('ana', { op: 'change_role', member: 'ana', role: 'reader', was: 'editor' })).toMatchObject({ reason: LAST_EDITOR, status: 400 })
    for (let index = 0; index < CAPS.editedCollectionsPerAccount; index += 1) await createCollection(db, 'cy', `c${index}`)
    expect(await one('ana', { op: 'change_role', member: 'cy', role: 'editor', was: 'editor' })).toMatchObject({ reason: 'cy is now a reader here. Change their role from that.', status: 409 })
    expect(await one('ana', { op: 'change_role', member: 'cy', role: 'editor', was: 'reader' })).toMatchObject({ reason: expect.stringMatching(/^cy already edits 10 collections/), status: 403 })
  })
})

describe('inviting an address already invited', () => {
  it('answers as any invite, adds the sender to who invited it, and leaves the role it offers as it is', async () => {
    await addMember(db, household, 'ben', 'editor')
    await as('ana').change(household, [{ op: 'invite', email: 'dee@example.com', role: 'reader' }], {})
    expect(await as('ben').whatIf(household, [{ op: 'invite', email: 'dee@example.com', role: 'editor' }])).toEqual({ would: 'go_through', created: [] })
    expect(await as('ben').change(household, [{ op: 'invite', email: 'dee@example.com', role: 'editor' }], {})).toEqual([{ change: 0, op: 'invite' }])
    for (const who of ['ana', 'ben']) expect((await as(who).read(household, { of: 'members' })).invites).toEqual([expect.objectContaining({ role: 'reader', invitedBy: ['ana', 'ben'] })])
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

    for (const change of [{ op: 'change_invite_role', invite: invite!.id, role: 'editor', was: 'reader' }, { op: 'cancel_invite', invite: invite!.id }] as OnlineChange[]) {
      expect(await refusal(as('cy').change(household, [change], {}))).toMatchObject({ reason: 'Only an editor can do that.', status: 403 })
    }
    for (const id of [elsewhere!.id, 'nothing']) {
      for (const change of [{ op: 'change_invite_role', invite: id, role: 'editor', was: 'reader' }, { op: 'cancel_invite', invite: id }] as OnlineChange[]) {
        expect(await refusal(as('ben').change(household, [change], {}))).toMatchObject({ reason: 'No such invite.', status: 404 })
      }
    }

    expect(await as('ben').whatIf(household, [{ op: 'change_invite_role', invite: invite!.id, role: 'reader', was: 'reader' }])).toEqual({ would: 'change_nothing' })
    expect(await as('ben').change(household, [{ op: 'change_invite_role', invite: invite!.id, role: 'editor', was: 'reader' }], {})).toEqual([{ change: 0, op: 'change_invite_role' }])
    expect((await as('ben').read(household, { of: 'members' })).invites).toEqual([{ ...invite, role: 'editor' }])
    expect(await as('ben').change(household, [{ op: 'cancel_invite', invite: invite!.id }], {})).toEqual([{ change: 0, op: 'cancel_invite' }])
    expect((await as('ana').read(household, { of: 'members' })).invites).toEqual([])
    expect((await as('ana').read(garden, { of: 'members' })).invites).toHaveLength(1)
  })

  it('announces an invite under the name the collection is given earlier in the same list', async () => {
    await as('ana').change(household, [{ op: 'rename_collection', name: 'Home', was: 'Household' }, { op: 'invite', email: 'ben@example.com', role: 'reader' }], {})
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

  /** Bills, called Bills or Invoices as ben and ana set it apart, stored as Bills, in the household. */
  async function inConflict(): Promise<string> {
    const bills = await listed(household, 'Bills')
    addPlaceConflict(roomOf(listRoomOf(household)), { map: 'documents', id: bills, key: 'title' }, [{ value: 'Invoices', by: 'ben' }, { value: 'Bills', by: 'ana' }], CONTENTS_PLACES)
    return bills
  }

  it('takes a title in conflict where the document goes, reading there as it read here, and keeps nothing of it here', async () => {
    const bills = await inConflict()
    const read = readDocument(roomOf(listRoomOf(household)), bills)
    const conflicts = readConflicts(roomOf(listRoomOf(household)))
    const [done] = await as('ana').change(household, [{ op: 'move_document_to', document: bills, collection: garden }], {})
    expect(done).toMatchObject({ documents: [{ id: bills, unsettled: ['title'] }] })
    expect(readConflicts(roomOf(listRoomOf(garden)))).toEqual(conflicts)
    expect({ ...readDocument(roomOf(listRoomOf(garden)), bills), order: '' }).toEqual({ ...read, order: '' })
    expect(conflictsMap(roomOf(listRoomOf(household))).size).toBe(0)
  })

  it('leaves what is in conflict inside the document as it is: its room is not changed by the move', async () => {
    const bills = await listed(household, 'Bills')
    const inside = roomOf(`document_${bills}`)
    const table = addTable(inside, 'Bills').id
    const field = addField(inside, { name: 'Name', kind: 'text', parent: table }).id
    const record = addRecord(inside, { parent: inTable(table), values: { [field]: 'gas' } }).id
    addConflict(inside, record, field, [{ value: 'water', by: 'ben' }])
    const before = Y.encodeStateAsUpdate(inside)
    await as('ana').change(household, [{ op: 'move_document_to', document: bills, collection: garden }], {})
    expect(asked.filter((each) => each.includes(`document_${bills}`))).toEqual([`recheck document_${bills}`])
    expect(Y.encodeStateAsUpdate(inside)).toEqual(before)
    expect([...conflictsMap(inside).keys()].every((key) => key.startsWith(`records|${record}|${field}|`))).toBe(true)
    expect(conflictsMap(inside).size).toBe(1)
  })

  it('keeps a title in conflict wherever the document is listed when unlisting it fails, and letting it go again takes both away here', async () => {
    const bills = await inConflict()
    const conflicts = readConflicts(roomOf(listRoomOf(household)))
    failing = (_room, call) => call.call === 'let_go'
    await expect(as('ana').change(household, [{ op: 'move_document_to', document: bills, collection: garden }], {})).rejects.toThrow()
    expect(readConflicts(roomOf(listRoomOf(household)))).toEqual(conflicts)
    expect(readConflicts(roomOf(listRoomOf(garden)))).toEqual(conflicts)
    await answerRoomCall(roomOf(listRoomOf(household)), { call: 'let_go', folders: [], documents: [bills] }, undefined as unknown as History)
    expect(readDocuments(roomOf(listRoomOf(household)))).toEqual([])
    expect(conflictsMap(roomOf(listRoomOf(household))).size).toBe(0)
    expect(readConflicts(roomOf(listRoomOf(garden)))).toEqual(conflicts)
  })

  it('keeps a title in conflict where it was, and none where it was going, when listing it there fails', async () => {
    const bills = await inConflict()
    const conflicts = readConflicts(roomOf(listRoomOf(household)))
    failing = (_room, call) => call.call === 'take_moved'
    await expect(as('ana').change(household, [{ op: 'move_document_to', document: bills, collection: garden }], {})).rejects.toThrow()
    expect(readConflicts(roomOf(listRoomOf(household)))).toEqual(conflicts)
    expect(conflictsMap(roomOf(listRoomOf(garden))).size).toBe(0)
  })

  it('keeps a title in conflict once where a move is listed again', async () => {
    const bills = await inConflict()
    const taken = await answerRoomCall(roomOf(listRoomOf(household)), { call: 'read_moving', document: bills }, undefined as unknown as History)
    for (let time = 0; time < 2; time += 1) await answerRoomCall(roomOf(listRoomOf(garden)), { call: 'take_moved', ...(taken as object) } as RoomCall as never, undefined as unknown as History)
    expect(conflictsMap(roomOf(listRoomOf(garden))).size).toBe(conflictsMap(roomOf(listRoomOf(household))).size)
    expect(readConflicts(roomOf(listRoomOf(garden)))).toEqual(readConflicts(roomOf(listRoomOf(household))))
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

  /** Work and Travel in the household, with Notes in conflict over which of them it is in. */
  async function unsettledInWork(): Promise<{ work: string; notes: string }> {
    const list = roomOf(listRoomOf(household))
    const [work, travel] = makeContents(list, [{ op: 'add_folder', title: 'Work' }, { op: 'add_folder', title: 'Travel' }])
    const notes = await listed(household, 'Notes', work!.id)
    addPlaceConflict(list, { map: 'documents', id: notes, key: 'folder' }, [{ value: travel!.id, by: 'ben' }], CONTENTS_PLACES)
    return { work: work!.id, notes }
  }
  const NOTES_IN_WORK = (verb: string) => `“Notes” is in conflict over whether it is in “Work”. Settle where it sits, then ${verb} the folder.`

  it('refuses a folder while it is unsettled whether something is inside it, in the list it leaves, changing nothing in either list or the database', async () => {
    const { work, notes } = await unsettledInWork()
    const before = Y.encodeStateAsUpdate(roomOf(listRoomOf(household)))
    expect(await refusal(as('ana').change(household, [{ op: 'move_folder_to', folder: work, collection: garden }], {}))).toMatchObject({ reason: NOTES_IN_WORK('move') })
    expect(await as('ana').whatIf(household, [{ op: 'move_folder_to', folder: work, collection: garden }])).toMatchObject({ would: 'refuse', reason: NOTES_IN_WORK('move') })
    expect(asked.filter((each) => !each.endsWith('read_moving'))).toEqual([])
    expect(Y.encodeStateAsUpdate(roomOf(listRoomOf(household)))).toEqual(before)
    expect(readDocuments(roomOf(listRoomOf(garden)))).toEqual([])
    expect(readFolders(roomOf(listRoomOf(garden)))).toEqual([])
    expect((await resolveRoomAccess(db, 'ana', `document_${notes}`, null))?.collectionId).toBe(household)
    const { results } = await db.prepare(`select count(*) as "recorded" from "online_change" where "op" = 'move_folder_to'`).all<{ recorded: number }>()
    expect(results[0]!.recorded).toBe(0)
  })

  it('answers what a copy of a folder takes, as the list holds it, and refuses it the same way', async () => {
    const { work, notes } = await unsettledInWork()
    await addMember(db, household, 'ben', 'reader')
    expect(await refusal(as('ben').read(household, { of: 'folder_copy', folder: work }))).toMatchObject({ reason: NOTES_IN_WORK('copy') })
    makeContents(roomOf(listRoomOf(household)), [{ op: 'move_document', document: notes, in: work }])
    expect(await as('ben').read(household, { of: 'folder_copy', folder: work })).toEqual({ folders: [work], documents: [notes] })
    expect(await refusal(as('cy').read(household, { of: 'folder_copy', folder: work }))).toMatchObject({ reason: 'No such collection.', status: 404 })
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
    const others: OnlineChange[] = [{ op: 'keep_history', days: 30, was: 365 }, ...invites.slice(1).map((each, index) => ({ ...each, email: `q${index}@example.com` }))]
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
