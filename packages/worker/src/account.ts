import { CollectionError } from './collections'
import { prunedOfMember } from './online-record'
import { listRoomOf } from './routing'

/**
 * What a person can do to their own account: see and revoke the agent apps
 * they approved, and delete the account. Kept free of Worker-runtime imports
 * beyond the D1 types, so it runs against a real SQLite database in tests.
 */

export interface AgentApp {
  clientId: string
  name: string | null
  /** The app's own site, as it registered it. */
  uri: string | null
  /** When the person approved it, as better-auth stored the date. */
  approvedAt: string | number | null
}

/** The agent apps this account has approved and not revoked, newest first. */
export async function listAgentApps(db: D1Database, userId: string): Promise<AgentApp[]> {
  const { results } = await db
    .prepare(
      `select k."clientId", c."name", c."uri", max(k."createdAt") as "approvedAt" from "oauthConsent" k
       join "oauthClient" c on c."clientId" = k."clientId"
       where k."userId" = ? group by k."clientId" order by "approvedAt" desc, k."clientId"`,
    )
    .bind(userId)
    .all<AgentApp>()
  return results
}

/**
 * Whether an app may still act as an account. An access token proves itself by
 * its signature until it expires, so the approval is what `/mcp` asks about on
 * every call: revoking it, or deleting the account, stops the app at once.
 */
export async function agentApproved(db: D1Database, userId: string, clientId: string): Promise<boolean> {
  const row = await db
    .prepare(`select 1 from "oauthConsent" where "userId" = ? and "clientId" = ? limit 1`)
    .bind(userId, clientId)
    .first()
  return row !== null
}

/** Withdraw an app's approval and every token it holds for this account. */
export async function revokeAgentApp(db: D1Database, userId: string, clientId: unknown): Promise<void> {
  if (typeof clientId !== 'string' || clientId === '') throw new CollectionError(400, 'Name the app to revoke.')
  const [, , consent] = await db.batch([
    // Access tokens first: each may name a refresh token about to go.
    db.prepare(`delete from "oauthAccessToken" where "userId" = ? and "clientId" = ?`).bind(userId, clientId),
    db.prepare(`delete from "oauthRefreshToken" where "userId" = ? and "clientId" = ?`).bind(userId, clientId),
    db.prepare(`delete from "oauthConsent" where "userId" = ? and "clientId" = ?`).bind(userId, clientId),
  ])
  if (consent!.meta.changes === 0) throw new CollectionError(404, 'No such app.')
}

export const NAME_MAX = 80
export const NAME_RULE = `A name is 1 to ${NAME_MAX} characters.`

/** Why an account with no name is refused everything but choosing one: the web API, documents and agents alike. */
export const NEEDS_NAME = 'This account needs a name. The person it belongs to chooses one by opening Mind Meld.'

/** Whether an account has a name. One without is asked for it before it can do anything else. */
export async function hasName(db: D1Database, userId: string): Promise<boolean> {
  const row = await db.prepare(`select "name" from "user" where "id" = ?`).bind(userId).first<{ name: string }>()
  return row !== null && row.name.trim() !== ''
}

/** A display name as it is stored: trimmed, on one line, and null when that leaves nothing or too much. */
export function cleanAccountName(name: unknown): string | null {
  if (typeof name !== 'string') return null
  const clean = name.replace(/\s+/g, ' ').trim()
  return clean !== '' && clean.length <= NAME_MAX ? clean : null
}

export interface AccountFootprint {
  /** Every room whose storage goes with the account: the documents and lists of the collections it is the last editor of. */
  rooms: string[]
  /** Collections that outlive the account, whose open sockets need re-checking. */
  staying: string[]
  /** The rooms through which the other members of the collections that go hear that they went. */
  told: string[]
  /** Tokens Google issued for this account, to hand back. */
  googleTokens: string[]
}

// No member but this one is an editor, so the collection goes when it leaves,
// as it does when its last editor leaves by hand.
const LAST_EDITOR = `not exists (
  select 1 from "collection_member" o
  where o."collectionId" = m."collectionId" and o."userId" != m."userId" and o."role" = 'editor'
)`

/** What deleting an account will remove and what it will leave, read before anything changes. */
export async function accountFootprint(db: D1Database, userId: string): Promise<AccountFootprint> {
  const [collections, documents, others, google] = await Promise.all([
    db
      .prepare(`select m."collectionId", ${LAST_EDITOR} as "last" from "collection_member" m where m."userId" = ?`)
      .bind(userId)
      .all<{ collectionId: string; last: number }>(),
    db
      .prepare(
        `select d."room" from "document" d join "collection_member" m on m."collectionId" = d."collectionId"
         where m."userId" = ? and ${LAST_EDITOR}`,
      )
      .bind(userId)
      .all<{ room: string }>(),
    db
      .prepare(
        `select distinct p."id" from "collection_member" m
         join "collection_member" r on r."collectionId" = m."collectionId" and r."userId" != m."userId"
         join "collection" p on p."personalOf" = r."userId"
         where m."userId" = ? and ${LAST_EDITOR}`,
      )
      .bind(userId)
      .all<{ id: string }>(),
    db
      .prepare(`select "accessToken", "refreshToken" from "account" where "userId" = ? and "providerId" = 'google'`)
      .bind(userId)
      .all<{ accessToken: string | null; refreshToken: string | null }>(),
  ])
  const going = collections.results.filter((row) => row.last).map((row) => row.collectionId)
  return {
    rooms: [...documents.results.map((row) => row.room), ...going.map(listRoomOf)],
    staying: collections.results.filter((row) => !row.last).map((row) => row.collectionId),
    told: others.results.map((row) => listRoomOf(row.id)),
    // Revoking either token withdraws the whole grant, and the refresh token outlives the other.
    googleTokens: google.results.flatMap((row) => row.refreshToken ?? row.accessToken ?? []),
  }
}

/**
 * Delete an account and everything that is only its own. `confirmation` is the
 * account's address, typed by the person, so one stray request cannot do this.
 *
 * The account leaves every collection it is in. A collection where it is the
 * last editor goes with it, with every document in it, whoever else can read
 * it; any other stays, because it is theirs too, and its record says they
 * left. Sessions, sign-in identities, agent approvals and tokens go with the
 * user row, by the schema's cascades.
 */
export async function deleteAccount(db: D1Database, user: { id: string; email: string }, confirmation: unknown): Promise<void> {
  if (typeof confirmation !== 'string' || confirmation.trim().toLowerCase() !== user.email.toLowerCase()) {
    throw new CollectionError(400, 'Type the email address of this account to delete it.')
  }
  const at = Date.now()
  await db.batch([
    db
      .prepare(
        `delete from "collection" where "id" in (
           select m."collectionId" from "collection_member" m where m."userId" = ? and ${LAST_EDITOR}
         )`,
      )
      .bind(user.id),
    db
      .prepare(
        `insert into "online_change" ("collectionId", "at", "writer", "op", "invite", "member", "held")
         select "collectionId", ?, "userId", 'remove_member', null, "userId", json_object('role', "role") from "collection_member" where "userId" = ?`,
      )
      .bind(at, user.id),
    prunedOfMember(db, user.id, at),
    db.prepare(`delete from "user" where "id" = ?`).bind(user.id),
  ])
}
