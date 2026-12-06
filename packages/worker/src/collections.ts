import { CAPS } from './limits'
import { claimInvites } from './members'
import { collectionOfIndexRoom } from './routing'

/**
 * Collections: who belongs to each, and which collection every document is in.
 *
 * Kept free of Worker-runtime imports beyond the D1 types, so the rules that
 * decide who can reach a document run against a real SQLite database in tests.
 */

export type Role = 'owner' | 'editor' | 'reader'

export interface CollectionSummary {
  id: string
  name: string
  role: Role
  personal: boolean
  /** This member's own sidebar position for the collection; null until they place it. */
  order: string | null
}

export class CollectionError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 429,
    message: string,
  ) {
    super(message)
  }
}

const NAME_MAX = 80
const PERSONAL_NAME = 'Personal'

export function canWrite(role: Role): boolean {
  return role !== 'reader'
}

function cleanName(name: unknown): string {
  const cleaned = typeof name === 'string' ? name.trim() : ''
  if (cleaned === '' || cleaned.length > NAME_MAX) {
    throw new CollectionError(400, `A collection name is 1 to ${NAME_MAX} characters.`)
  }
  return cleaned
}

async function readCollections(db: D1Database, userId: string): Promise<CollectionSummary[]> {
  const { results } = await db
    .prepare(
      `select c."id", c."name", m."role", m."order", c."personalOf" from "collection_member" m
       join "collection" c on c."id" = m."collectionId"
       where m."userId" = ?
       order by c."personalOf" is null, m."order" is null, m."order", c."createdAt", c."id"`,
    )
    .bind(userId)
    .all<{ id: string; name: string; role: Role; order: string | null; personalOf: string | null }>()
  return results.map((row) => ({
    id: row.id,
    name: row.name,
    role: row.role,
    personal: row.personalOf !== null,
    order: row.order,
  }))
}

/**
 * Every collection the user belongs to, personal one first. Invitations
 * waiting for the account's address become memberships here, so an invited
 * person finds the collection the first time the app loads.
 *
 * The personal collection is created here rather than at signup, so accounts
 * that predate collections get one too.
 */
export async function listCollections(db: D1Database, userId: string): Promise<CollectionSummary[]> {
  await claimInvites(db, userId)
  const existing = await readCollections(db, userId)
  if (existing.some((collection) => collection.personal)) return existing

  // Two devices can list at once; the unique `personalOf` makes the second
  // insert a no-op, and the member row is derived from whichever one won.
  await db.batch([
    db
      .prepare(
        `insert into "collection" ("id", "name", "personalOf", "createdAt") values (?, ?, ?, ?)
         on conflict ("personalOf") do nothing`,
      )
      .bind(crypto.randomUUID(), PERSONAL_NAME, userId, Date.now()),
    db
      .prepare(
        `insert or ignore into "collection_member" ("collectionId", "userId", "role")
         select "id", ?, 'owner' from "collection" where "personalOf" = ?`,
      )
      .bind(userId, userId),
  ])
  return readCollections(db, userId)
}

export async function createCollection(
  db: D1Database,
  userId: string,
  name: unknown,
): Promise<CollectionSummary> {
  const cleaned = cleanName(name)
  const id = crypto.randomUUID()
  // The cap is part of the insert, so two requests at once cannot both pass
  // it. It counts what the account created, not what it owns: anyone can make
  // someone else an owner.
  await db.batch([
    db
      .prepare(
        `insert into "collection" ("id", "name", "personalOf", "createdAt", "createdBy")
         select ?, ?, null, ?, ? where (select count(*) from "collection" where "createdBy" = ?) < ?`,
      )
      .bind(id, cleaned, Date.now(), userId, userId, CAPS.collectionsPerAccount),
    db
      .prepare(
        `insert into "collection_member" ("collectionId", "userId", "role")
         select "id", ?, 'owner' from "collection" where "id" = ?`,
      )
      .bind(userId, id),
  ])
  if (!(await membership(db, userId, id))) {
    throw new CollectionError(
      403,
      `An account can create ${CAPS.collectionsPerAccount} collections. Delete one to make another.`,
    )
  }
  return { id, name: cleaned, role: 'owner', personal: false, order: null }
}

