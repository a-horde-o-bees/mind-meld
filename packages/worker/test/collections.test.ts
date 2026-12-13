import { beforeEach, describe, expect, it } from 'vitest'
import {
  CollectionError,
  createCollection,
  deleteCollection,
  listCollections,
  orderCollections,
  renameCollection,
  locateDocument,
  moveDocument,
  resolveRoomAccess,
  roomsToDelete,
  unregisterDocument,
} from '../src/collections'
import { removeMember } from '../src/members'
import { listRoomOf } from '../src/routing'
import { addMember, addUser, migratedDatabase } from './d1'

let db: D1Database
let ana: string
let ben: string

beforeEach(async () => {
  db = migratedDatabase()
  ana = await addUser(db, 'ana')
  ben = await addUser(db, 'ben')
})

const status = async (attempt: Promise<unknown>) => {
  const error = await attempt.then(
    () => null,
    (err: unknown) => err,
  )
  expect(error).toBeInstanceOf(CollectionError)
  return (error as CollectionError).status
}

describe('personal collection', () => {
  it('exists for every account from its first listing, and only once', async () => {
    const [first, second] = await Promise.all([listCollections(db, ana), listCollections(db, ana)])
    expect(first).toEqual(second)
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ personal: true, role: 'editor' })
  })

  it('is listed first', async () => {
    await createCollection(db, ana, 'Household')
    const listed = await listCollections(db, ana)
    expect(listed.map((collection) => collection.personal)).toEqual([true, false])
  })

  it('is named Private', async () => {
    expect((await listCollections(db, ana)).map((collection) => collection.name)).toEqual(['Private'])
  })

  it('cannot be renamed or deleted, even by its editor', async () => {
    const [personal] = await listCollections(db, ana)
    expect(await status(renameCollection(db, ana, personal!.id, 'Mine', 'Private'))).toBe(403)
    expect(await status(roomsToDelete(db, ana, personal!.id))).toBe(403)
    expect(await status(deleteCollection(db, ana, personal!.id))).toBe(403)
  })

  it('is invisible to everyone else', async () => {
    const [personal] = await listCollections(db, ana)
    expect(await resolveRoomAccess(db, ben, listRoomOf(personal!.id), null)).toBeNull()
  })
})

describe('collections', () => {
  it('makes the creator the first editor', async () => {
    const created = await createCollection(db, ana, '  Household ')
    expect(created).toMatchObject({ name: 'Household', role: 'editor', personal: false })
    expect(await listCollections(db, ana)).toContainEqual(expect.objectContaining({ id: created.id, role: 'editor' }))
    expect(await listCollections(db, ben)).not.toContainEqual(expect.objectContaining({ id: created.id }))
  })

  it('allows two collections with the same members and different purposes', async () => {
    const one = await createCollection(db, ana, 'Household')
    const two = await createCollection(db, ana, 'Holiday')
    await addMember(db, one.id, ben, 'editor')
    await addMember(db, two.id, ben, 'editor')
    const shared = (await listCollections(db, ben)).filter((collection) => !collection.personal)
    expect(shared.map((collection) => collection.name).sort()).toEqual(['Holiday', 'Household'])
  })

  it('refuses an empty or oversized name', async () => {
    expect(await status(createCollection(db, ana, '   '))).toBe(400)
    expect(await status(createCollection(db, ana, 'x'.repeat(81)))).toBe(400)
    expect(await status(createCollection(db, ana, undefined))).toBe(400)
  })

  it('lets any editor rename or delete, and no reader', async () => {
    const { id } = await createCollection(db, ana, 'Household')
    const cy = await addUser(db, 'cy')
    await addMember(db, id, ben, 'editor')
    await addMember(db, id, cy, 'reader')
    expect(await status(renameCollection(db, cy, id, 'Ours', 'Household'))).toBe(403)
    expect(await status(roomsToDelete(db, cy, id))).toBe(403)
    expect(await status(deleteCollection(db, cy, id))).toBe(403)

    await renameCollection(db, ben, id, 'Ours', 'Household')
    expect(await listCollections(db, ana)).toContainEqual(expect.objectContaining({ id, name: 'Ours' }))
    await deleteCollection(db, ben, id)
    expect(await listCollections(db, ana)).not.toContainEqual(expect.objectContaining({ id }))
  })

  it('answers a non-member as if the collection did not exist', async () => {
    const { id } = await createCollection(db, ana, 'Household')
    expect(await status(renameCollection(db, ben, id, 'Ours', 'Household'))).toBe(404)
    expect(await status(deleteCollection(db, ben, id))).toBe(404)
  })

  it('takes its documents and memberships with it when deleted', async () => {
    const { id } = await createCollection(db, ana, 'Household')
    await addMember(db, id, ben, 'reader')
    await resolveRoomAccess(db, ana, 'document_a', id)
    expect(await roomsToDelete(db, ana, id)).toEqual(['document_a'])

    await deleteCollection(db, ana, id)
    expect(await listCollections(db, ben)).not.toContainEqual(expect.objectContaining({ id }))
    expect(await resolveRoomAccess(db, ana, 'document_a', null)).toBeNull()
  })
})

