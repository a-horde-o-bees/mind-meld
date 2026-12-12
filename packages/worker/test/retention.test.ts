import { beforeEach, describe, expect, it } from 'vitest'
import { CollectionError, createCollection, resolveRoomAccess } from '../src/collections'
import { DEFAULT_HISTORY_DAYS } from '../src/history'
import { readAccountRetention, readCollectionRetention, retentionOf, setAccountRetention, setCollectionRetention } from '../src/retention'
import { listRoomOf } from '../src/routing'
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

const WEEK = { days: 7 }
const YEAR = { days: 360 }

describe('how long a document keeps its history', () => {
  it('is 365 days until someone says otherwise', async () => {
    expect(DEFAULT_HISTORY_DAYS).toBe(365)
    await resolveRoomAccess(db, ana, 'document_a', shared)
    expect(await retentionOf(db, 'document_a')).toEqual(DEFAULT_HISTORY_DAYS)
    expect(await retentionOf(db, 'document_unlisted')).toEqual(DEFAULT_HISTORY_DAYS)
    expect(await retentionOf(db, listRoomOf(shared))).toEqual(DEFAULT_HISTORY_DAYS)
  })

  it('follows the default of the account that created it, and nobody else’s', async () => {
    await resolveRoomAccess(db, ana, 'document_a', shared)
    await resolveRoomAccess(db, ben, 'document_b', shared)
    await setAccountRetention(db, ben, WEEK)
    expect(await retentionOf(db, 'document_a')).toEqual(DEFAULT_HISTORY_DAYS)
    expect(await retentionOf(db, 'document_b')).toEqual(7)
  })

  it('follows what its collection’s editors set over any account’s default', async () => {
    await resolveRoomAccess(db, ben, 'document_b', shared)
    await setAccountRetention(db, ben, WEEK)
    await setCollectionRetention(db, ana, shared, YEAR)
    expect(await retentionOf(db, 'document_b')).toEqual(360)
    expect(await retentionOf(db, listRoomOf(shared))).toEqual(360)

    expect(await setCollectionRetention(db, ana, shared, null)).toBeNull()
    expect(await retentionOf(db, 'document_b')).toEqual(7)
  })
})

describe('an account’s default', () => {
  it('is the app’s recommended one until set, and again once reset', async () => {
    expect(await readAccountRetention(db, ana)).toEqual({ days: 365, custom: false, recommended: 365 })
    expect(await setAccountRetention(db, ana, WEEK)).toEqual({ days: 7, custom: true, recommended: 365 })
    expect(await setAccountRetention(db, ana, YEAR)).toMatchObject({ days: 360 })
    expect(await setAccountRetention(db, ana, null)).toEqual({ days: 365, custom: false, recommended: 365 })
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
    expect(await readCollectionRetention(db, cy, shared)).toEqual(7)
    expect(await status(setCollectionRetention(db, cy, shared, null))).toBe(403)
    await setCollectionRetention(db, ben, shared, null)
    expect(await readCollectionRetention(db, cy, shared)).toBeNull()

    const dee = await addUser(db, 'dee')
    expect(await status(readCollectionRetention(db, dee, shared))).toBe(404)
    expect(await status(setCollectionRetention(db, dee, shared, WEEK))).toBe(404)
  })

  it('are a whole number of days within the most allowed, for a collection and an account alike', async () => {
    for (const input of [{ days: -1 }, { days: 1.5 }, {}, { days: 3651 }, { days: '7' }, { days: null }]) {
      for (const attempt of [setCollectionRetention(db, ana, shared, input), setAccountRetention(db, ana, input)]) {
        await expect(attempt).rejects.toMatchObject({ status: 400, message: 'History is kept for a whole number of days, from 0 to 3650.' })
      }
    }
    expect(await readCollectionRetention(db, ana, shared)).toBeNull()
    expect((await readAccountRetention(db, ana)).custom).toBe(false)
  })

  it('reach from 0 to the most allowed', async () => {
    expect(await setCollectionRetention(db, ana, shared, { days: 0 })).toBe(0)
    expect(await setCollectionRetention(db, ana, shared, { days: 3650 })).toBe(3650)
    expect((await setAccountRetention(db, ana, { days: 0 })).days).toBe(0)
  })
})
