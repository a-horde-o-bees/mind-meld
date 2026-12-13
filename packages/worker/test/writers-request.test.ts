import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCollection, resolveRoomAccess } from '../src/collections'
import type { Env } from '../src/env'
import worker from '../src/index'
import { addUser, migratedDatabase } from './d1'

const lookup = vi.hoisted(() => ({ fails: false }))

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getSessionUser: async () => ({ id: 'ana', name: 'ana', email: 'ana@example.com', image: null }),
}))

vi.mock('../src/history-names', async (original) => {
  const real = await original<typeof import('../src/history-names')>()
  return {
    namesOf: async (...args: Parameters<typeof real.namesOf>) => {
      if (lookup.fails) throw new Error('D1 is unavailable')
      return real.namesOf(...args)
    },
  }
})

let env: Env
let household = ''
const asked: unknown[] = []

beforeEach(async () => {
  const db = migratedDatabase()
  await addUser(db, 'ana')
  const collection = await createCollection(db, 'ana', 'Household')
  household = collection.id
  await resolveRoomAccess(db, 'ana', 'document_first', collection.id)
  lookup.fails = false
  asked.length = 0
  env = {
    DB: db,
    APP_URL: 'https://planner.example.com',
    Room: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (request: Request) => {
          asked.push(await request.json())
          return Response.json({ result: ['ana', 'agent:ana', 'agent:gone', 'agent', 'system', 'unknown'] })
        },
      }),
    },
  } as unknown as Env
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const writers = (room = 'document_first') => worker.fetch(new Request(`https://planner.example.com/api/rooms/${room}/writers`), env, { waitUntil: () => {} } as unknown as ExecutionContext)

describe('the writers a person asks a document to name', () => {
  it('names each account its conflict entries name, and leaves out one that is gone', async () => {
    const response = await writers()
    expect(response.status).toBe(200)
    expect(asked).toEqual([{ call: 'writers' }])
    expect(await response.json()).toEqual({ accounts: ['ana', 'gone'], names: { ana: 'ana' } })
  })

  it('still answers when names cannot be looked up, saying so, so nobody reads as deleted', async () => {
    lookup.fails = true
    const response = await writers()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ accounts: ['ana', 'gone'], names: {}, unnamed: true })
  })

  it('names who a collection’s list records, for a member of the collection, as it names who saved a custom block', async () => {
    const response = await writers(`collection_${household}`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ accounts: ['ana', 'gone'], names: { ana: 'ana' } })
  })

  it('answers nothing of a collection’s list the person is not a member of', async () => {
    const response = await writers('collection_other')
    expect(response.status).toBe(404)
    expect(asked).toEqual([])
  })

  it('answers nothing of a document the person cannot open', async () => {
    const response = await writers('document_other')
    expect(response.status).toBe(404)
    expect(asked).toEqual([])
  })
})
