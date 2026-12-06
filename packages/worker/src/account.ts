import { CollectionError } from './collections'
import { indexRoomOf } from './routing'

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

/** A display name as it is stored: trimmed, on one line, and null when that leaves nothing or too much. */
export function cleanAccountName(name: unknown): string | null {
  if (typeof name !== 'string') return null
  const clean = name.replace(/\s+/g, ' ').trim()
  return clean !== '' && clean.length <= NAME_MAX ? clean : null
}

export interface AccountFootprint {
  /** Every room whose storage goes with the account: the documents and indexes of the collections it alone is in. */
  rooms: string[]
  /** Collections that outlive the account, whose open sockets need re-checking. */
  staying: string[]
  /** Tokens Google issued for this account, to hand back. */
  googleTokens: string[]
}

const ALONE = `not exists (
  select 1 from "collection_member" o where o."collectionId" = m."collectionId" and o."userId" != m."userId"
)`

/** What deleting an account will remove and what it will leave, read before anything changes. */
export async function accountFootprint(db: D1Database, userId: string): Promise<AccountFootprint> {
  const [collections, documents, google] = await Promise.all([
    db
      .prepare(`select m."collectionId", ${ALONE} as "alone" from "collection_member" m where m."userId" = ?`)
      .bind(userId)
      .all<{ collectionId: string; alone: number }>(),
    db
      .prepare(
        `select d."room" from "document" d join "collection_member" m on m."collectionId" = d."collectionId"
         where m."userId" = ? and ${ALONE}`,
      )
      .bind(userId)
      .all<{ room: string }>(),
    db
      .prepare(`select "accessToken", "refreshToken" from "account" where "userId" = ? and "providerId" = 'google'`)
      .bind(userId)
      .all<{ accessToken: string | null; refreshToken: string | null }>(),
  ])
  const alone = collections.results.filter((row) => row.alone).map((row) => row.collectionId)
  return {
    rooms: [...documents.results.map((row) => row.room), ...alone.map(indexRoomOf)],
    staying: collections.results.filter((row) => !row.alone).map((row) => row.collectionId),
    // Revoking either token withdraws the whole grant, and the refresh token outlives the other.
    googleTokens: google.results.flatMap((row) => row.refreshToken ?? row.accessToken ?? []),
  }
}

/**
 * Delete an account and everything that is only its own. `confirmation` is the
 * account's address, typed by the person, so one stray request cannot do this.
 *
 * A collection nobody else is in goes with the account. A collection with
 * other members stays, with every document in it, because it is theirs too;
 * where the account was its only owner, the member with the highest role (the
 * longest-standing, among equals) becomes an owner so it is never left with
 * none. Sessions, sign-in identities, agent approvals and tokens go with the
 * user row, by the schema's cascades.
 */
export async function deleteAccount(db: D1Database, user: { id: string; email: string }, confirmation: unknown): Promise<void> {
  if (typeof confirmation !== 'string' || confirmation.trim().toLowerCase() !== user.email.toLowerCase()) {
    throw new CollectionError(400, 'Type the email address of this account to delete it.')
  }
  // One batch, so a collection is never seen between losing its owner and gaining the next.
  await db.batch([
    db
      .prepare(
        `update "collection_member" set "role" = 'owner' where rowid in (
           select (
             select o.rowid from "collection_member" o
             where o."collectionId" = m."collectionId" and o."userId" != m."userId"
             order by case o."role" when 'owner' then 0 when 'editor' then 1 else 2 end, o.rowid limit 1
           ) from "collection_member" m where m."userId" = ?
         )`,
      )
      .bind(user.id),
    db
      .prepare(
        `delete from "collection" where "id" in (
           select m."collectionId" from "collection_member" m where m."userId" = ? and ${ALONE}
         )`,
      )
      .bind(user.id),
    db.prepare(`delete from "user" where "id" = ?`).bind(user.id),
  ])
}
