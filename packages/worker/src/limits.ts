/**
 * The numbers that bound what one account, address or network can cost, and
 * the counter behind the rate limits. Free of Worker-runtime imports beyond
 * the D1 types, so it runs against a real SQLite database in tests.
 */

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const MB = 1024 * 1024

export const CAPS = {
  /** Collections one account may edit, its Private one not counted. It may read any number. */
  editedCollectionsPerAccount: 10,
  /** Stored size of every document one account created, added together. */
  storageBytesPerAccount: 100 * MB,
  /** Documents one account may have created, in every collection together. */
  documentsPerAccount: 1000,
  /**
   * What one room will hold. A room loads its whole document into memory and
   * encodes all of it on every save, so this is a ceiling on that work and not
   * an allowance: the account's storage is the limit people are meant to meet.
   */
  documentBytes: 10 * MB,
} as const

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

/**
 * Whether a document has outgrown what one room will hold, from the size last
 * saved and the sync bytes received since. Saves are debounced, so the second
 * test bounds what a burst can add before the next one measures the document
 * exactly.
 */
export function documentFull(savedBytes: number, receivedSinceSave: number): boolean {
  return savedBytes > CAPS.documentBytes || savedBytes + receivedSinceSave > 2 * CAPS.documentBytes
}

/** What an account has used of its caps: the documents it created and the bytes they store. */
export interface AccountUsage {
  bytes: number
  documents: number
}

export async function accountUsage(db: D1Database, userId: string): Promise<AccountUsage> {
  const row = await db
    .prepare(`select coalesce(sum("bytes"), 0) as "bytes", count(*) as "documents" from "document" where "createdBy" = ?`)
    .bind(userId)
    .first<AccountUsage>()
  return { bytes: row?.bytes ?? 0, documents: row?.documents ?? 0 }
}

/** Bytes stored by the documents an account created. */
export async function storageUsed(db: D1Database, userId: string): Promise<number> {
  return (await accountUsage(db, userId)).bytes
}

/** Record a document's saved size against whoever created it. */
export async function recordDocumentBytes(db: D1Database, room: string, bytes: number): Promise<void> {
  await db.prepare(`update "document" set "bytes" = ? where "room" = ?`).bind(bytes, room).run()
}

/**
 * Whether the account that created a document has stored more than it may.
 * A document nobody is recorded as creating counts against no one.
 */
export async function creatorOverStorage(db: D1Database, room: string): Promise<boolean> {
  const row = await db
    .prepare(`select "createdBy" from "document" where "room" = ?`)
    .bind(room)
    .first<{ createdBy: string | null }>()
  if (!row?.createdBy) return false
  return (await storageUsed(db, row.createdBy)) > CAPS.storageBytesPerAccount
}
