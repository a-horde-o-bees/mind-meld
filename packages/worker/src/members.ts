import {
  canWrite,
  CollectionError,
  EDIT_LIMIT_JOINING,
  MAY_EDIT_ONE_MORE,
  membership,
  type Role,
} from './collections'
import { CAPS, RATES, withinRate } from './limits'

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

/** An invitation as the collection's members see it. */
export interface Invite {
  email: string
  role: Role
  /** Whether a confirmed account has the address, so the person can join now. */
  hasAccount: boolean
}

/** An invitation as the invited person sees it, before they can see anything else of the collection. */
export interface Invitation {
  collectionId: string
  name: string
  role: Role
  /** The names of the editors who invited them, first inviter first. Empty for an invitation made before inviters were kept. */
  invitedBy: string[]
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

export async function listMembers(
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
      .prepare(
        `select i."email", i."role", exists (
           select 1 from "user" u where lower(u."email") = i."email" and u."emailVerified" = 1
         ) as "hasAccount" from "collection_invite" i where i."collectionId" = ? order by i."email"`,
      )
      .bind(collectionId)
      .all<Omit<Invite, 'hasAccount'> & { hasAccount: number }>(),
  ])
  return {
    members: members.results,
    invites: invites.results.map((invite) => ({ ...invite, hasAccount: invite.hasAccount === 1 })),
  }
}

/**
 * Invite an address to a collection. Nobody is put in a collection: the
 * person joins or declines, and until then the invitation waits, whether or
 * not the address has an account yet. An invitation waits for an address, not
 * an account, so nobody gains access by registering someone else's address:
 * only an account that has confirmed it sees the invitation. Every editor who
 * invites the address is named on the one invitation, which offers the role
 * last offered.
 */
export async function addPerson(
  db: D1Database,
  userId: string,
  collectionId: string,
  email: unknown,
  role: unknown,
): Promise<{ email: string; role: Role; hasAccount: boolean }> {
  const address = cleanEmail(email)
  const cleanedRole = cleanRole(role)
  await editorOfShared(db, userId, collectionId)
  if (!(await withinRate(db, `invite:user:${userId}`, RATES.invite))) {
    throw new CollectionError(429, `An account can invite ${RATES.invite.max} people a day. Try again tomorrow.`)
  }

  const member = await db
    .prepare(
      `select 1 from "collection_member" m join "user" u on u."id" = m."userId"
       where m."collectionId" = ? and lower(u."email") = ?`,
    )
    .bind(collectionId, address)
    .first()
  if (member) throw new CollectionError(400, 'That person is already a member.')

  const now = Date.now()
  await db.batch([
    db
      .prepare(
        `insert into "collection_invite" ("collectionId", "email", "role", "createdAt") values (?, ?, ?, ?)
         on conflict ("collectionId", "email") do update set "role" = excluded."role"`,
      )
      .bind(collectionId, address, cleanedRole, now),
    db
      .prepare(
        `insert or ignore into "collection_inviter" ("collectionId", "email", "userId", "invitedAt") values (?, ?, ?, ?)`,
      )
      .bind(collectionId, address, userId, now),
  ])
  const account = await db
    .prepare(`select 1 from "user" where lower("email") = ? and "emailVerified" = 1`)
    .bind(address)
    .first()
  return { email: address, role: cleanedRole, hasAccount: account !== null }
}

// The address an account has confirmed, which is the address its invitations wait for.
const CONFIRMED = `(select lower("email") from "user" where "id" = ? and "emailVerified" = 1)`

