import { LAST_EDITOR_LEAVING } from '@mind-meld/core/lib/delete-prompt'
import {
  canWrite,
  carryOut,
  CollectionError,
  EDIT_LIMIT_JOINING,
  guarded,
  joined,
  MAY_EDIT_ONE_MORE,
  membership,
  plan,
  type Plan,
  type Role,
} from './collections'
import { CAPS, RATES, withinRate } from './limits'
import { entryFrom, memberRemoved, pruned, type Writing } from './online-record'

/**
 * Who is in a collection, and how that changes. Kept beside `collections.ts`
 * under the same constraint: no Worker-runtime imports, so it runs against a
 * real SQLite database in tests.
 */

export interface Member {
  userId: string
  name: string
  /** Only on the member who reads it: nobody is shown another's address. */
  email?: string
  image: string | null
  role: Role
}

/** An invite as the collection's members see it. */
export interface Invite {
  id: string
  /** Only for a member who invited the address: nobody else is shown it. */
  email?: string
  role: Role
  /** The names of the members who invited the address, first inviter first. */
  invitedBy: string[]
}

/** An invite as the invited person sees it, before they can see anything else of the collection. */
export interface ReceivedInvite {
  collectionId: string
  name: string
  role: Role
  /** The names of the editors who invited them, first inviter first. Empty where every one of them has deleted their account. */
  invitedBy: string[]
}

const ROLES: readonly Role[] = ['editor', 'reader']
export const LAST_EDITOR = 'A collection keeps at least one editor. Leave it, or make another member an editor first.'

const isRole = (role: unknown): role is Role => typeof role === 'string' && ROLES.includes(role as Role)

/** A member's role in words: their name, or `you` for the account making the change, starting a sentence where `you` is "You". */
const roleSaid = (who: { name: string } | { you: string }, role: Role, now = '') =>
  `${'you' in who ? `${who.you} are` : `${who.name} is`} ${now}${role === 'editor' ? 'an editor' : 'a reader'} here`

