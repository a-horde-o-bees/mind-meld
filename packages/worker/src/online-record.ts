import type { OnlineChangeRecordInvite, OnlineChangeRecordCollection, OnlineChangeRecord, OnlineChangeRecordPage, Role } from '@mind-meld/core/collab/online'
import { CollectionError, membership } from './collections'
import { namesOf } from './history-names'

/**
 * The record of the online changes made to a collection: each entry written
 * in the batch that makes its change, so neither is made without the other,
 * and read by any member. It is kept as long as the collection keeps its
 * documents' history, and nothing runs to discard what is older: a change
 * recorded deletes it, and a read never answers it.
 *
 * Kept free of Worker-runtime imports beyond the D1 types, so it runs against
 * a real SQLite database in tests.
 */

const DAY = 24 * 60 * 60 * 1000

/** Who the entries of a list are recorded as made by, and when: one instant for the whole list. */
export interface Writing {
  writer: string
  at: number
}

const INTO = `insert into "online_change" ("collectionId", "at", "writer", "op", "invite", "member", "held")`

/** An entry whose values are all known when its change is checked. */
export function entry(
  db: D1Database,
  collection: string,
  writing: Writing,
  op: string,
  what: { invite?: string; member?: string; held?: Record<string, unknown> } = {},
): D1PreparedStatement {
  return db
    .prepare(`${INTO} values (?, ?, ?, ?, ?, ?, ?)`)
    .bind(collection, writing.at, writing.writer, op, what.invite ?? null, what.member ?? null, JSON.stringify(what.held ?? {}))
}

/**
 * An entry whose values are read as the batch makes it, and which is written
 * only where `from` finds a row: `columns` are its invite, member and held,
 * in that order, and `binds` fill the placeholders of `columns` then `from`.
 */
export function entryFrom(db: D1Database, collection: string, writing: Writing, op: string, columns: string, from: string, binds: unknown[]): D1PreparedStatement {
  return db.prepare(`${INTO} select ?, ?, ?, ?, ${columns} ${from}`).bind(collection, writing.at, writing.writer, op, ...binds)
}

// Older than the collection keeps history, as of `at`. Made after the change, so a collection that now keeps less discards more.
const AGED = `"at" < ? - (select "historyDays" from "collection" where "id" = "online_change"."collectionId") * ${DAY}`

/** Delete what a collection's record holds from before what it keeps. */
export function pruned(db: D1Database, collection: string, at: number): D1PreparedStatement {
  return db.prepare(`delete from "online_change" where "collectionId" = ? and ${AGED}`).bind(collection, at)
}

/** The same, for every collection an account is a member of. */
export function prunedOfMember(db: D1Database, userId: string, at: number): D1PreparedStatement {
  return db
    .prepare(`delete from "online_change" where "collectionId" in (select "collectionId" from "collection_member" where "userId" = ?) and ${AGED}`)
    .bind(userId, at)
}

/**
 * An invite as it is sent, written before the invite and its sender are, so
 * it says whether the address was invited already. A sender who invited it
 * before changes nothing, and nothing is recorded. `id` is the id a new
 * invite is made with.
 */
export function inviteSent(db: D1Database, collection: string, writing: Writing, address: string, id: string, role: Role, sender: string): D1PreparedStatement {
  const invite = `(select "id" from "collection_invite" where "collectionId" = ? and "email" = ?)`
  const offered = `(select "role" from "collection_invite" where "collectionId" = ? and "email" = ?)`
  const sent = `exists (select 1 from "collection_inviter" where "collectionId" = ? and "email" = ?)`
  return entryFrom(
    db,
    collection,
    writing,
    'invite',
    `coalesce(${invite}, ?), null, case when ${sent} then json_object('role', coalesce(${offered}, ?), 'again', json('true')) else json_object('role', coalesce(${offered}, ?)) end`,
    `where not exists (select 1 from "collection_inviter" where "collectionId" = ? and "email" = ? and "userId" = ?)`,
    [collection, address, id, collection, address, collection, address, role, collection, address, role, collection, address, sender],
  )
}

/** A waiting invite withdrawn, written before it goes, and only where it was still there. */
export function inviteCancelled(db: D1Database, collection: string, writing: Writing, invite: string): D1PreparedStatement {
  return entryFrom(db, collection, writing, 'cancel_invite', `"id", null, json_object('role', "role")`, `from "collection_invite" where "collectionId" = ? and "id" = ?`, [collection, invite])
}

/** A member removed, or leaving, written before they go, and only where they were still a member. */
export function memberRemoved(db: D1Database, collection: string, writing: Writing, member: string): D1PreparedStatement {
  return entryFrom(db, collection, writing, 'remove_member', `null, "userId", json_object('role', "role")`, `from "collection_member" where "collectionId" = ? and "userId" = ?`, [collection, member])
}

