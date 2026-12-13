import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CollectionError, createCollection, listCollections, resolveRoomAccess } from '../src/collections'
import type { Env } from '../src/env'
import { DEFAULT_HISTORY_DAYS } from '../src/history'
import worker from '../src/index'
import { readAccountRetention, readCollectionRetention, retentionOf, setAccountRetention, setCollectionRetention } from '../src/retention'
import { listRoomOf } from '../src/routing'
import { addMember, addUser, migratedDatabase } from './d1'

const signedIn = vi.hoisted(() => ({ id: '' }))

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getSessionUser: async () => ({ id: signedIn.id, name: signedIn.id, email: `${signedIn.id}@example.com`, image: null }),
}))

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

const personalOf = async (userId: string) => (await listCollections(db, userId)).find((collection) => collection.personal)!.id

describe('how long a document keeps its history', () => {
  it('is 365 days until someone says otherwise', async () => {
    expect(DEFAULT_HISTORY_DAYS).toBe(365)
    await resolveRoomAccess(db, ana, 'document_a', shared)
    expect(await retentionOf(db, 'document_a')).toEqual(DEFAULT_HISTORY_DAYS)
    expect(await retentionOf(db, 'document_unlisted')).toEqual(DEFAULT_HISTORY_DAYS)
    expect(await retentionOf(db, listRoomOf(shared))).toEqual(DEFAULT_HISTORY_DAYS)
  })

  it('follows its collection’s number, whoever created it and whatever their default', async () => {
    await setAccountRetention(db, ben, WEEK)
    await resolveRoomAccess(db, ana, 'document_a', shared)
    await resolveRoomAccess(db, ben, 'document_b', shared)
    expect(await retentionOf(db, 'document_a')).toEqual(DEFAULT_HISTORY_DAYS)
    expect(await retentionOf(db, 'document_b')).toEqual(DEFAULT_HISTORY_DAYS)

    await setCollectionRetention(db, ana, shared, { ...YEAR, was: 365 })
    expect(await retentionOf(db, 'document_a')).toEqual(360)
    expect(await retentionOf(db, 'document_b')).toEqual(360)
    expect(await retentionOf(db, listRoomOf(shared))).toEqual(360)
  })
})

describe('a new collection', () => {
  it('starts with its creator’s default, or the app’s where they set none', async () => {
    await setAccountRetention(db, ben, WEEK)
    const bens = await createCollection(db, ben, 'Garden')
    const anas = await createCollection(db, ana, 'Work')
    expect(await readCollectionRetention(db, ben, bens.id)).toEqual(7)
    expect(await readCollectionRetention(db, ana, anas.id)).toEqual(DEFAULT_HISTORY_DAYS)
    expect(await readCollectionRetention(db, ana, shared)).toEqual(DEFAULT_HISTORY_DAYS)
  })

  it('is a personal one that starts the same way, when its account first lists its collections', async () => {
    await setAccountRetention(db, ben, WEEK)
    expect(await readCollectionRetention(db, ben, await personalOf(ben))).toEqual(7)
    expect(await readCollectionRetention(db, ana, await personalOf(ana))).toEqual(DEFAULT_HISTORY_DAYS)
  })

  it('keeps its number when its creator’s default changes afterwards, as do its documents', async () => {
    await setAccountRetention(db, ben, WEEK)
    const garden = (await createCollection(db, ben, 'Garden')).id
    const mine = await personalOf(ben)
    await resolveRoomAccess(db, ben, 'document_g', garden)
    await resolveRoomAccess(db, ben, 'document_m', mine)

    await setAccountRetention(db, ben, YEAR)
    for (const room of ['document_g', 'document_m', listRoomOf(garden), listRoomOf(mine)]) expect(await retentionOf(db, room)).toEqual(7)
    expect(await retentionOf(db, 'document_a')).toEqual(DEFAULT_HISTORY_DAYS)
  })
})

describe('an account’s default', () => {
  it('is the app’s until set, and then the number set, with nothing else said about it', async () => {
    expect(await readAccountRetention(db, ana)).toEqual({ days: 365 })
    expect(await setAccountRetention(db, ana, WEEK)).toEqual({ days: 7 })
    expect(await setAccountRetention(db, ana, YEAR)).toEqual({ days: 360 })
    expect(await readAccountRetention(db, ana)).toEqual({ days: 360 })
  })

  it('goes with the account', async () => {
    await setAccountRetention(db, ben, WEEK)
    await db.prepare(`delete from "user" where "id" = ?`).bind(ben).run()
    expect(await db.prepare(`select count(*) as "rows" from "history_default"`).first()).toEqual({ rows: 0 })
  })
})