function cleanRole(role: unknown): Role {
  if (!isRole(role)) {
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

/**
 * Who is in a collection and who is invited to it, as one member reads it.
 * An address is shown only to its own account, and a waiting invite's only to
 * the members who invited it. An inviter who has left the collection is no
 * longer one of its inviters here.
 */
export async function listMembers(
  db: D1Database,
  userId: string,
  collectionId: string,
): Promise<{ members: Member[]; invites: Invite[] }> {
  await standing(db, userId, collectionId)
  const [members, invites, inviters] = await Promise.all([
    db
      .prepare(
        `select u."id" as "userId", u."name", case when u."id" = ? then u."email" end as "email", u."image", m."role"
         from "collection_member" m join "user" u on u."id" = m."userId" where m."collectionId" = ? order by u."name", u."id"`,
      )
      .bind(userId, collectionId)
      .all<Omit<Member, 'email'> & { email: string | null }>(),
    db
      .prepare(
        `select i."id", case when exists (
           select 1 from "collection_inviter" r where r."collectionId" = i."collectionId" and r."email" = i."email" and r."userId" = ?
         ) then i."email" end as "email", i."role"
         from "collection_invite" i where i."collectionId" = ? order by i."createdAt", i."id"`,
      )
      .bind(userId, collectionId)
      .all<Omit<Invite, 'email' | 'invitedBy'> & { email: string | null }>(),
    db
      .prepare(
        `select i."id" as "invite", u."name" from "collection_inviter" r
         join "collection_invite" i on i."collectionId" = r."collectionId" and i."email" = r."email"
         join "collection_member" m on m."collectionId" = r."collectionId" and m."userId" = r."userId"
         join "user" u on u."id" = r."userId"
         where r."collectionId" = ? order by r."invitedAt", u."name"`,
      )
      .bind(collectionId)
      .all<{ invite: string; name: string }>(),
  ])
  return {
    members: members.results.map(({ email, ...member }) => (email === null ? member : { ...member, email })),
    invites: invites.results.map(({ email, ...invite }) => ({
      ...invite,
      ...(email === null ? {} : { email }),
      invitedBy: inviters.results.filter((row) => row.invite === invite.id).map((row) => row.name),
    })),
  }
}

/**
 * Invite an address to a collection. Nobody is put in a collection: the
 * person joins or declines, and until then the invite waits, whether or
 * not the address has an account yet. An invite waits for an address, not
 * an account, so nobody gains access by registering someone else's address:
 * only an account that has confirmed it sees the invite. Every editor who
 * invites the address is named on the one invite, which keeps offering the
 * role it was first made with: changing that is `changingInviteRole`'s, which
 * says the role it replaces. Inviting a member changes nothing, and is
 * answered as any other invite is, so typing an address never tells whose it
 * is.
 */
export async function addPerson(db: D1Database, userId: string, collectionId: string, email: unknown, role: unknown): Promise<void> {
  const invite = await inviting(db, userId, collectionId, email, role)
  await invite.counted()
  await carryOut(db, [invite])
}

/** An invite checked and ready to make. `counted` counts it against how many the inviter may make a day, refusing past that: done once it is to be made. */
export async function inviting(
  db: D1Database,
  userId: string,
  collectionId: string,
  email: unknown,
  role: unknown,
): Promise<Plan & { id: string; address: string; role: Role; member: boolean; counted: () => Promise<void> }> {
  const address = cleanEmail(email)
  const cleanedRole = cleanRole(role)
  await editorOfShared(db, userId, collectionId)

  const member = await db
    .prepare(
      `select 1 from "collection_member" m join "user" u on u."id" = m."userId"
       where m."collectionId" = ? and lower(u."email") = ?`,
    )
    .bind(collectionId, address)
    .first()

  const now = Date.now()
  const id = crypto.randomUUID()
  return {
    ...plan(member ? [] : [
      db
        .prepare(
          `insert into "collection_invite" ("id", "collectionId", "email", "role", "createdAt") values (?, ?, ?, ?, ?)
           on conflict ("collectionId", "email") do nothing`,
        )
        .bind(id, collectionId, address, cleanedRole, now),
      db
        .prepare(
          `insert or ignore into "collection_inviter" ("collectionId", "email", "userId", "invitedAt") values (?, ?, ?, ?)`,
        )
        .bind(collectionId, address, userId, now),
    ]),
    id,
    address,
    role: cleanedRole,
    member: member !== null,
    counted: async () => {
      if (!(await withinRate(db, `invite:user:${userId}`, RATES.invite))) {
        throw new CollectionError(429, `An account can invite ${RATES.invite.max} people a day. Try again tomorrow.`)
      }
    },
  }
}

/** Whether a confirmed account has the address, which only the notice sent to that address says. */
export async function hasAccount(db: D1Database, address: string): Promise<boolean> {
  return (await db.prepare(`select 1 from "user" where lower("email") = ? and "emailVerified" = 1`).bind(address).first()) !== null
}

// The address an account has confirmed, which is the address its invites wait for.
const CONFIRMED = `(select lower("email") from "user" where "id" = ? and "emailVerified" = 1)`

/** The invites waiting for this account's confirmed address, oldest first. */
export async function listReceivedInvites(db: D1Database, userId: string): Promise<ReceivedInvite[]> {
  const [invites, inviters] = await Promise.all([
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
      .all<Omit<ReceivedInvite, 'invitedBy'>>(),
    db
      .prepare(
        `select r."collectionId", u."name" from "collection_inviter" r join "user" u on u."id" = r."userId"
         where r."email" = ${CONFIRMED} order by r."invitedAt", u."name"`,
      )
      .bind(userId)
      .all<{ collectionId: string; name: string }>(),
  ])
  return invites.results.map((invite) => ({
    ...invite,
    invitedBy: inviters.results.filter((row) => row.collectionId === invite.collectionId).map((row) => row.name),
  }))
}

async function inviteFor(db: D1Database, userId: string, collectionId: string): Promise<{ role: Role } | null> {
  return db
    .prepare(`select "role" from "collection_invite" where "collectionId" = ? and "email" = ${CONFIRMED}`)
    .bind(collectionId, userId)
    .first<{ role: Role }>()
}

/**
 * Accept an invite: become a member with the role it offers. An
 * invite to edit is refused while the account edits as many collections
 * as it may, and keeps waiting. With `writing`, the collection's record says
 * who joined by which invite.
 */
export async function joinCollection(db: D1Database, userId: string, collectionId: string, writing?: Writing): Promise<void> {
  if (!(await inviteFor(db, userId, collectionId))) {
    if (await membership(db, userId, collectionId)) return
    throw new CollectionError(404, 'No such invite.')
  }
  await db.batch([
    db
      .prepare(
        `insert or ignore into "collection_member" ("collectionId", "userId", "role")
         select i."collectionId", ?, i."role" from "collection_invite" i
         where i."collectionId" = ? and i."email" = ${CONFIRMED} and (i."role" = 'reader' or ${MAY_EDIT_ONE_MORE})`,
      )
      .bind(userId, collectionId, userId, userId),
    ...(writing
      ? [
          entryFrom(
            db,
            collectionId,
            writing,
            'join',
            `i."id", m."userId", json_object('role', m."role")`,
            `from "collection_invite" i join "collection_member" m on m."collectionId" = i."collectionId" and m."userId" = ? where i."collectionId" = ? and i."email" = ${CONFIRMED}`,
            [userId, collectionId, userId],
          ),
          pruned(db, collectionId, writing.at),
        ]
      : []),
    db
      .prepare(
        `delete from "collection_invite" where "collectionId" = ? and "email" = ${CONFIRMED}
         and exists (select 1 from "collection_member" where "collectionId" = ? and "userId" = ?)`,
      )
      .bind(collectionId, userId, collectionId, userId),
  ])
  if (!(await membership(db, userId, collectionId))) throw new CollectionError(403, EDIT_LIMIT_JOINING)
}

/**
 * What `joinCollection` would refuse, found without joining: no invite, or an
 * invite to edit while the account edits as many collections as it may.
 */
export async function joining(db: D1Database, userId: string, collectionId: string): Promise<void> {
  const invite = await inviteFor(db, userId, collectionId)
  if (!invite) {
    if (await membership(db, userId, collectionId)) return
    throw new CollectionError(404, 'No such invite.')
  }
  if (invite.role === 'reader') return
  const may = await db.prepare(`select ${MAY_EDIT_ONE_MORE} as "may"`).bind(userId).first<{ may: number }>()
  if (may?.may !== 1) throw new CollectionError(403, EDIT_LIMIT_JOINING)
}

/** What `declineInvite` would refuse, found without declining. */
export async function declining(db: D1Database, userId: string, collectionId: string): Promise<void> {
  if (!(await inviteFor(db, userId, collectionId))) throw new CollectionError(404, 'No such invite.')
}

/** Turn an invite down. Only the invite goes, so the person can be invited again. With `writing`, the collection's record says which invite was declined. */
export async function declineInvite(db: D1Database, userId: string, collectionId: string, writing?: Writing): Promise<void> {
  const answers = await db.batch([
    ...(writing
      ? [
          entryFrom(db, collectionId, writing, 'decline', `"id", null, '{}'`, `from "collection_invite" where "collectionId" = ? and "email" = ${CONFIRMED}`, [collectionId, userId]),
          pruned(db, collectionId, writing.at),
        ]
      : []),
    db.prepare(`delete from "collection_invite" where "collectionId" = ? and "email" = ${CONFIRMED}`).bind(collectionId, userId),
  ])
  if (answers[answers.length - 1]!.meta.changes === 0) throw new CollectionError(404, 'No such invite.')
}

export async function cancelInvite(db: D1Database, userId: string, collectionId: string, invite: unknown): Promise<string> {
  const cancel = await cancelling(db, userId, collectionId, invite)
  await carryOut(db, [cancel])
  return cancel.address
}

/** A waiting invite of a collection, for one of its editors to act on by its id, which answers as missing wherever it is not one of this collection's. */
async function waitingInvite(db: D1Database, userId: string, collectionId: string, invite: unknown): Promise<{ id: string; address: string; role: Role }> {
  await editorOfShared(db, userId, collectionId)
  const found =
    typeof invite === 'string'
      ? await db
          .prepare(`select "id", "email" as "address", "role" from "collection_invite" where "collectionId" = ? and "id" = ?`)
          .bind(collectionId, invite)
          .first<{ id: string; address: string; role: Role }>()
      : null
  if (!found) throw new CollectionError(404, 'No such invite.')
  return found
}

/** Withdraw an invite: any editor can, whether or not they invited the address. */
export async function cancelling(db: D1Database, userId: string, collectionId: string, invite: unknown): Promise<Plan & { address: string }> {
  const found = await waitingInvite(db, userId, collectionId, invite)
  return { ...plan([db.prepare(`delete from "collection_invite" where "collectionId" = ? and "id" = ?`).bind(collectionId, found.id)]), address: found.address }
}

/**
 * Change the role an invite offers: any editor can, whether or not they
 * invited the address. Refused when it is made unless the invite still offers
 * `was`. Answers the role it offered as it was read.
 */
export async function changingInviteRole(
  db: D1Database,
  userId: string,
  collectionId: string,
  invite: unknown,
  role: unknown,
  was: unknown,
): Promise<Plan & { address: string; was: Role; role: Role }> {
  const cleanedRole = cleanRole(role)
  const found = await waitingInvite(db, userId, collectionId, invite)
  if (!isRole(was)) throw new CollectionError(400, `Say as was the role this replaces: that invite offers the ${found.role} role.`)
  return {
    ...joined(
      guarded(db, `(select "role" from "collection_invite" where "collectionId" = ? and "id" = ?) = ?`, [collectionId, found.id, was], async () => {
        const now = await db.prepare(`select "role" from "collection_invite" where "collectionId" = ? and "id" = ?`).bind(collectionId, found.id).first<{ role: Role }>()
        return now ? new CollectionError(409, `That invite now offers the ${now.role} role. Change it from that.`) : new CollectionError(404, 'No such invite.')
      }),
      plan([db.prepare(`update "collection_invite" set "role" = ? where "collectionId" = ? and "id" = ?`).bind(cleanedRole, collectionId, found.id)]),
    ),
    address: found.address,
    was: found.role,
    role: cleanedRole,
  }
}

// Each guard below is made with the change it guards. Two editors leaving or
// demoting each other at the same moment would both pass a check made in a
// separate query, and leave the collection with no editor; two collections
// making one person an editor at once would both pass the limit on what an
// account edits.
const ANOTHER_EDITOR = `(select count(*) from "collection_member" where "collectionId" = ? and "role" = 'editor') > 1`
const ROLE_NOW = `(select "role" from "collection_member" where "collectionId" = ? and "userId" = ?)`

export async function setRole(
  db: D1Database,
  userId: string,
  collectionId: string,
  targetUserId: string,
  role: unknown,
  was: unknown,
): Promise<void> {
  await carryOut(db, [await settingRole(db, userId, collectionId, targetUserId, role, was)])
}

/**
 * A change of a member's role checked and ready to make. When it is made,
 * the member having the role `was` says is checked first: the rules after it
 * are about the roles as they are, which a person who saw another is told of
 * before anything else.
 */
export async function settingRole(db: D1Database, userId: string, collectionId: string, targetUserId: unknown, role: unknown, was: unknown): Promise<Plan> {
  const cleanedRole = cleanRole(role)
  await editorOfShared(db, userId, collectionId)
  const target = typeof targetUserId === 'string' ? await membership(db, targetUserId, collectionId) : null
  if (!target) throw new CollectionError(404, 'No such member.')
  const self = targetUserId === userId
  const name = async () => (await db.prepare(`select "name" from "user" where "id" = ?`).bind(targetUserId).first<{ name: string }>())?.name ?? 'That person'
  if (!isRole(was)) throw new CollectionError(400, `Say as was the role this replaces: ${roleSaid(self ? { you: 'you' } : { name: await name() }, target.role)}.`)

  return joined(
    guarded(db, `${ROLE_NOW} = ?`, [collectionId, targetUserId, was], async () => {
      const now = await membership(db, targetUserId as string, collectionId)
      if (!now) return new CollectionError(404, 'No such member.')
      return new CollectionError(409, `${roleSaid(self ? { you: 'You' } : { name: await name() }, now.role, 'now ')}. Change ${self ? 'your' : 'their'} role from that.`)
    }),
    guarded(db, `${ROLE_NOW} != 'editor' or ? = 'editor' or ${ANOTHER_EDITOR}`, [collectionId, targetUserId, cleanedRole, collectionId], () => new CollectionError(400, LAST_EDITOR)),
    guarded(db, `${ROLE_NOW} = 'editor' or ? != 'editor' or ${MAY_EDIT_ONE_MORE}`, [collectionId, targetUserId, cleanedRole, targetUserId], async () => {
      const person = await db.prepare(`select "name" from "user" where "id" = ?`).bind(targetUserId).first<{ name: string }>()
      return new CollectionError(
        403,
        `${person?.name ?? 'That person'} already edits ${CAPS.editedCollectionsPerAccount} collections, the most an account can. They can leave one, or stay a reader here.`,
      )
    }),
    plan([db.prepare(`update "collection_member" set "role" = ? where "collectionId" = ? and "userId" = ?`).bind(cleanedRole, collectionId, targetUserId)]),
  )
}

/** The last editor leaving, which deletes the collection: refused here, for whoever carries out the leaving to delete it. */
export class LeavingLast extends CollectionError {
  constructor() {
    super(409, LAST_EDITOR_LEAVING)
  }
}

/**
 * Remove a member. An editor can remove anyone; anyone can remove themselves.
 * The last editor leaving changes nothing here and is answered 'last editor':
 * their leaving deletes the collection, which is `deleteCollection`'s to do.
 * With `writing`, the collection's record says who was removed.
 */
export async function removeMember(
  db: D1Database,
  userId: string,
  collectionId: string,
  targetUserId: string,
  writing?: Writing,
): Promise<'removed' | 'last editor'> {
  try {
    const recorded = writing ? plan([memberRemoved(db, collectionId, writing, targetUserId), pruned(db, collectionId, writing.at)]) : plan([])
    await carryOut(db, [joined(recorded, await removing(db, userId, collectionId, targetUserId))])
    return 'removed'
  } catch (err) {
    if (err instanceof LeavingLast) return 'last editor'
    throw err
  }
}

/** A removal checked and ready to make. The last editor leaving is refused with `LeavingLast` when it is made. */
export async function removing(db: D1Database, userId: string, collectionId: string, targetUserId: unknown): Promise<Plan> {
  const member = await standing(db, userId, collectionId)
  if (member.personal) throw new CollectionError(403, 'The Private collection cannot be left.')
  if (targetUserId !== userId && !canWrite(member.role)) {
    throw new CollectionError(403, 'Only an editor can remove another member.')
  }
  if (typeof targetUserId !== 'string' || !(await membership(db, targetUserId, collectionId))) throw new CollectionError(404, 'No such member.')

  return joined(
    guarded(db, `${ROLE_NOW} != 'editor' or ${ANOTHER_EDITOR}`, [collectionId, targetUserId, collectionId], () => (targetUserId === userId ? new LeavingLast() : new CollectionError(400, LAST_EDITOR))),
    plan([db.prepare(`delete from "collection_member" where "collectionId" = ? and "userId" = ?`).bind(collectionId, targetUserId)]),
  )
}

/** Whether the account is the only editor of a collection, so that its leaving deletes it. */
export async function lastEditor(db: D1Database, userId: string, collectionId: string): Promise<boolean> {
  const row = await db
    .prepare(`select ${ROLE_NOW} = 'editor' and not ${ANOTHER_EDITOR} as "last"`)
    .bind(collectionId, userId, collectionId)
    .first<{ last: number }>()
  return row?.last === 1
}

/** Every room of a collection, its list included, for re-checking open sockets. */
export async function roomsOf(db: D1Database, collectionId: string): Promise<string[]> {
  const { results } = await db
    .prepare(`select "room" from "document" where "collectionId" = ?`)
    .bind(collectionId)
    .all<{ room: string }>()
  return results.map((row) => row.room)
}

// An account hears that its collections changed through the list room of its
// personal collection: the one room every open copy of the app is connected
// to, whichever collections it is in.
const PERSONAL_ROOM = `select 'collection_' || p."id" as "room" from "collection" p`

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
