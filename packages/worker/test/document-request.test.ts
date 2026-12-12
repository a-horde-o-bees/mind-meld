import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCollection, resolveRoomAccess } from '../src/collections'
import type { Env } from '../src/env'
import worker from '../src/index'
import { CAPS, recordDocumentBytes } from '../src/limits'
import { indexRoomOf } from '../src/routing'
import { addMember, addUser, migratedDatabase } from './d1'

const signedIn = vi.hoisted(() => ({ id: 'ana' }))

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getSessionUser: async () => ({ id: signedIn.id, name: signedIn.id, email: `${signedIn.id}@example.com`, image: null }),
}))

let db: D1Database
let env: Env
let household: string
/** What each room was asked, in order: its name, the method and the path. */
let asked: string[]
let waited: Promise<unknown>[]

beforeEach(async () => {
  db = migratedDatabase()
  for (const id of ['ana', 'ben', 'cy']) await addUser(db, id)
  household = (await createCollection(db, 'ana', 'Household')).id
  await addMember(db, household, 'ben', 'reader')
  for (const room of ['doc_first', 'doc_second', 'doc_third']) await resolveRoomAccess(db, 'ana', room, household)
  asked = []
  waited = []
  signedIn.id = 'ana'
  env = {
    DB: db,
    APP_URL: 'https://planner.example.com',
    DocRoom: {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        fetch: async (request: Request) => {
          asked.push(`${name} ${request.method} ${new URL(request.url).pathname}`)
          return new Response(null, { status: 204 })
        },
      }),
    },
  } as unknown as Env
})

const ask = async (path: string, init: RequestInit = {}) => {
  const response = await worker.fetch(new Request(`https://planner.example.com/api/rooms/${path}`, init), env, { waitUntil: (work: Promise<unknown>) => waited.push(work) } as unknown as ExecutionContext)
  await Promise.all(waited)
  return { status: response.status, body: (await response.json()) as unknown }
}
const register = (room: string, collectionId: unknown = household) => ask(room, { method: 'PUT', body: JSON.stringify({ collectionId }) })
const registered = async (room: string) => (await db.prepare(`select count(*) as "n" from "document" where "room" = ?`).bind(room).first<{ n: number }>())!.n

describe('registering a new document before it is listed', () => {
  it('registers it in the collection for an editor', async () => {
    expect(await register('doc_new')).toEqual({ status: 200, body: { collectionId: household } })
    expect(await registered('doc_new')).toBe(1)
  })

  it('refuses one in a collection whose storage is used up, saying why, and registers nothing', async () => {
    await recordDocumentBytes(db, 'doc_first', CAPS.storageBytesPerCollection)
    expect(await register('doc_new')).toEqual({
      status: 409,
      body: { error: 'This collection has no room for another document: it has used the 100 MB a collection can store. Free some of its storage to make one.' },
    })
    expect(await registered('doc_new')).toBe(0)
  })

  it('refuses one in a collection that holds all the documents it may, saying why', async () => {
    await db.batch(
      Array.from({ length: CAPS.documentsPerCollection - 3 }, (_, index) =>
        db.prepare(`insert into "document" ("room", "collectionId", "createdBy") values (?, ?, 'ana')`).bind(`doc_fill${index}`, household),
      ),
    )
    expect(await register('doc_new')).toEqual({
      status: 409,
      body: { error: 'This collection has no room for another document: it holds 1,000 documents, the most a collection can. Delete one to make another.' },
    })
  })

  it('refuses a reader, anyone outside the collection, a collection’s index and a missing collection', async () => {
    signedIn.id = 'ben'
    expect((await register('doc_new')).status).toBe(403)
    signedIn.id = 'cy'
    expect((await register('doc_new')).status).toBe(404)
    signedIn.id = 'ana'
    expect((await register(indexRoomOf(household))).status).toBe(404)
    expect((await register('doc_new', null)).status).toBe(400)
    expect(await registered('doc_new')).toBe(0)
  })
})

describe('deleting a document', () => {
  it('has the rest of a collection it took from full to not look again', async () => {
    await recordDocumentBytes(db, 'doc_first', CAPS.storageBytesPerCollection + 1)
    expect((await ask('doc_first', { method: 'DELETE' })).status).toBe(200)
    expect(asked.slice(1).sort()).toEqual(['doc_second POST /', 'doc_third POST /'])
  })

  it('wakes no other room when the collection was not full, or is full still', async () => {
    expect((await ask('doc_first', { method: 'DELETE' })).status).toBe(200)
    await recordDocumentBytes(db, 'doc_second', CAPS.storageBytesPerCollection + 1)
    await recordDocumentBytes(db, 'doc_third', 1)
    expect((await ask('doc_third', { method: 'DELETE' })).status).toBe(200)
    expect(asked).toEqual(['doc_first DELETE /', 'doc_third DELETE /'])
  })
})
