import { canWrite, CollectionError, membership } from './collections'
import { DEFAULT_RETENTION, RETENTION_MOST_DAYS, type Retention } from './history'
import { collectionOfIndexRoom } from './routing'

/**
 * How long history is kept, and who says. A collection's editors set it for
 * every document in the collection. Where none has, a document follows
 * the default of the account that created it, whose storage its history
 * counts against, and an account that has set none follows the app's.
 *
 * Kept free of Worker-runtime imports beyond the D1 types, so it runs against
 * a real SQLite database in tests.
 */

type Row = { detailDays: number | null; snapshotDays: number | null }

const stored = (row: Row | null): Retention | null =>
  row && row.detailDays !== null && row.snapshotDays !== null ? { detailDays: row.detailDays, snapshotDays: row.snapshotDays } : null

const OF_COLLECTION = `select "historyDetailDays" as "detailDays", "historySnapshotDays" as "snapshotDays" from "collection" where "id" = ?`
const OF_ACCOUNT = `select "detailDays", "snapshotDays" from "history_default" where "userId" = ?`

function clean(input: { detailDays?: unknown; snapshotDays?: unknown }): Retention {
  const days = (value: unknown): number => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > RETENTION_MOST_DAYS) {
      throw new CollectionError(400, `History is kept for a whole number of days, from 0 to ${RETENTION_MOST_DAYS}.`)
    }
    return value
  }
  return { detailDays: days(input.detailDays), snapshotDays: days(input.snapshotDays) }
}

/** How long a room keeps its history. */
export async function retentionOf(db: D1Database, room: string): Promise<Retention> {
  const indexOf = collectionOfIndexRoom(room)
  if (indexOf) return stored(await db.prepare(OF_COLLECTION).bind(indexOf).first<Row>()) ?? DEFAULT_RETENTION
  const row = await db
    .prepare(
      `select c."historyDetailDays" as "detailDays", c."historySnapshotDays" as "snapshotDays", d."createdBy" from "document" d
       join "collection" c on c."id" = d."collectionId" where d."room" = ?`,
    )
    .bind(room)
    .first<Row & { createdBy: string | null }>()
  if (!row) return DEFAULT_RETENTION
  return stored(row) ?? (row.createdBy ? stored(await db.prepare(OF_ACCOUNT).bind(row.createdBy).first<Row>()) : null) ?? DEFAULT_RETENTION
}

export interface AccountRetention {
  retention: Retention
  /** Whether the account has set its own, as opposed to following the app's. */
  custom: boolean
  recommended: Retention
}

export async function readAccountRetention(db: D1Database, userId: string): Promise<AccountRetention> {
  const own = stored(await db.prepare(OF_ACCOUNT).bind(userId).first<Row>())
  return { retention: own ?? DEFAULT_RETENTION, custom: own !== null, recommended: DEFAULT_RETENTION }
}

/** Set an account's default, or with null go back to the app's. */
export async function setAccountRetention(db: D1Database, userId: string, input: { detailDays?: unknown; snapshotDays?: unknown } | null): Promise<AccountRetention> {
  if (input === null) {
    await db.prepare(`delete from "history_default" where "userId" = ?`).bind(userId).run()
  } else {
    const { detailDays, snapshotDays } = clean(input)
    await db
      .prepare(
        `insert into "history_default" ("userId", "detailDays", "snapshotDays") values (?, ?, ?)
         on conflict ("userId") do update set "detailDays" = excluded."detailDays", "snapshotDays" = excluded."snapshotDays"`,
      )
      .bind(userId, detailDays, snapshotDays)
      .run()
  }
  return readAccountRetention(db, userId)
}

/** What a collection's editors set, for any member to see; null while its documents follow their creators' defaults. */
export async function readCollectionRetention(db: D1Database, userId: string, collectionId: string): Promise<Retention | null> {
  if (!(await membership(db, userId, collectionId))) throw new CollectionError(404, 'No such collection.')
  return stored(await db.prepare(OF_COLLECTION).bind(collectionId).first<Row>())
}

/**
 * Set how long a collection keeps the history of its documents, or with null
 * leave each to its creator's default again. Only an editor may: shortening it
 * discards history for everyone, and it cannot be brought back.
 */
export async function setCollectionRetention(
  db: D1Database,
  userId: string,
  collectionId: string,
  input: { detailDays?: unknown; snapshotDays?: unknown } | null,
): Promise<Retention | null> {
  const member = await membership(db, userId, collectionId)
  if (!member) throw new CollectionError(404, 'No such collection.')
  if (!canWrite(member.role)) throw new CollectionError(403, 'Only an editor can change how long history is kept.')
  const retention = input === null ? null : clean(input)
  await db
    .prepare(`update "collection" set "historyDetailDays" = ?, "historySnapshotDays" = ? where "id" = ?`)
    .bind(retention?.detailDays ?? null, retention?.snapshotDays ?? null, collectionId)
    .run()
  return retention
}