const ORDER_KEY = /^[0-9A-Za-z]{1,64}$/
const ORDERS_MAX = 500

/**
 * Record where the caller keeps collections in their own sidebar. The order
 * belongs to the member, not the collection, so nobody else's list moves.
 * A collection the caller is not in is skipped without saying so.
 */
export async function orderCollections(db: D1Database, userId: string, orders: unknown): Promise<void> {
  const entries = orders !== null && typeof orders === 'object' && !Array.isArray(orders) ? Object.entries(orders) : []
  if (
    entries.length === 0 ||
    entries.length > ORDERS_MAX ||
    !entries.every(([, key]) => typeof key === 'string' && ORDER_KEY.test(key))
  ) {
    throw new CollectionError(400, 'An order is a map of collection ids to order keys.')
  }
  await db.batch(
    entries.map(([collectionId, key]) =>
      db
        .prepare(`update "collection_member" set "order" = ? where "collectionId" = ? and "userId" = ?`)
        .bind(key, collectionId, userId),
    ),
  )
}

export async function membership(
  db: D1Database,
  userId: string,
  collectionId: string,
): Promise<{ role: Role; personal: boolean } | null> {
  const row = await db
    .prepare(
      `select m."role", c."personalOf" from "collection_member" m
       join "collection" c on c."id" = m."collectionId"
       where m."collectionId" = ? and m."userId" = ?`,
    )
    .bind(collectionId, userId)
    .first<{ role: Role; personalOf: string | null }>()
  return row ? { role: row.role, personal: row.personalOf !== null } : null
}

/**
 * The caller's standing in a collection they mean to manage. A collection the
 * caller is not in answers exactly like one that does not exist.
 */
async function owned(db: D1Database, userId: string, collectionId: string): Promise<{ personal: boolean }> {
  const member = await membership(db, userId, collectionId)
  if (!member) throw new CollectionError(404, 'No such collection.')
  if (member.role !== 'owner') throw new CollectionError(403, 'Only an owner can do that.')
  return member
}

async function ownedShared(db: D1Database, userId: string, collectionId: string): Promise<void> {
  const { personal } = await owned(db, userId, collectionId)
  if (personal) throw new CollectionError(403, 'A personal collection cannot be deleted.')
}

export async function renameCollection(
  db: D1Database,
  userId: string,
  collectionId: string,
  name: unknown,
): Promise<void> {
  const cleaned = cleanName(name)
  await owned(db, userId, collectionId)
  await db.prepare(`update "collection" set "name" = ? where "id" = ?`).bind(cleaned, collectionId).run()
}

/** The document rooms a collection holds, for an owner about to delete it. */
export async function roomsToDelete(db: D1Database, userId: string, collectionId: string): Promise<string[]> {
  await ownedShared(db, userId, collectionId)
  const { results } = await db
    .prepare(`select "room" from "document" where "collectionId" = ?`)
    .bind(collectionId)
    .all<{ room: string }>()
  return results.map((row) => row.room)
}

export async function deleteCollection(db: D1Database, userId: string, collectionId: string): Promise<void> {
  await ownedShared(db, userId, collectionId)
  await db.prepare(`delete from "collection" where "id" = ?`).bind(collectionId).run()
}

export interface RoomAccess {
  collectionId: string
  role: Role
}

async function documentAccess(
  db: D1Database,
  userId: string,
  room: string,
): Promise<{ collectionId: string; role: Role | null } | null> {
  return db
    .prepare(
      `select d."collectionId", m."role" from "document" d
       left join "collection_member" m on m."collectionId" = d."collectionId" and m."userId" = ?
       where d."room" = ?`,
    )
    .bind(userId, room)
    .first<{ collectionId: string; role: Role | null }>()
}

