import { canWrite, CollectionError, membership, type Role } from './collections'
import { RATES, withinRate } from './limits'

/**
 * Who is in a collection, and how that changes. Kept beside `collections.ts`
 * under the same constraint: no Worker-runtime imports, so it runs against a
 * real SQLite database in tests.
 */

export interface Member {
  userId: string
  name: string
  email: string
  image: string | null
  role: Role
}

export interface Invite {
  email: string
  role: Role
}

const ROLES: readonly Role[] = ['editor', 'reader']
export const LAST_EDITOR = 'A collection keeps at least one editor. Leave it, or make someone else an editor first.'

function cleanRole(role: unknown): Role {
  if (typeof role !== 'string' || !ROLES.includes(role as Role)) {
    throw new CollectionError(400, 'A role is editor or reader.')
  }
  return role as Role
}

function cleanEmail(email: unknown): string {
  const cleaned = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (cleaned.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
    throw new CollectionError(400, 'That is not an email address.')
  }
  return cleaned
}

async function standing(db: D1Database, userId: string, collectionId: string) {
  const member = await membership(db, userId, collectionId)
  if (!member) throw new CollectionError(404, 'No such collection.')
  return member
}

async function editorOfShared(db: D1Database, userId: string, collectionId: string): Promise<void> {
  const member = await standing(db, userId, collectionId)
  if (member.personal) throw new CollectionError(403, 'The Private collection has no other members.')
  if (!canWrite(member.role)) throw new CollectionError(403, 'Only an editor can do that.')
}

export async function listPeople(
  db: D1Database,
  userId: string,
  collectionId: string,
): Promise<{ members: Member[]; invites: Invite[] }> {
  await standing(db, userId, collectionId)
  const [members, invites] = await Promise.all([
    db
      .prepare(
        `select u."id" as "userId", u."name", u."email", u."image", m."role" from "collection_member" m
         join "user" u on u."id" = m."userId" where m."collectionId" = ? order by u."name", u."id"`,
      )
      .bind(collectionId)
      .all<Member>(),
    db
      .prepare(`select "email", "role" from "collection_invite" where "collectionId" = ? order by "email"`)
      .bind(collectionId)
      .all<Invite>(),
  ])
  return { members: members.results, invites: invites.results }
}

/**
 * Add an address to a collection. An address with a confirmed account joins at
 * once; any other waits as an invitation until that address signs up and
 * confirms, so nobody gains access by registering someone else's address.
 */
export async function addPerson(
  db: D1Database,
  userId: string,
  collectionId: string,
  email: unknown,
  role: unknown,
): Promise<{ email: string; joined: boolean }> {
  const address = cleanEmail(email)
  const cleanedRole = cleanRole(role)
  await editorOfShared(db, userId, collectionId)
  if (!(await withinRate(db, `invite:user:${userId}`, RATES.invite))) {
    throw new CollectionError(429, `An account can add ${RATES.invite.max} people a day. Try again tomorrow.`)
  }

  const account = await db
    .prepare(`select "id" from "user" where lower("email") = ? and "emailVerified" = 1`)
    .bind(address)
    .first<{ id: string }>()

  if (!account) {
    await db
      .prepare(
        `insert into "collection_invite" ("collectionId", "email", "role", "createdAt") values (?, ?, ?, ?)
         on conflict ("collectionId", "email") do update set "role" = excluded."role"`,
      )
      .bind(collectionId, address, cleanedRole, Date.now())
      .run()
    return { email: address, joined: false }
  }

  const added = await db
    .prepare(`insert or ignore into "collection_member" ("collectionId", "userId", "role") values (?, ?, ?)`)
    .bind(collectionId, account.id, cleanedRole)
    .run()
  if (added.meta.changes === 0) throw new CollectionError(400, 'That person is already a member.')
  return { email: address, joined: true }
}

/** Turn every invitation waiting for this account's confirmed address into a membership. */
export async function claimInvites(db: D1Database, userId: string): Promise<void> {
  const confirmed = `select lower("email") from "user" where "id" = ? and "emailVerified" = 1`
  await db.batch([
    db
      .prepare(
        `insert or ignore into "collection_member" ("collectionId", "userId", "role")
         select "collectionId", ?, "role" from "collection_invite" where "email" = (${confirmed})`,
      )
      .bind(userId, userId),
    db.prepare(`delete from "collection_invite" where "email" = (${confirmed})`).bind(userId),
  ])
}

