import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCollection, resolveRoomAccess } from '../src/collections'
import type { Env } from '../src/env'
import worker from '../src/index'
import { addUser, migratedDatabase } from './d1'

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getSessionUser: async () => ({ id: 'ana', name: 'ana', email: 'ana@example.com', image: null }),
}))

let env: Env
let household: string

beforeEach(async () => {
  const db = migratedDatabase()
  await addUser(db, 'ana')
  household = (await createCollection(db, 'ana', 'Household')).id
  await resolveRoomAccess(db, 'ana', 'document_bills', household)
  env = {
    DB: db,
    APP_URL: 'https://planner.example.com',
    Room: { idFromName: (name: string) => name, get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
  } as unknown as Env
})

const ask = async (path: string, method = 'GET', body?: unknown) => {
  const response = await worker.fetch(new Request(`https://planner.example.com${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }), env, {
    waitUntil: () => {},
  } as unknown as ExecutionContext)
  return { status: response.status, body: (await response.json()) as unknown }
}

const OUT_OF_DATE = { status: 410, body: { error: 'This copy of the app is out of date. Reload the page to carry on.' } }

describe("a collection's channel over HTTP", () => {
  it('takes a list of changes, or answers what it would do', async () => {
    expect(await ask(`/api/collections/${household}/changes`, 'POST', { changes: [{ op: 'rename_collection', name: 'Home', was: 'Household' }], what_if: true })).toEqual({ status: 200, body: { would: 'go_through', created: [] } })
    expect(await ask(`/api/collections/${household}/changes`, 'POST', { changes: [{ op: 'rename_collection', name: 'Home', was: 'Household' }] })).toEqual({ status: 200, body: { done: [{ change: 0, op: 'rename_collection' }] } })
    expect((await ask('/api/collections')).body).toMatchObject({ collections: [{ name: 'Private' }, { name: 'Home' }] })
  })

  it('answers what is to be accepted as data, and a refusal in words', async () => {
    const held = await ask(`/api/collections/${household}/changes`, 'POST', { changes: [{ op: 'delete_collection' }] })
    expect(held).toEqual({
      status: 409,
      body: { error: 'deleting the collection “Household”: 1 document deleted with it for all its members, for good', consequences: [{ change: 0, op: 'delete_collection', of: { kind: 'collection', id: household, name: 'Household' }, documents: 1 }] },
    })
    expect(await ask(`/api/collections/${household}/changes`, 'POST', { changes: [{ op: 'rename_collection', name: '' }] })).toEqual({ status: 400, body: { error: 'A collection name is 1 to 80 characters.' } })
  })

  it('reads what is known only online', async () => {
    expect(await ask(`/api/collections/${household}/reads?of=history_days`)).toEqual({ status: 200, body: { days: 365 } })
    expect((await ask(`/api/collections/${household}/reads?of=members`)).body).toMatchObject({ members: [{ userId: 'ana', role: 'editor' }], invites: [] })
  })

  it('reads the record of online changes a page at a time, the app’s recorded as the person’s', async () => {
    await ask(`/api/collections/${household}/changes`, 'POST', { changes: [{ op: 'rename_collection', name: 'Home', was: 'Household' }] })
    const first = (await ask(`/api/collections/${household}/reads?of=changes&limit=1`)).body as { changes: unknown[]; names: unknown; next: number }
    expect(first).toMatchObject({ changes: [{ writer: 'ana', op: 'rename_collection', was: 'Household', name: 'Home' }], names: { ana: 'ana' } })
    expect((await ask(`/api/collections/${household}/reads?of=changes&limit=1&before=${first.next}`)).body).toMatchObject({ changes: [{ writer: 'ana', op: 'make_collection' }] })
  })

  it('tells a copy of the app that asks a route it replaced to reload', async () => {
    for (const [path, method] of [
      [`/api/collections/${household}`, 'PATCH'],
      [`/api/collections/${household}`, 'DELETE'],
      [`/api/collections/${household}/members`, 'GET'],
      [`/api/collections/${household}/members`, 'POST'],
      [`/api/collections/${household}/members/ben`, 'DELETE'],
      [`/api/collections/${household}/invites/ben@example.com`, 'DELETE'],
      [`/api/collections/${household}/join`, 'POST'],
      [`/api/collections/${household}/decline`, 'POST'],
      [`/api/collections/${household}/storage`, 'GET'],
      [`/api/collections/${household}/history`, 'PUT'],
      ['/api/rooms/document_bills', 'PATCH'],
      ['/api/rooms/document_bills/history/discard', 'POST'],
      ['/api/rooms/document_bills/history/sizes', 'GET'],
    ]) {
      expect(await ask(path!, method)).toEqual(OUT_OF_DATE)
    }
  })

  it('keeps the routes the contents and the account use', async () => {
    expect(await ask('/api/rooms/document_bills')).toEqual({ status: 200, body: { collectionId: household } })
    expect(await ask('/api/collections', 'PATCH', { order: { [household]: 'a0' } })).toEqual({ status: 200, body: { ok: true } })
  })
})
