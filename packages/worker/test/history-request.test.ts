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

const whole = { oldest: 0, base: '', steps: [{ version: 1, from: 1, to: 1, by: ['ana', 'agent:gone'], structure: false, update: '' }], lost: [] }

let env: Env

beforeEach(async () => {
  const db = migratedDatabase()
  await addUser(db, 'ana')
  const collection = await createCollection(db, 'ana', 'Household')
  await resolveRoomAccess(db, 'ana', 'document_first', collection.id)
  lookup.fails = false
  env = {
    DB: db,
    APP_URL: 'https://planner.example.com',
    Room: { idFromName: (name: string) => name, get: () => ({ fetch: async () => Response.json({ result: whole }) }) },
  } as unknown as Env
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const history = () => worker.fetch(new Request('https://planner.example.com/api/rooms/document_first/history'), env, { waitUntil: () => {} } as unknown as ExecutionContext)

describe('the history a person opens', () => {
  it('names each account it holds, and leaves out one that is gone', async () => {
    const response = await history()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ...whole, names: { ana: 'ana' } })
  })

  it('still answers when names cannot be looked up, saying so, so nobody reads as deleted', async () => {
    lookup.fails = true
    const response = await history()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ...whole, names: {}, unnamed: true })
  })
})