describe('room access', () => {
  let household: string

  beforeEach(async () => {
    household = (await createCollection(db, ana, 'Household')).id
  })

  it('opens a collection list to its members with their role', async () => {
    await addMember(db, household, ben, 'reader')
    expect(await resolveRoomAccess(db, ana, listRoomOf(household), null)).toEqual({
      collectionId: household,
      role: 'editor',
    })
    expect(await resolveRoomAccess(db, ben, listRoomOf(household), null)).toMatchObject({ role: 'reader' })
  })

  it('refuses a socket without membership', async () => {
    await resolveRoomAccess(db, ana, 'document_a', household)
    expect(await resolveRoomAccess(db, ben, listRoomOf(household), null)).toBeNull()
    expect(await resolveRoomAccess(db, ben, 'document_a', null)).toBeNull()
    expect(await resolveRoomAccess(db, ben, 'document_a', household)).toBeNull()
  })

  it('registers a new document to the collection its creator names', async () => {
    await addMember(db, household, ben, 'editor')
    expect(await resolveRoomAccess(db, ben, 'document_tt', household)).toEqual({
      collectionId: household,
      role: 'editor',
    })
    expect(await resolveRoomAccess(db, ana, 'document_tt', null)).toMatchObject({ role: 'editor' })
  })

  it('refuses an unregistered document when no collection is named', async () => {
    expect(await resolveRoomAccess(db, ana, 'document_new', null)).toBeNull()
  })

  it('does not let a reader register a document', async () => {
    await addMember(db, household, ben, 'reader')
    expect(await resolveRoomAccess(db, ben, 'document_new', household)).toBeNull()
    expect(await resolveRoomAccess(db, ana, 'document_new', null)).toBeNull()
  })

  it('keeps a document in one collection, whatever a later opener claims', async () => {
    const [bensOwn] = await listCollections(db, ben)
    await resolveRoomAccess(db, ana, 'document_a', household)

    expect(await resolveRoomAccess(db, ben, 'document_a', bensOwn!.id)).toBeNull()
    expect(await resolveRoomAccess(db, ana, 'document_a', null)).toMatchObject({ collectionId: household })
  })

  it('follows a change of role and a removal', async () => {
    await addMember(db, household, ben, 'editor')
    await resolveRoomAccess(db, ana, 'document_a', household)

    await db.prepare(`update "collection_member" set "role" = 'reader' where "userId" = ?`).bind(ben).run()
    expect(await resolveRoomAccess(db, ben, 'document_a', null)).toMatchObject({ role: 'reader' })

    await db.prepare(`delete from "collection_member" where "userId" = ? and "collectionId" = ?`).bind(ben, household).run()
    expect(await resolveRoomAccess(db, ben, 'document_a', null)).toBeNull()
  })
})

describe('locating a linked document', () => {
  it('tells a member which collection it is in, and tells everyone else nothing', async () => {
    const household = (await createCollection(db, ana, 'Household')).id
    await resolveRoomAccess(db, ana, 'document_a', household)
    expect(await locateDocument(db, ana, 'document_a')).toBe(household)
    expect(await locateDocument(db, ben, 'document_a')).toBeNull()
    expect(await locateDocument(db, ana, 'document_missing')).toBeNull()
    expect(await locateDocument(db, ana, listRoomOf(household))).toBeNull()
  })

  it('follows membership: a reader can, a removed member cannot', async () => {
    const household = (await createCollection(db, ana, 'Household')).id
    await resolveRoomAccess(db, ana, 'document_a', household)
    await addMember(db, household, ben, 'reader')
    expect(await locateDocument(db, ben, 'document_a')).toBe(household)
    await removeMember(db, ana, household, ben)
    expect(await locateDocument(db, ben, 'document_a')).toBeNull()
  })
})

describe('the room', () => {
  it.todo('drops updates from a reader and keeps syncing to them')
  it.todo('closes an open socket once its membership is removed')
})

describe('deleting a document', () => {
  let household: string

  beforeEach(async () => {
    household = (await createCollection(db, ana, 'Household')).id
    await resolveRoomAccess(db, ana, 'document_a', household)
  })

  it('is open to editors and removes the registration', async () => {
    await addMember(db, household, ben, 'editor')
    await unregisterDocument(db, ben, 'document_a')
    expect(await resolveRoomAccess(db, ana, 'document_a', null)).toBeNull()
  })

  it('is refused to readers', async () => {
    await addMember(db, household, ben, 'reader')
    expect(await status(unregisterDocument(db, ben, 'document_a'))).toBe(403)
  })

  it('answers a non-member as if the document did not exist', async () => {
    expect(await status(unregisterDocument(db, ben, 'document_a'))).toBe(404)
    expect(await resolveRoomAccess(db, ana, 'document_a', null)).not.toBeNull()
  })

  it('never removes a collection list', async () => {
    expect(await status(unregisterDocument(db, ana, listRoomOf(household)))).toBe(404)
  })
})