export const PAGE_DEFAULT = 50
export const PAGE_MOST = 200

type Row = { id: number; at: number; writer: string; op: string; invite: string | null; member: string | null; held: string }
type Held = Record<string, unknown>

function pageSize(limit: unknown): number {
  return Math.min(Math.max(1, Math.trunc(typeof limit === 'number' && Number.isFinite(limit) ? limit : PAGE_DEFAULT)), PAGE_MOST)
}

const AMONG = `(select "value" from json_each(?))`

/**
 * A page of a collection's record, newest first, as one member reads it. An
 * invite reads as the member who joined by it once one has; until then as its
 * id, with its address only for a member who invited it while it waits, as the
 * members read gives it. A collection a move names is named only for a member
 * of it. Accounts are named as they are called today, by `names`.
 */
export async function readOnlineChanges(db: D1Database, userId: string, collection: string, query: { before?: unknown; limit?: unknown }): Promise<OnlineChangeRecordPage> {
  if (!(await membership(db, userId, collection))) throw new CollectionError(404, 'No such collection.')
  const limit = pageSize(query.limit)
  const before = typeof query.before === 'number' && Number.isSafeInteger(query.before) ? query.before : null
  const { results } = await db
    .prepare(
      `select "id", "at", "writer", "op", "invite", "member", "held" from "online_change"
       where "collectionId" = ? and not ${AGED} and (? is null or "id" < ?)
       order by "id" desc limit ?`,
    )
    .bind(collection, Date.now(), before, before, limit + 1)
    .all<Row>()
  const page = results.slice(0, limit)

  const invites = [...new Set(page.flatMap((row) => (row.invite === null ? [] : [row.invite])))]
  const moved = [...new Set(page.flatMap((row) => { const held = JSON.parse(row.held) as Held; return [held.to, held.from].filter((id): id is string => typeof id === 'string') }))]
  const [joins, addresses, collections] = await Promise.all([
    invites.length === 0
      ? { results: [] }
      : db
          .prepare(`select "invite", "member" from "online_change" where "collectionId" = ? and "op" = 'join' and "invite" in ${AMONG}`)
          .bind(collection, JSON.stringify(invites))
          .all<{ invite: string; member: string }>(),
    invites.length === 0
      ? { results: [] }
      : db
          .prepare(
            `select i."id", i."email" from "collection_invite" i
             where i."collectionId" = ? and i."id" in ${AMONG} and exists (
               select 1 from "collection_inviter" r where r."collectionId" = i."collectionId" and r."email" = i."email" and r."userId" = ?
             )`,
          )
          .bind(collection, JSON.stringify(invites), userId)
          .all<{ id: string; email: string }>(),
    moved.length === 0
      ? { results: [] }
      : db
          .prepare(`select c."id", c."name" from "collection" c join "collection_member" m on m."collectionId" = c."id" where m."userId" = ? and c."id" in ${AMONG}`)
          .bind(userId, JSON.stringify(moved))
          .all<{ id: string; name: string }>(),
  ])
  const joined = new Map(joins.results.map((row) => [row.invite, row.member]))
  const address = new Map(addresses.results.map((row) => [row.id, row.email]))
  const named = new Map(collections.results.map((row) => [row.id, row.name]))

  const invited = (invite: string): OnlineChangeRecordInvite => {
    const member = joined.get(invite)
    if (member !== undefined) return { member }
    const email = address.get(invite)
    return email === undefined ? { invite } : { invite, email }
  }
  const collectionOf = (id: string): OnlineChangeRecordCollection => (named.has(id) ? { id, name: named.get(id)! } : { id })

  const changes = page.map((row): OnlineChangeRecord => {
    const { to, from, ...held } = JSON.parse(row.held) as Held
    const answer = { id: row.id, at: row.at, writer: row.writer, op: row.op, ...held } as Record<string, unknown>
    if (row.invite !== null) answer.invited = invited(row.invite)
    else if (row.member !== null) answer.member = row.member
    if (typeof to === 'string') answer.to = collectionOf(to)
    if (typeof from === 'string') answer.from = collectionOf(from)
    return answer as OnlineChangeRecord
  })

  const accounts = changes.flatMap((change) => {
    const each = [change.writer]
    if ('member' in change) each.push(change.member)
    if ('invited' in change && 'member' in change.invited) each.push(change.invited.member)
    return each
  })
  return { changes, names: await namesOf(db, accounts), ...(results.length > limit ? { next: page[page.length - 1]!.id } : {}) }
}