export async function cancelInvite(
  db: D1Database,
  userId: string,
  collectionId: string,
  email: string,
): Promise<void> {
  await editorOfShared(db, userId, collectionId)
  await db
    .prepare(`delete from "collection_invite" where "collectionId" = ? and "email" = ?`)
    .bind(collectionId, email.trim().toLowerCase())
    .run()
}

// Each guard below lives inside the one statement that makes the change. Two
// editors leaving or demoting each other at the same moment would both pass a
// check made in a separate query, and leave the collection with no editor.
const ANOTHER_EDITOR = `(select count(*) from "collection_member" where "collectionId" = ? and "role" = 'editor') > 1`

export async function setRole(
  db: D1Database,
  userId: string,
  collectionId: string,
  targetUserId: string,
  role: unknown,
): Promise<void> {
  const cleanedRole = cleanRole(role)
  await editorOfShared(db, userId, collectionId)
  if (!(await membership(db, targetUserId, collectionId))) throw new CollectionError(404, 'No such member.')

  const changed = await db
    .prepare(
      `update "collection_member" set "role" = ? where "collectionId" = ? and "userId" = ?
       and ("role" != 'editor' or ? = 'editor' or ${ANOTHER_EDITOR})`,
    )
    .bind(cleanedRole, collectionId, targetUserId, cleanedRole, collectionId)
    .run()
  if (changed.meta.changes === 0) throw new CollectionError(400, LAST_EDITOR)
}

/**
 * Remove a member. An editor can remove anyone; anyone can remove themselves.
 * The last editor leaving changes nothing here and is answered 'last editor':
 * their leaving deletes the collection, which is `deleteCollection`'s to do.
 */
export async function removeMember(
  db: D1Database,
  userId: string,
  collectionId: string,
  targetUserId: string,
): Promise<'removed' | 'last editor'> {
  const member = await standing(db, userId, collectionId)
  if (member.personal) throw new CollectionError(403, 'The Private collection cannot be left.')
  if (targetUserId !== userId && !canWrite(member.role)) {
    throw new CollectionError(403, 'Only an editor can remove someone else.')
  }
  if (!(await membership(db, targetUserId, collectionId))) throw new CollectionError(404, 'No such member.')

  const removed = await db
    .prepare(
      `delete from "collection_member" where "collectionId" = ? and "userId" = ?
       and ("role" != 'editor' or ${ANOTHER_EDITOR})`,
    )
    .bind(collectionId, targetUserId, collectionId)
    .run()
  if (removed.meta.changes > 0) return 'removed'
  if (targetUserId === userId) return 'last editor'
  throw new CollectionError(400, LAST_EDITOR)
}

/** Every room of a collection, index included, for re-checking open sockets. */
export async function roomsOf(db: D1Database, collectionId: string): Promise<string[]> {
  const { results } = await db
    .prepare(`select "room" from "document" where "collectionId" = ?`)
    .bind(collectionId)
    .all<{ room: string }>()
  return results.map((row) => row.room)
}

// An account hears that its collections changed through the index room of its
// personal collection: the one room every open copy of the app is connected
// to, whichever collections it is in.
const PERSONAL_ROOM = `select 'index_' || p."id" as "room" from "collection" p`

async function rooms(statement: D1PreparedStatement): Promise<string[]> {
  return (await statement.all<{ room: string }>()).results.map((row) => row.room)
}

/** The room through which one account hears that its collections changed. */
export function personalRoomOf(db: D1Database, userId: string): Promise<string[]> {
  return rooms(db.prepare(`${PERSONAL_ROOM} where p."personalOf" = ?`).bind(userId))
}

/** The same, for the confirmed account at an address. */
export function personalRoomOfAddress(db: D1Database, email: string): Promise<string[]> {
  return rooms(
    db
      .prepare(
        `${PERSONAL_ROOM} join "user" u on u."id" = p."personalOf"
         where lower(u."email") = ? and u."emailVerified" = 1`,
      )
      .bind(email.trim().toLowerCase()),
  )
}

/** The same, for every member of a collection. */
export function personalRoomsOfMembers(db: D1Database, collectionId: string): Promise<string[]> {
  return rooms(
    db
      .prepare(
        `${PERSONAL_ROOM} join "collection_member" m on m."userId" = p."personalOf" where m."collectionId" = ?`,
      )
      .bind(collectionId),
  )
}
