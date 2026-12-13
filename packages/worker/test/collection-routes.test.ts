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
    // A collection's list holds no history of its contents here: only the record speaks.
    Room: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => (new URL(request.url).pathname === '/agent' ? Response.json({ result: { entries: [], mark: '0.0.0', titles: {} } }) : new Response(null, { status: 204 })) }) },
  } as unknown as Env
})

const ask = async (path: string, method = 'GET', body?: unknown) => {
  const response = await worker.fetch(new Request(`https://planner.example.com${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }), env, {
    waitUntil: () => {},
  } as unknown as ExecutionContext)
  return { status: response.status, body: (await response.json()) as unknown }
}

const UNANSWERED = 'This is not something the server answers. This copy of the app may be out of date: reload the page and try again.'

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

  it('reads the collection’s history a page at a time, the app’s changes recorded as the person’s', async () => {
    await ask(`/api/collections/${household}/changes`, 'POST', { changes: [{ op: 'rename_collection', name: 'Home', was: 'Household' }] })
    const first = (await ask(`/api/collections/${household}/reads?of=history&limit=1`)).body as { entries: unknown[]; names: unknown; next: string }
    expect(first).toMatchObject({ entries: [{ kind: 'online', writer: 'ana', op: 'rename_collection', was: 'Household', name: 'Home' }], names: { ana: 'ana' } })
    expect((await ask(`/api/collections/${household}/reads?of=history&limit=1&cursor=${encodeURIComponent(first.next)}`)).body).toMatchObject({ entries: [{ kind: 'online', writer: 'ana', op: 'make_collection' }] })
  })

  it('keeps the routes the contents and the account use', async () => {
    expect(await ask('/api/rooms/document_bills')).toEqual({ status: 200, body: { collectionId: household } })
    expect(await ask('/api/collections', 'PATCH', { order: { [household]: 'a0' } })).toEqual({ status: 200, body: { ok: true } })
  })
})

describe('a request under /api/ that no route takes', () => {
  it('is answered 404 in the one wording where no route has its path', async () => {
    for (const path of ['/api', '/api/nothing', '/api/account/nothing', `/api/collections/${household}`, `/api/collections/${household}/members`, `/api/collections/${household}/changes/more`, '/api/rooms/document_bills/nothing']) {
      expect(await ask(path), path).toEqual({ status: 404, body: { error: UNANSWERED } })
    }
  })

  it('is answered 405 in the same wording where a route does not take its method', async () => {
    for (const [path, method] of [
      ['/api/collections', 'DELETE'],
      [`/api/collections/${household}/changes`, 'GET'],
      [`/api/collections/${household}/reads`, 'POST'],
      ['/api/account', 'GET'],
      ['/api/account/agents', 'PUT'],
      ['/api/account/history', 'DELETE'],
      ['/api/account/appearance', 'POST'],
      ['/api/rooms/document_bills', 'POST'],
      ['/api/rooms/document_bills/history/steps', 'POST'],
      ['/api/rooms/document_bills/changed', 'DELETE'],
    ]) {
      expect(await ask(path!, method), `${method} ${path}`).toEqual({ status: 405, body: { error: UNANSWERED } })
    }
  })

  it('answers so the addresses this Worker no longer has', async () => {
    expect(await ask('/api/rooms/document_bills', 'PATCH')).toEqual({ status: 405, body: { error: UNANSWERED } })
    expect(await ask('/api/rooms/document_bills/history/discard', 'POST')).toEqual({ status: 404, body: { error: UNANSWERED } })
    expect(await ask('/api/rooms/document_bills/history/sizes')).toEqual({ status: 404, body: { error: UNANSWERED } })
    expect(await ask('/api/rooms/document_bills/history')).toEqual({ status: 404, body: { error: UNANSWERED } })
    expect(await ask(`/api/collections/${household}/storage`)).toEqual({ status: 404, body: { error: UNANSWERED } })
  })

  it('leaves an answer about data as it was', async () => {
    expect(await ask('/api/rooms/document_nobody')).toEqual({ status: 404, body: { error: 'unknown room' } })
    expect(await ask('/api/rooms/nothing/history/steps')).toEqual({ status: 404, body: { error: 'unknown room' } })
    expect(await ask('/api/collections/nobody/reads?of=history_days')).toEqual({ status: 404, body: { error: 'No such collection.' } })
  })
})
