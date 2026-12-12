import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCollection, listCollections, resolveRoomAccess } from '../src/collections'
import type { Env } from '../src/env'
import worker from '../src/index'
import { addMember, addUser, migratedDatabase } from './d1'

const signedIn = vi.hoisted(() => ({ id: '' }))

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getSessionUser: async () => ({ id: signedIn.id, name: signedIn.id, email: `${signedIn.id}@example.com`, image: null }),
}))

let db: D1Database
let household: string
let told: string[]
let wiped: string[]
let env: Env

const personalRoom = async (userId: string) =>
  `index_${(await listCollections(db, userId)).find((collection) => collection.personal)!.id}`

/** Make a request as ana and wait for everything it left running. */
async function asAna(path: string, method: string, body?: unknown): Promise<Response> {
  const background: Promise<unknown>[] = []
  const response = await worker.fetch(
    new Request(`https://planner.example.com${path}`, { method, body: body ? JSON.stringify(body) : undefined }),
    env,
    { waitUntil: (work: Promise<unknown>) => void background.push(work) } as unknown as ExecutionContext,
  )
  await Promise.all(background)
  return response
}

beforeEach(async () => {
  db = migratedDatabase()
  signedIn.id = await addUser(db, 'ana')
  await addUser(db, 'ben')
  await addUser(db, 'cy')
  household = (await createCollection(db, 'ana', 'Household')).id
  told = []
  wiped = []
  env = {
    DB: db,
    APP_URL: 'https://planner.example.com',
    DocRoom: {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        fetch: async (request: Request) => {
          if (request.method === 'POST' && new URL(request.url).pathname === '/collections') told.push(name)
          if (request.method === 'DELETE') wiped.push(name)
          return new Response(null, { status: 204 })
        },
      }),
    },
  } as unknown as Env
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('an open app hearing that its collections changed', () => {
  it('is told when its account is added to a collection', async () => {
    // An account has a personal collection from the first time its app loads.
    const bens = await personalRoom('ben')
    const response = await asAna(`/api/collections/${household}/members`, 'POST', { email: 'ben@example.com', role: 'editor' })
    expect(response.status).toBe(201)
    expect(told).toEqual([bens])
  })

  it('is told nothing for an invitation nobody has claimed', async () => {
    await asAna(`/api/collections/${household}/members`, 'POST', { email: 'dee@example.com', role: 'editor' })
    expect(told).toEqual([])
  })

  it('is told when its role changes or it is removed', async () => {
    await addMember(db, household, 'ben', 'editor')
    const bens = await personalRoom('ben')

    await asAna(`/api/collections/${household}/members/ben`, 'PATCH', { role: 'reader' })
    expect(told).toEqual([bens])

    await asAna(`/api/collections/${household}/members/ben`, 'DELETE')
    expect(told).toEqual([bens, bens])
  })

  it('is told, with every other member, when a collection is renamed or deleted', async () => {
    await addMember(db, household, 'ben', 'reader')
    const members = [await personalRoom('ana'), await personalRoom('ben')].sort()
    await personalRoom('cy')

    await asAna(`/api/collections/${household}`, 'PATCH', { name: 'Home' })
    expect(told.sort()).toEqual(members)

    told = []
    await asAna(`/api/collections/${household}`, 'DELETE')
    expect(told.sort()).toEqual(members)
  })
})

describe('the last editor leaving', () => {
  beforeEach(async () => {
    await addMember(db, household, 'ben', 'reader')
    await resolveRoomAccess(db, 'ana', 'doc_a', household)
  })

  it('is refused unless deleting the collection was asked for, and changes nothing', async () => {
    const response = await asAna(`/api/collections/${household}/members/ana`, 'DELETE')
    expect(response.status).toBe(409)
    expect(((await response.json()) as { error: string }).error).toMatch(/last editor/)
    expect(wiped).toEqual([])
    expect((await listCollections(db, 'ben')).map((each) => each.id)).toContain(household)
  })

  it('deletes the collection and its documents for everyone, and tells the readers left', async () => {
    const bens = await personalRoom('ben')
    const response = await asAna(`/api/collections/${household}/members/ana`, 'DELETE', { deleteIfLast: true })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, deleted: true })
    expect(wiped.sort()).toEqual(['doc_a', `index_${household}`].sort())
    expect(told).toContain(bens)
    expect((await listCollections(db, 'ben')).map((each) => each.id)).not.toContain(household)
  })

  it('only leaves when another editor stays, even when deleting was asked for', async () => {
    await addMember(db, household, 'cy', 'editor')
    const response = await asAna(`/api/collections/${household}/members/ana`, 'DELETE', { deleteIfLast: true })
    expect(await response.json()).toEqual({ ok: true })
    expect(wiped).toEqual([])
    expect((await listCollections(db, 'cy')).map((each) => each.id)).toContain(household)
  })
})
