/**
 * The numbers that bound what one account, address or network can cost, and
 * the counter behind the rate limits. Free of Worker-runtime imports beyond
 * the D1 types, so it runs against a real SQLite database in tests.
 */

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export const CAPS = {
  /** Shared collections one account may have created. The personal one is extra. */
  collectionsPerAccount: 20,
  /** Documents one account may have created, across every collection. */
  documentsPerAccount: 200,
  /** Stored size of one document, as its encoded Yjs state. */
  documentBytes: 2 * 1024 * 1024,
} as const

export interface Rate {
  max: number
  windowMs: number
}

export const RATES = {
  signUp: { ip: { max: 5, windowMs: HOUR }, email: { max: 3, windowMs: HOUR } },
  passwordReset: { ip: { max: 5, windowMs: HOUR }, email: { max: 3, windowMs: HOUR } },
  signIn: { ip: { max: 20, windowMs: 15 * MINUTE }, email: { max: 10, windowMs: 15 * MINUTE } },
  /** Every person added sends an email, so this is what one account can make the app send. */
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
 * Whether a document has outgrown its cap, from the size last saved and the
 * sync bytes received since. Saves are debounced, so the second test bounds
 * what a burst can add before the next one measures the document exactly.
 */
export function documentFull(savedBytes: number, receivedSinceSave: number): boolean {
  return savedBytes > CAPS.documentBytes || savedBytes + receivedSinceSave > 2 * CAPS.documentBytes
}
