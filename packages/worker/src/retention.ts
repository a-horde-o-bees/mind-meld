import { canWrite, CollectionError, membership } from './collections'
import { DEFAULT_HISTORY_DAYS, RETENTION_MOST_DAYS } from './history'
import { collectionOfIndexRoom } from './routing'

/**
 * How many days of history are kept, and who says. A collection's editors set it for
 * every document in the collection. Where none has, a document follows
 * the default of the account that created it, whose storage its history
 * counts against, and an account that has set none follows the app's.
 *
 * Kept free of Worker-runtime imports beyond the D1 types, so it runs against
 * a real SQLite database in tests.
 */

type Row = { days: number | null }

const OF_COLLECTION = `select "historyDays" as "days" from "collection" where "id" = ?`
const OF_ACCOUNT = `select "days" from "history_default" where "userId" = ?`

function clean(input: { days?: unknown }): number {
  const { days } = input
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > RETENTION_MOST_DAYS) {
    throw new CollectionError(400, `History is kept for a whole number of days, from 0 to ${RETENTION_MOST_DAYS}.`)
  }
  return days
}

/** How many days a room keeps its history. */
export async function retentionOf(db: D1Database, room: string): Promise<number> {
  const indexOf = collectionOfIndexRoom(room)
  if (indexOf) return (await db.prepare(OF_COLLECTION).bind(indexOf).first<Row>())?.days ?? DEFAULT_HISTORY_DAYS
  const row = await db
    .prepare(
      `select c."historyDays" as "days", d."createdBy" from "document" d
       join "collection" c on c."id" = d."collectionId" where d."room" = ?`,
    )
    .bind(room)
    .first<Row & { createdBy: string | null }>()
  if (!row) return DEFAULT_HISTORY_DAYS
  return row.days ?? (row.createdBy ? (await db.prepare(OF_ACCOUNT).bind(row.createdBy).first<Row>())?.days : null) ?? DEFAULT_HISTORY_DAYS
}

export interface AccountRetention {
  days: number
  /** Whether the account has set its own, as opposed to following the app's. */
  custom: boolean
  recommended: number
}

export async function readAccountRetention(db: D1Database, userId: string): Promise<AccountRetention> {
  const own = (await db.prepare(OF_ACCOUNT).bind(userId).first<Row>())?.days ?? null
  return { days: own ?? DEFAULT_HISTORY_DAYS, custom: own !== null, recommended: DEFAULT_HISTORY_DAYS }
}

/** Set an account's default, or with null go back to the app's. */
export async function setAccountRetention(db: D1Database, userId: string, input: { days?: unknown } | null): Promise<AccountRetention> {
  if (input === null) {
    await db.prepare(`delete from "history_default" where "userId" = ?`).bind(userId).run()
  } else {
    const days = clean(input)
    await db
      .prepare(`insert into "history_default" ("userId", "days") values (?, ?) on conflict ("userId") do update set "days" = excluded."days"`)
      .bind(userId, days)
      .run()
  }
  return readAccountRetention(db, userId)
}

/** What a collection's editors set, for any member to see; null while its documents follow their creators' defaults. */
export async function readCollectionRetention(db: D1Database, userId: string, collectionId: string): Promise<number | null> {
  if (!(await membership(db, userId, collectionId))) throw new CollectionError(404, 'No such collection.')
  return (await db.prepare(OF_COLLECTION).bind(collectionId).first<Row>())?.days ?? null
}

/**
 * Set how many days a collection keeps the history of its documents, or with
 * null leave each to its creator's default again. Only an editor may:
 * shortening it discards history for everyone, and it cannot be brought back.
 */
export async function setCollectionRetention(
  db: D1Database,
  userId: string,
  collectionId: string,
  input: { days?: unknown } | null,
): Promise<number | null> {
  const member = await membership(db, userId, collectionId)
  if (!member) throw new CollectionError(404, 'No such collection.')
  if (!canWrite(member.role)) throw new CollectionError(403, 'Only an editor can change how long history is kept.')
  const days = input === null ? null : clean(input)
  await db.prepare(`update "collection" set "historyDays" = ? where "id" = ?`).bind(days, collectionId).run()
  return days
}
