import { beforeEach, describe, expect, it } from 'vitest'
import { CollectionError, createCollection, resolveRoomAccess } from '../src/collections'
import { DEFAULT_RETENTION } from '../src/history'
import { readAccountRetention, readCollectionRetention, retentionOf, setAccountRetention, setCollectionRetention } from '../src/retention'
import { indexRoomOf } from '../src/routing'
import { addMember, addUser, migratedDatabase } from './d1'

let db: D1Database
let ana: string
let ben: string
let shared: string

beforeEach(async () => {
  db = migratedDatabase()
  ana = await addUser(db, 'ana')
  ben = await addUser(db, 'ben')
  shared = (await createCollection(db, ana, 'Household')).id
  await addMember(db, shared, ben, 'editor')
})

const status = (attempt: Promise<unknown>) =>
  attempt.then(
    () => null,
    (err: unknown) => (err instanceof CollectionError ? err.status : Promise.reject(err)),
  )

const WEEK = { detailDays: 7, snapshotDays: 0 }
const YEAR = { detailDays: 60, snapshotDays: 300 }

describe('how long a document keeps its history', () => {
  it('is the app’s default until someone says otherwise', async () => {
    await resolveRoomAccess(db, ana, 'doc_a', shared)
    expect(await retentionOf(db, 'doc_a')).toEqual(DEFAULT_RETENTION)
    expect(await retentionOf(db, 'doc_unlisted')).toEqual(DEFAULT_RETENTION)
    expect(await retentionOf(db, indexRoomOf(shared))).toEqual(DEFAULT_RETENTION)
  })

  it('follows the default of the account that created it, and nobody else’s', async () => {
    await resolveRoomAccess(db, ana, 'doc_a', shared)
    await resolveRoomAccess(db, ben, 'doc_b', shared)
    await setAccountRetention(db, ben, WEEK)
    expect(await retentionOf(db, 'doc_a')).toEqual(DEFAULT_RETENTION)
    expect(await retentionOf(db, 'doc_b')).toEqual(WEEK)
  })

  it('follows what its collection’s editors set over any account’s default', async () => {
    await resolveRoomAccess(db, ben, 'doc_b', shared)
    await setAccountRetention(db, ben, WEEK)
    await setCollectionRetention(db, ana, shared, YEAR)
    expect(await retentionOf(db, 'doc_b')).toEqual(YEAR)
    expect(await retentionOf(db, indexRoomOf(shared))).toEqual(YEAR)

    expect(await setCollectionRetention(db, ana, shared, null)).toBeNull()
    expect(await retentionOf(db, 'doc_b')).toEqual(WEEK)
  })
})

describe('an account’s default', () => {
  it('is the app’s recommended one until set, and again once reset', async () => {
    expect(await readAccountRetention(db, ana)).toEqual({ retention: DEFAULT_RETENTION, custom: false, recommended: DEFAULT_RETENTION })
    expect(await setAccountRetention(db, ana, WEEK)).toEqual({ retention: WEEK, custom: true, recommended: DEFAULT_RETENTION })
    expect(await setAccountRetention(db, ana, YEAR)).toMatchObject({ retention: YEAR })
    expect(await setAccountRetention(db, ana, null)).toEqual({ retention: DEFAULT_RETENTION, custom: false, recommended: DEFAULT_RETENTION })
  })

  it('goes with the account', async () => {
    await setAccountRetention(db, ben, WEEK)
    await db.prepare(`delete from "user" where "id" = ?`).bind(ben).run()
    expect(await db.prepare(`select count(*) as "rows" from "history_default"`).first()).toEqual({ rows: 0 })
  })
})

describe('a collection’s limits', () => {
  it('can be read by any member, and set and cleared by any editor and no reader', async () => {
    const cy = await addUser(db, 'cy')
    await addMember(db, shared, cy, 'reader')
    expect(await readCollectionRetention(db, cy, shared)).toBeNull()
    expect(await status(setCollectionRetention(db, cy, shared, WEEK))).toBe(403)
    expect(await status(setCollectionRetention(db, cy, shared, null))).toBe(403)

    await setCollectionRetention(db, ben, shared, WEEK)
    expect(await readCollectionRetention(db, cy, shared)).toEqual(WEEK)
    expect(await status(setCollectionRetention(db, cy, shared, null))).toBe(403)
    await setCollectionRetention(db, ben, shared, null)
    expect(await readCollectionRetention(db, cy, shared)).toBeNull()

    const dee = await addUser(db, 'dee')
    expect(await status(readCollectionRetention(db, dee, shared))).toBe(404)
    expect(await status(setCollectionRetention(db, dee, shared, WEEK))).toBe(404)
  })

  it('are a whole number of days within the most allowed, for a collection and an account alike', async () => {
    for (const input of [{ detailDays: -1, snapshotDays: 1 }, { detailDays: 1.5, snapshotDays: 1 }, { detailDays: 1 }, { detailDays: 1, snapshotDays: 100_000 }, { detailDays: '7', snapshotDays: 1 }]) {
      expect(await status(setCollectionRetention(db, ana, shared, input))).toBe(400)
      expect(await status(setAccountRetention(db, ana, input))).toBe(400)
    }
    expect(await readCollectionRetention(db, ana, shared)).toBeNull()
    expect((await readAccountRetention(db, ana)).custom).toBe(false)
  })
})