describe('moving a document', () => {
  let household: string
  let work: string

  beforeEach(async () => {
    household = (await createCollection(db, ana, 'Household')).id
    work = (await createCollection(db, ana, 'Work')).id
    await resolveRoomAccess(db, ana, 'document_a', household)
  })

  it('repoints the registration and keeps the room', async () => {
    await moveDocument(db, ana, 'document_a', work)
    expect(await locateDocument(db, ana, 'document_a')).toBe(work)
    expect(await roomsToDelete(db, ana, household)).toEqual([])
  })

  it('hands access to the members of the new collection', async () => {
    await addMember(db, household, ben, 'editor')
    expect(await resolveRoomAccess(db, ben, 'document_a', null)).not.toBeNull()
    await moveDocument(db, ana, 'document_a', work)
    expect(await resolveRoomAccess(db, ben, 'document_a', null)).toBeNull()
    // Naming the old collection again does not bring the document back to it.
    expect(await resolveRoomAccess(db, ben, 'document_a', household)).toBeNull()
  })

  it('needs write access at both ends', async () => {
    await addMember(db, household, ben, 'reader')
    const bens = (await listCollections(db, ben))[0]!.id
    expect(await status(moveDocument(db, ben, 'document_a', bens))).toBe(403)
    const cy = await addUser(db, 'cy')
    await addMember(db, household, cy, 'editor')
    await addMember(db, work, cy, 'reader')
    expect(await status(moveDocument(db, cy, 'document_a', work))).toBe(403)
    expect(await locateDocument(db, ana, 'document_a')).toBe(household)
  })

  it('answers the same for a document or a collection the account cannot see', async () => {
    const bens = (await listCollections(db, ben))[0]!.id
    expect(await status(moveDocument(db, ben, 'document_a', bens))).toBe(404)
    expect(await status(moveDocument(db, ana, 'document_a', bens))).toBe(404)
    expect(await status(moveDocument(db, ana, 'document_missing', work))).toBe(404)
    expect(await status(moveDocument(db, ana, listRoomOf(household), work))).toBe(404)
  })
})

describe('sidebar order', () => {
  const names = async (userId: string) => (await listCollections(db, userId)).map((collection) => collection.name)

  it('lists collections in the order the member chose, with Private always first', async () => {
    const trips = await createCollection(db, ana, 'Trips')
    const house = await createCollection(db, ana, 'House')
    const personal = (await listCollections(db, ana)).find((collection) => collection.personal)!
    await orderCollections(db, ana, { [house.id]: 'A', [trips.id]: 'B', [personal.id]: 'Z' })
    expect(await names(ana)).toEqual(['Private', 'House', 'Trips'])
  })

  it('puts a collection the member has not placed after the placed ones', async () => {
    const trips = await createCollection(db, ana, 'Trips')
    await createCollection(db, ana, 'House')
    const work = await createCollection(db, ana, 'Work')
    await orderCollections(db, ana, { [work.id]: 'A', [trips.id]: 'B' })
    expect(await names(ana)).toEqual(['Private', 'Work', 'Trips', 'House'])
  })

  it("leaves another member's list alone", async () => {
    const trips = await createCollection(db, ana, 'Trips')
    const house = await createCollection(db, ana, 'House')
    await addMember(db, trips.id, ben, 'editor')
    await addMember(db, house.id, ben, 'editor')
    const before = await names(ben)
    await orderCollections(db, ana, { [house.id]: 'A', [trips.id]: 'B' })
    await orderCollections(db, ana, { [house.id]: 'B', [trips.id]: 'A' })
    expect(await names(ben)).toEqual(before)
  })

  it('skips a collection the caller is not in', async () => {
    const trips = await createCollection(db, ana, 'Trips')
    await orderCollections(db, ben, { [trips.id]: 'A' })
    expect((await listCollections(db, ana)).find((collection) => collection.id === trips.id)?.order).toBeNull()
  })

  it('refuses anything that is not a map of order keys', async () => {
    const trips = await createCollection(db, ana, 'Trips')
    expect(await status(orderCollections(db, ana, { [trips.id]: 'not a key!' }))).toBe(400)
    expect(await status(orderCollections(db, ana, [trips.id]))).toBe(400)
    expect(await status(orderCollections(db, ana, undefined))).toBe(400)
  })
})