/**
 * What a user may do in a room, or null when they may not enter it.
 *
 * A document room nobody has registered belongs to no collection yet. The first
 * person to open it names the collection it was created in, and needs write
 * access there; that is how a document created offline reaches the server. Once
 * registered, the stored collection decides and the claim is ignored.
 */
export async function resolveRoomAccess(
  db: D1Database,
  userId: string,
  room: string,
  claimedCollectionId: string | null,
): Promise<RoomAccess | null> {
  const indexed = collectionOfIndexRoom(room)
  if (indexed !== null) {
    const member = await membership(db, userId, indexed)
    return member ? { collectionId: indexed, role: member.role } : null
  }

  let document = await documentAccess(db, userId, room)
  if (!document) {
    if (!claimedCollectionId) return null
    const member = await membership(db, userId, claimedCollectionId)
    if (!member || !canWrite(member.role)) return null
    await db
      .prepare(
        `insert or ignore into "document" ("room", "collectionId", "createdBy")
         select ?, ?, ? where (
           select coalesce(sum(max("bytes", ?)), 0) from "document" where "createdBy" = ?
         ) + ? <= ?`,
      )
      .bind(
        room,
        claimedCollectionId,
        userId,
        CAPS.documentFloorBytes,
        userId,
        CAPS.documentFloorBytes,
        CAPS.storageBytesPerAccount,
      )
      .run()
    // Read back rather than trust the insert: another collection's member may
    // have registered the same room a moment earlier, or the account may have
    // no storage left, which leaves the room unregistered and closed.
    document = await documentAccess(db, userId, room)
  }
  return document?.role ? { collectionId: document.collectionId, role: document.role } : null
}

/**
 * The collection a document is in, for someone who may open it. Everyone else
 * gets null whether the document is private or does not exist, so a link to a
 * document never reveals that it is there.
 */
export async function locateDocument(db: D1Database, userId: string, room: string): Promise<string | null> {
  if (collectionOfIndexRoom(room) !== null) return null
  const document = await documentAccess(db, userId, room)
  return document?.role ? document.collectionId : null
}

/** Remove a document's registration, for a member allowed to delete it. */
export async function unregisterDocument(db: D1Database, userId: string, room: string): Promise<void> {
  if (collectionOfIndexRoom(room) !== null) throw new CollectionError(404, 'No such document.')
  const document = await documentAccess(db, userId, room)
  if (!document?.role) throw new CollectionError(404, 'No such document.')
  if (!canWrite(document.role)) throw new CollectionError(403, 'Readers cannot delete documents.')
  await db.prepare(`delete from "document" where "room" = ?`).bind(room).run()
}

/**
 * Put a document in another collection, for someone who can write in both.
 * Only the registration changes: the room, its id and its content stay, so
 * links to the document keep working and offline edits still merge.
 */
export async function moveDocument(db: D1Database, userId: string, room: string, targetCollectionId: unknown): Promise<void> {
  if (collectionOfIndexRoom(room) !== null) throw new CollectionError(404, 'No such document.')
  if (typeof targetCollectionId !== 'string') throw new CollectionError(400, 'Name the collection to move it to.')
  const document = await documentAccess(db, userId, room)
  if (!document?.role) throw new CollectionError(404, 'No such document.')
  if (!canWrite(document.role)) throw new CollectionError(403, 'Readers cannot move documents.')
  const target = await membership(db, userId, targetCollectionId)
  if (!target) throw new CollectionError(404, 'No such collection.')
  if (!canWrite(target.role)) throw new CollectionError(403, 'You can only read that collection.')
  await db.prepare(`update "document" set "collectionId" = ? where "room" = ?`).bind(targetCollectionId, room).run()
}