describe('a collection’s limits', () => {
  it('can be read by any member, and set by any editor and no reader', async () => {
    const cy = await addUser(db, 'cy')
    await addMember(db, shared, cy, 'reader')
    expect(await readCollectionRetention(db, cy, shared)).toEqual(DEFAULT_HISTORY_DAYS)
    expect(await status(setCollectionRetention(db, cy, shared, { ...WEEK, was: 365 }))).toBe(403)

    await setCollectionRetention(db, ben, shared, { ...WEEK, was: 365 })
    expect(await readCollectionRetention(db, cy, shared)).toEqual(7)

    const dee = await addUser(db, 'dee')
    expect(await status(readCollectionRetention(db, dee, shared))).toBe(404)
    expect(await status(setCollectionRetention(db, dee, shared, { ...WEEK, was: 365 }))).toBe(404)
  })

  it('are a whole number of days within the most allowed, for a collection and an account alike', async () => {
    for (const input of [{ days: -1 }, { days: 1.5 }, {}, { days: 3651 }, { days: '7' }, { days: null }]) {
      for (const attempt of [setCollectionRetention(db, ana, shared, input), setAccountRetention(db, ana, input)]) {
        await expect(attempt).rejects.toMatchObject({ status: 400, message: 'History is kept for a whole number of days, from 0 to 3650.' })
      }
    }
    expect(await readCollectionRetention(db, ana, shared)).toEqual(DEFAULT_HISTORY_DAYS)
    expect(await db.prepare(`select count(*) as "rows" from "history_default"`).first()).toEqual({ rows: 0 })
  })

  it('reach from 0 to the most allowed', async () => {
    expect(await setCollectionRetention(db, ana, shared, { days: 0, was: 365 })).toBe(0)
    expect(await setCollectionRetention(db, ana, shared, { days: 3650, was: 0 })).toBe(3650)
    expect((await setAccountRetention(db, ana, { days: 0 })).days).toBe(0)
  })
})

describe('a collection’s number over HTTP', () => {
  const env = () => ({ DB: db, APP_URL: 'https://planner.example.com' }) as unknown as Env
  // Read and set through the collection's channel: a read, or a change accepted as the settings dialog accepts it, answered as the one change of its list did it.
  const ask = async (method: string, body?: unknown) => {
    const [path, init] =
      method === 'GET'
        ? ['reads?of=history_days', { method }]
        : method === 'PUT'
          ? ['changes', { method: 'POST', body: JSON.stringify({ changes: [{ op: 'keep_history', ...(body as object) }], confirm: true }) }]
          : ['changes', { method }]
    const response = await worker.fetch(new Request(`https://planner.example.com/api/collections/${shared}/${path}`, init), env(), { waitUntil: () => {} } as unknown as ExecutionContext)
    if (method !== 'PUT' || !response.ok) return response
    const { change: _change, op: _op, ...did } = ((await response.json()) as { done: { change: number; op: string }[] }).done[0]!
    return Response.json(did)
  }

  it('is read and set, and cannot be cleared', async () => {
    signedIn.id = ana
    expect(await (await ask('PUT', { ...WEEK, was: 365 })).json()).toEqual({ days: 7 })
    expect((await ask('DELETE')).status).toBe(405)
    expect(await (await ask('GET')).json()).toEqual({ days: 7 })
  })
})

describe('an account’s default over HTTP', () => {
  const env = () => ({ DB: db, APP_URL: 'https://planner.example.com' }) as unknown as Env
  const ask = (method: string, body?: unknown) =>
    worker.fetch(
      new Request('https://planner.example.com/api/account/history', { method, body: body ? JSON.stringify(body) : undefined }),
      env(),
      { waitUntil: () => {} } as unknown as ExecutionContext,
    )

  it('is read and set, and cannot be cleared back to the app’s', async () => {
    signedIn.id = ana
    expect(await (await ask('GET')).json()).toEqual({ days: 365 })
    expect(await (await ask('PUT', WEEK)).json()).toEqual({ days: 7 })
    expect((await ask('DELETE')).status).toBe(405)
    expect(await (await ask('GET')).json()).toEqual({ days: 7 })
  })
})
