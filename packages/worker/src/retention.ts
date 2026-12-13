import { canWrite, carryOut, CollectionError, guarded, joined, membership, plan, type Plan } from './collections'
import { DEFAULT_HISTORY_DAYS, RETENTION_MOST_DAYS } from './history'
import { collectionOfListRoom } from './routing'

/**
 * How many days of history are kept, and who says. Every collection holds a
 * number, which its editors set for every document in it. An account's default
 * is only what a collection it creates starts with (`createCollection`,
 * `listCollections`); an account that has set none starts its collections at
 * the app's.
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

/** How many days a room keeps its history: its collection's number, or the app's for a room in no collection. */
export async function retentionOf(db: D1Database, room: string): Promise<number> {
  const indexOf = collectionOfListRoom(room)
  const row = indexOf
    ? await db.prepare(OF_COLLECTION).bind(indexOf).first<Row>()
    : await db
        .prepare(`select c."historyDays" as "days" from "document" d join "collection" c on c."id" = d."collectionId" where d."room" = ?`)
        .bind(room)
        .first<Row>()
  return row?.days ?? DEFAULT_HISTORY_DAYS
}

/** An account's default: the app's until it sets its own. */
export interface AccountRetention {
  days: number
}

export async function readAccountRetention(db: D1Database, userId: string): Promise<AccountRetention> {
  return { days: (await db.prepare(OF_ACCOUNT).bind(userId).first<Row>())?.days ?? DEFAULT_HISTORY_DAYS }
}

export async function setAccountRetention(db: D1Database, userId: string, input: { days?: unknown }): Promise<AccountRetention> {
  const days = clean(input)
  await db
    .prepare(`insert into "history_default" ("userId", "days") values (?, ?) on conflict ("userId") do update set "days" = excluded."days"`)
    .bind(userId, days)
    .run()
  return { days }
}

/** How many days a collection keeps the history of its documents, for any member to see. */
export async function readCollectionRetention(db: D1Database, userId: string, collectionId: string): Promise<number> {
  if (!(await membership(db, userId, collectionId))) throw new CollectionError(404, 'No such collection.')
  return (await db.prepare(OF_COLLECTION).bind(collectionId).first<{ days: number }>())!.days
}

/**
 * Set how many days a collection keeps the history of its documents. Only an
 * editor may: shortening it discards history for everyone, and it cannot be
 * brought back.
 */
export async function setCollectionRetention(db: D1Database, userId: string, collectionId: string, input: { days?: unknown; was?: unknown }): Promise<number> {
  const keep = await keeping(db, userId, collectionId, input)
  await carryOut(db, [keep])
  return keep.days
}

const daysOf = (days: number) => `${days} ${days === 1 ? 'day' : 'days'}`

/**
 * A new number of days checked and ready to set, with the number it replaces
 * as it was read. It is refused when it is made unless the collection still
 * keeps the number `input.was` says.
 */
export async function keeping(db: D1Database, userId: string, collectionId: string, input: { days?: unknown; was?: unknown }): Promise<Plan & { days: number; was: number }> {
  const member = await membership(db, userId, collectionId)
  if (!member) throw new CollectionError(404, 'No such collection.')
  if (!canWrite(member.role)) throw new CollectionError(403, 'Only an editor can change how long history is kept.')
  const days = clean(input)
  const was = (await db.prepare(OF_COLLECTION).bind(collectionId).first<{ days: number }>())!.days
  if (typeof input.was !== 'number') throw new CollectionError(400, `Say as was how many days this replaces: history is kept for ${daysOf(was)} here.`)
  return {
    ...joined(
      guarded(db, `(select "historyDays" from "collection" where "id" = ?) = ?`, [collectionId, input.was], async () => {
        const now = await db.prepare(OF_COLLECTION).bind(collectionId).first<{ days: number }>()
        return now ? new CollectionError(409, `History is now kept for ${daysOf(now.days)} here. Change it from that.`) : new CollectionError(404, 'No such collection.')
      }),
      plan([db.prepare(`update "collection" set "historyDays" = ? where "id" = ?`).bind(days, collectionId)]),
    ),
    days,
    was,
  }
}
