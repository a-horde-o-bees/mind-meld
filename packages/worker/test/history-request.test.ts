import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCollection, resolveRoomAccess } from '../src/collections'
import type { Env } from '../src/env'
import worker from '../src/index'
import { AGENT_PATH, HISTORY_BYTES_PATH } from '../src/room'
import { addMember, addUser, migratedDatabase } from './d1'

const state = vi.hoisted(() => ({ fails: false, user: 'ana' }))

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getSessionUser: async () => ({ id: state.user, name: state.user, email: `${state.user}@example.com`, image: null }),
}))

vi.mock('../src/history-names', async (original) => {
  const real = await original<typeof import('../src/history-names')>()
  return {
    namesOf: async (...args: Parameters<typeof real.namesOf>) => {
      if (state.fails) throw new Error('D1 is unavailable')
      return real.namesOf(...args)
    },
  }
})

const mark = { generation: 0, oldest: 0, compacted: 1, head: 2, revision: 2 }
const first = { mark, oldestBytes: 3, total: 5, steps: [{ version: 1, from: 1, to: 1, by: ['ana', 'agent:gone'], structure: false, bytes: 1, update: 'AA==' }] }
const second = { mark, steps: [{ version: 2, from: 2, to: 2, by: ['ben'], structure: false, bytes: 1, update: 'AA==' }] }

let env: Env
/** What the room was asked, in order. */
let asked: unknown[]
let changed: boolean

beforeEach(async () => {
  const db = migratedDatabase()
  await addUser(db, 'ana')
  await addUser(db, 'ben')
  await addUser(db, 'cy')
  const collection = await createCollection(db, 'ana', 'Household')
  await addMember(db, collection.id, 'ben', 'reader')
  await resolveRoomAccess(db, 'ana', 'document_first', collection.id)
  state.fails = false
  state.user = 'ana'
  asked = []
  changed = false
  const fetch = async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname === HISTORY_BYTES_PATH) {
      asked.push(url.search)
      return new Response(new Uint8Array([1, 2, 3]))
    }
    if (url.pathname !== AGENT_PATH) return new Response(null, { status: 404 })
    const call = (await request.json()) as { mark?: unknown }
    asked.push(call)
    return Response.json({ result: changed ? { changed: true } : call.mark ? second : first })
  }
  env = { DB: db, APP_URL: 'https://planner.example.com', Room: { idFromName: (name: string) => name, get: () => ({ fetch }) } } as unknown as Env
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const get = (path: string) => worker.fetch(new Request(`https://planner.example.com/api/rooms/${path}`), env, { waitUntil: () => {} } as unknown as ExecutionContext)

describe('the history a person opens, a page at a time', () => {
  it('names each account a page holds, and leaves out one that is gone', async () => {
    const response = await get('document_first/history/steps')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ...first, names: { ana: 'ana' } })
    expect(asked).toEqual([{ call: 'history_steps' }])
  })

  it('names the accounts of a later page from that page, passing its mark on to the room', async () => {
    const response = await get(`document_first/history/steps?after=1&mark=${encodeURIComponent(JSON.stringify(mark))}`)
    expect(await response.json()).toEqual({ ...second, names: { ben: 'ben' } })
    expect(asked).toEqual([{ call: 'history_steps', after: 1, mark }])
  })

  it('still answers when names cannot be looked up, saying so, so nobody reads as deleted', async () => {
    state.fails = true
    const response = await get('document_first/history/steps')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ...first, names: {}, unnamed: true })
  })

  it('says when the history changed under the download, for it to start again', async () => {
    changed = true
    const response = await get(`document_first/history/steps?after=1&mark=${encodeURIComponent(JSON.stringify(mark))}`)
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ changed: true })
  })

  it('refuses a later page without a mark it can read, asking the room nothing', async () => {
    for (const query of ['after=1&mark=nonsense', `mark=${encodeURIComponent(JSON.stringify(mark))}`, `after=1&mark=${encodeURIComponent(JSON.stringify({ ...mark, head: 'x' }))}`]) {
      expect((await get(`document_first/history/steps?${query}`)).status).toBe(400)
    }
    expect(asked).toEqual([])
  })

  it('passes on the bytes the room sends of the oldest state or a step, as it sends them', async () => {
    const response = await get('document_first/history/bytes?of=oldest&generation=0')
    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    expect(asked).toEqual(['?of=oldest&generation=0'])
  })

  it('gives a reader of the collection every page and its bytes', async () => {
    state.user = 'ben'
    expect((await get('document_first/history/steps')).status).toBe(200)
    expect((await get('document_first/history/bytes?of=oldest&generation=0')).status).toBe(200)
  })

  it('gives someone outside the collection nothing, asking the room nothing', async () => {
    state.user = 'cy'
    expect((await get('document_first/history/steps')).status).toBe(404)
    expect((await get('document_first/history/bytes?of=oldest&generation=0')).status).toBe(404)
    expect(asked).toEqual([])
  })

  it('tells a copy of the app from before pages to reload, in words it shows, and asks the room nothing', async () => {
    const response = await get('document_first/history')
    expect(response.status).toBe(410)
    expect(await response.json()).toEqual({ error: 'This copy of the app is out of date. Reload the page to open the history.' })
    expect(asked).toEqual([])
  })
})
