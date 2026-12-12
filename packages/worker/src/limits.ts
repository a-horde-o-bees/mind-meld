import { DOCUMENT_BACKSTOP, DOCUMENT_LIMIT } from '@mind-meld/document/collab/fullness'

/**
 * The numbers that bound what one account, collection, address or network can
 * cost, and the counter behind the rate limits. Free of Worker-runtime imports
 * beyond the D1 types, so it runs against a real SQLite database in tests.
 */

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const MB = 1024 * 1024

export const CAPS = {
  /** Collections one account may edit, its Private one not counted. It may read any number. */
  editedCollectionsPerAccount: 10,
  /** Stored size of every document in one collection, the Private one included, added together. */
  storageBytesPerCollection: 100 * MB,
  /** Documents one collection may hold. Named only in the message that refuses one more. */
  documentsPerCollection: 1000,
  /** What one document's contents may take, encoded: past it a document takes only removals. */
  documentBytes: DOCUMENT_LIMIT,
  /** How far past that a room lets a document grow while it takes changes from devices that were apart. */
  documentBackstopBytes: DOCUMENT_BACKSTOP,
} as const

/**
 * Why a room takes no changes but removals, or none of one copy's, in the
 * words a person and an agent are both given. A collection's is also why the
 * channel refuses everything else while it is full.
 */
export const NOT_TAKING = {
  document: `This document holds far more than ${CAPS.documentBytes / MB} MB, the most one document can, so only removals from it are saved. Remove something from it to save changes again.`,
  collection: `This document’s collection is full: it stores more than ${CAPS.storageBytesPerCollection / MB} MB, the most a collection can, so only removals are saved. Free some of the collection’s storage to add to it again.`,
  change: `A change made here would take this document far past ${CAPS.documentBytes / MB} MB, the most one document can hold, so it is not saved. Remove what was added here to save changes again.`,
} as const

export type NotTaking = keyof typeof NOT_TAKING

export interface Rate {
  max: number
  windowMs: number
}

export const RATES = {
  signUp: { ip: { max: 5, windowMs: HOUR }, email: { max: 3, windowMs: HOUR } },
  passwordReset: { ip: { max: 5, windowMs: HOUR }, email: { max: 3, windowMs: HOUR } },
  signIn: { ip: { max: 20, windowMs: 15 * MINUTE }, email: { max: 10, windowMs: 15 * MINUTE } },
  /** Each attempt is a guess at the current password by whoever holds the session. */
  changePassword: { ip: { max: 10, windowMs: 15 * MINUTE } },
  /** Agent apps introducing themselves, which needs no account and stores a row each time. */
  registerApp: { ip: { max: 20, windowMs: HOUR } },
  /** Every person invited is sent an email, so this is what one account can make the app send. */
  invite: { max: 20, windowMs: DAY },
} as const

/**
 * Count one attempt against `key` and say whether it is within the rate. The
 * window is fixed: it opens at the first attempt and the count starts again
 * once it has passed. One statement, so two attempts at once are both counted.
 */
export async function withinRate(db: D1Database, key: string, rate: Rate, now = Date.now()): Promise<boolean> {
  const row = await db
    .prepare(
      `insert into "rate_limit" ("key", "count", "resetAt") values (?, 1, ?)
       on conflict ("key") do update set
         "count" = case when "resetAt" <= ? then 1 else "count" + 1 end,
         "resetAt" = case when "resetAt" <= ? then excluded."resetAt" else "resetAt" end
       returning "count"`,
    )
    .bind(key, now + rate.windowMs, now, now)
    .first<{ count: number }>()
  // Nothing else removes a counter whose window has passed.
  await db.prepare(`delete from "rate_limit" where "resetAt" <= ?`).bind(now).run()
  return (row?.count ?? 1) <= rate.max
}

/** Bytes stored in each collection an account is in, by collection id; one storing nothing is left out. */
export async function storageOfCollections(db: D1Database, userId: string): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(
      `select d."collectionId", sum(d."bytes") as "bytes" from "document" d
       join "collection_member" m on m."collectionId" = d."collectionId" and m."userId" = ?
       group by d."collectionId"`,
    )
    .bind(userId)
    .all<{ collectionId: string; bytes: number }>()
  return new Map(results.map((row) => [row.collectionId, row.bytes]))
}

/** Record a document's saved size, which counts against the collection it is in. */
export async function recordDocumentBytes(db: D1Database, room: string, bytes: number): Promise<void> {
  await db.prepare(`update "document" set "bytes" = ? where "room" = ?`).bind(bytes, room).run()
}

/**
 * Whether the collection a document is in stores more than it may. A room no
 * collection lists as a document, such as a collection's index, is never
 * closed by this: deleting documents from a full collection goes through it.
 */
export async function collectionOverStorage(db: D1Database, room: string): Promise<boolean> {
  const row = await db
    .prepare(
      `select coalesce(sum(o."bytes"), 0) > ? as "over" from "document" d
       join "document" o on o."collectionId" = d."collectionId"
       where d."room" = ?`,
    )
    .bind(CAPS.storageBytesPerCollection, room)
    .first<{ over: number }>()
  return Boolean(row?.over)
}

/** Whether a collection stores more than it may. */
export async function collectionStoresTooMuch(db: D1Database, collectionId: string): Promise<boolean> {
  const row = await db
    .prepare(`select coalesce(sum("bytes"), 0) > ? as "over" from "document" where "collectionId" = ?`)
    .bind(CAPS.storageBytesPerCollection, collectionId)
    .first<{ over: number }>()
  return Boolean(row?.over)
}
