import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCollection, resolveRoomAccess } from '../src/collections'
import type { Env } from '../src/env'
import worker from '../src/index'
import { listRoomOf } from '../src/routing'
import { addMember, addUser, migratedDatabase } from './d1'

const signedIn = vi.hoisted(() => ({ id: 'ana' }))

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getSessionUser: async () => ({ id: signedIn.id, name: signedIn.id, email: `${signedIn.id}@example.com`, image: null }),
}))

const sizes = { stored: 300, contents: 100, days: [{ day: '2026-12-11', start: Date.UTC(2026, 11, 11), bytes: 200 }] }

let env: Env
let household: string
/** What each room was asked, in order: its name, the method and the path. */
let asked: string[]
let reopened: boolean
let waited: Promise<unknown>[]

beforeEach(async () => {
  const db = migratedDatabase()
  for (const id of ['ana', 'ben', 'cy']) await addUser(db, id)
  household = (await createCollection(db, 'ana', 'Household')).id
  await addMember(db, household, 'ben', 'reader')
  for (const room of ['document_first', 'document_second', 'document_third']) await resolveRoomAccess(db, 'ana', room, household)
  asked = []
  reopened = false
  waited = []
  signedIn.id = 'ana'
  env = {
    DB: db,
    APP_URL: 'https://planner.example.com',
    Room: {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname
          asked.push(`${name} ${request.method} ${path}`)
          if (path === '/history/discard') return Response.json({ storedBefore: 300, storedAfter: 100, reopened })
          if (path === '/history/sizes') return Response.json(sizes)
          return new Response(null, { status: 204 })
        },
      }),
    },
  } as unknown as Env
})

const ask = async (path: string, init: RequestInit = {}) => {
  const response = await worker.fetch(new Request(`https://planner.example.com/api/collections/${household}/${path}`, init), env, { waitUntil: (work: Promise<unknown>) => waited.push(work) } as unknown as ExecutionContext)
  await Promise.all(waited)
  return { status: response.status, body: (await response.json()) as unknown }
}
// A document is named by its id, which its room's name ends with; a collection's list room names no document.
const idOf = (room: string) => room.replace(/^document_/, '')
// Made through the collection's channel, accepted as the screen that frees storage accepts it; what it did is answered as the one change of its list did it.
const discard = async (room: string, body: unknown = { before: Date.UTC(2026, 11, 1) }) => {
  const { status, body: answer } = await ask('changes', { method: 'POST', body: JSON.stringify({ changes: [{ op: 'discard_history', document: idOf(room), ...(body as object) }], confirm: true }) })
  const done = (answer as { done?: { change: number; op: string }[] }).done
  if (!done) return { status, body: answer }
  const { change: _change, op: _op, ...did } = done[0]!
  return { status, body: did }
}
const sizesOf = (room: string) => ask(`reads?of=history_sizes&document=${encodeURIComponent(idOf(room))}`)

describe('discarding a document’s history', () => {
  it('asks the document’s room for an editor, and answers what it stored before and after', async () => {
    expect(await discard('document_first')).toEqual({ status: 200, body: { storedBefore: 300, storedAfter: 100 } })
    expect(asked).toEqual(['document_first POST /history/discard'])
  })

  it('refuses a reader in words', async () => {
    signedIn.id = 'ben'
    expect(await discard('document_first')).toEqual({ status: 403, body: { error: 'Readers cannot discard a document’s history.' } })
    expect(asked).toEqual([])
  })

  it('answers anyone else as for a room that does not exist, and a collection’s list as no document', async () => {
    signedIn.id = 'cy'
    const missing = await discard('document_nobody')
    expect(missing).toEqual({ status: 404, body: { error: 'unknown room' } })
    expect(await discard('document_first')).toEqual(missing)
    signedIn.id = 'ana'
    expect(await discard(listRoomOf(household))).toEqual(missing)
    expect(asked).toEqual([])
  })

  it('asks for the instant in words', async () => {
    for (const body of [{}, { before: 'yesterday' }, { before: null }]) {
      expect(await discard('document_first', body)).toEqual({ status: 400, body: { error: 'Say before when to discard history, as milliseconds since 1970 began in UTC.' } })
    }
    expect(asked).toEqual([])
  })

  it('takes nothing but a POST', async () => {
    expect((await ask('changes')).status).toBe(405)
  })

  it('has the collection’s other documents look again when it took the collection from full to not, waking no list', async () => {
    reopened = true
    await discard('document_first')
    expect(asked.slice(1).sort()).toEqual(['document_second POST /', 'document_third POST /'])
  })

  it('wakes no other room when the collection was not full', async () => {
    await discard('document_first')
    expect(asked).toEqual(['document_first POST /history/discard'])
  })
})

describe('what a document’s history adds each day', () => {
  it('answers any member, readers included, with what the room says', async () => {
    expect(await sizesOf('document_first')).toEqual({ status: 200, body: sizes })
    signedIn.id = 'ben'
    expect(await sizesOf('document_first')).toEqual({ status: 200, body: sizes })
  })

  it('answers anyone else, and a collection’s index, as for a room that does not exist', async () => {
    signedIn.id = 'cy'
    expect(await sizesOf('document_first')).toEqual({ status: 404, body: { error: 'unknown room' } })
    signedIn.id = 'ana'
    expect(await sizesOf(listRoomOf(household))).toEqual({ status: 404, body: { error: 'unknown room' } })
    expect(asked).toEqual([])
  })
})