/** The invitations waiting for this account's confirmed address, oldest first. */
export async function listInvitations(db: D1Database, userId: string): Promise<Invitation[]> {
  const [invitations, inviters] = await Promise.all([
    db
      .prepare(
        `select i."collectionId", c."name", i."role" from "collection_invite" i
         join "collection" c on c."id" = i."collectionId"
         where i."email" = ${CONFIRMED} and not exists (
           select 1 from "collection_member" m where m."collectionId" = i."collectionId" and m."userId" = ?
         )
         order by i."createdAt", i."collectionId"`,
      )
      .bind(userId, userId)
      .all<Omit<Invitation, 'invitedBy'>>(),
    db
      .prepare(
        `select r."collectionId", u."name" from "collection_inviter" r join "user" u on u."id" = r."userId"
         where r."email" = ${CONFIRMED} order by r."invitedAt", u."name"`,
      )
      .bind(userId)
      .all<{ collectionId: string; name: string }>(),
  ])
  return invitations.results.map((invitation) => ({
    ...invitation,
    invitedBy: inviters.results.filter((row) => row.collectionId === invitation.collectionId).map((row) => row.name),
  }))
}

async function invitationFor(db: D1Database, userId: string, collectionId: string): Promise<{ role: Role } | null> {
  return db
    .prepare(`select "role" from "collection_invite" where "collectionId" = ? and "email" = ${CONFIRMED}`)
    .bind(collectionId, userId)
    .first<{ role: Role }>()
}

/**
 * Accept an invitation: become a member with the role it offers. An
 * invitation to edit is refused while the account edits as many collections
 * as it may, and keeps waiting.
 */
export async function joinCollection(db: D1Database, userId: string, collectionId: string): Promise<void> {
  if (!(await invitationFor(db, userId, collectionId))) {
    if (await membership(db, userId, collectionId)) return
    throw new CollectionError(404, 'No such invitation.')
  }
  await db.batch([
    db
      .prepare(
        `insert or ignore into "collection_member" ("collectionId", "userId", "role")
         select i."collectionId", ?, i."role" from "collection_invite" i
         where i."collectionId" = ? and i."email" = ${CONFIRMED} and (i."role" = 'reader' or ${MAY_EDIT_ONE_MORE})`,
      )
      .bind(userId, collectionId, userId, userId),
    db
      .prepare(
        `delete from "collection_invite" where "collectionId" = ? and "email" = ${CONFIRMED}
         and exists (select 1 from "collection_member" where "collectionId" = ? and "userId" = ?)`,
      )
      .bind(collectionId, userId, collectionId, userId),
  ])
  if (!(await membership(db, userId, collectionId))) throw new CollectionError(403, EDIT_LIMIT_JOINING)
}

/** Turn an invitation down. Only the invitation goes, so the person can be invited again. */
export async function declineInvitation(db: D1Database, userId: string, collectionId: string): Promise<void> {
  const declined = await db
    .prepare(`delete from "collection_invite" where "collectionId" = ? and "email" = ${CONFIRMED}`)
    .bind(collectionId, userId)
    .run()
  if (declined.meta.changes === 0) throw new CollectionError(404, 'No such invitation.')
}

export async function cancelInvite(
  db: D1Database,
  userId: string,
  collectionId: string,
  email: string,
): Promise<string> {
  await editorOfShared(db, userId, collectionId)
  const address = email.trim().toLowerCase()
  await db
    .prepare(`delete from "collection_invite" where "collectionId" = ? and "email" = ?`)
    .bind(collectionId, address)
    .run()
  return address
}

// Each guard below lives inside the one statement that makes the change. Two
// editors leaving or demoting each other at the same moment would both pass a
// check made in a separate query, and leave the collection with no editor;
// two collections making one person an editor at once would both pass the
// limit on what an account edits.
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
       and ("role" != 'editor' or ? = 'editor' or ${ANOTHER_EDITOR})
       and ("role" = 'editor' or ? != 'editor' or ${MAY_EDIT_ONE_MORE})`,
    )
    .bind(cleanedRole, collectionId, targetUserId, cleanedRole, collectionId, cleanedRole, targetUserId)
    .run()
  if (changed.meta.changes > 0) return
  if (cleanedRole !== 'editor') throw new CollectionError(400, LAST_EDITOR)
  const person = await db.prepare(`select "name" from "user" where "id" = ?`).bind(targetUserId).first<{ name: string }>()
  throw new CollectionError(
    403,
    `${person?.name ?? 'That person'} already edits ${CAPS.editedCollectionsPerAccount} collections, the most an account can. They can leave one, or stay a reader here.`,
  )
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
