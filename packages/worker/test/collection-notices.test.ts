import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCollection, listCollections, resolveRoomAccess } from '../src/collections'
import { listMembers } from '../src/members'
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
  `collection_${(await listCollections(db, userId)).find((collection) => collection.personal)!.id}`

/**
 * What a request to a collection's own route before its channel is made as
 * now: one change sent to the channel's route, and answered as that change
 * did it. Deleting a collection is accepted as the app accepts its question.
 */
function throughChannel(path: string, method: string, body?: unknown): { path: string; method: string; body?: unknown; one?: true } {
  const found = /^\/api\/collections\/([^/]+)(?:\/(members|invites|join|decline)(?:\/([^/]+))?)?$/.exec(path)
  if (!found) return { path, method, body }
  const [, id, resource, target] = found
  const given = (body ?? {}) as { name?: string; email?: string; role?: string; was?: string; deleteIfLast?: boolean }
  let change: Record<string, unknown>
  let confirm = false
  if (resource === undefined) {
    change = method === 'PATCH' ? { op: 'rename_collection', name: given.name, was: given.was } : { op: 'delete_collection' }
    confirm = method === 'DELETE'
  } else if (resource === 'members' && target === undefined) change = { op: 'invite', email: given.email, role: given.role }
  else if (resource === 'members') {
    change = method === 'PATCH' ? { op: 'change_role', member: target, role: given.role, was: given.was } : { op: 'remove_member', member: target }
    confirm = given.deleteIfLast === true
  } else if (resource === 'invites') change = method === 'PATCH' ? { op: 'change_invite_role', invite: target, role: given.role, was: given.was } : { op: 'cancel_invite', invite: target }
  else change = { op: resource }
  return { path: `/api/collections/${id}/changes`, method: 'POST', body: { changes: [change], ...(confirm ? { confirm } : {}) }, one: true }
}

/** Make a request as ana and wait for everything it left running. */
async function asAna(path: string, method: string, body?: unknown): Promise<Response> {
  const sent = throughChannel(path, method, body)
  const background: Promise<unknown>[] = []
  const response = await worker.fetch(
    new Request(`https://planner.example.com${sent.path}`, { method: sent.method, body: sent.body ? JSON.stringify(sent.body) : undefined }),
    env,
    { waitUntil: (work: Promise<unknown>) => void background.push(work) } as unknown as ExecutionContext,
  )
  await Promise.all(background)
  if (!sent.one || !response.ok) return response
  const { change: _change, op: _op, ...did } = ((await response.json()) as { done: { change: number; op: string }[] }).done[0]!
  return Response.json(did, { status: response.status })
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
    Room: {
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
  it('is told, with the members, when its account is invited, the invite’s role changed or the invite withdrawn', async () => {
    // An account has a personal collection from the first time its app loads.
    const bens = await personalRoom('ben')
    const anas = await personalRoom('ana')
    const response = await asAna(`/api/collections/${household}/members`, 'POST', { email: 'ben@example.com', role: 'editor' })
    expect(response.status).toBe(200)
    expect(told.sort()).toEqual([anas, bens].sort())
    const [invite] = (await listMembers(db, 'ana', household)).invites

    told = []
    expect((await asAna(`/api/collections/${household}/invites/${invite!.id}`, 'PATCH', { role: 'reader', was: 'editor' })).status).toBe(200)
    expect(told.sort()).toEqual([anas, bens].sort())

    told = []
    expect((await asAna(`/api/collections/${household}/invites/${invite!.id}`, 'DELETE')).status).toBe(200)
    expect(told.sort()).toEqual([anas, bens].sort())
  })

  it('tells nobody when a member is invited, and sends them nothing, answering as for an invite it makes', async () => {
    const mailed = vi.spyOn(console, 'log').mockImplementation(() => {})
    const mails = () => mailed.mock.calls.filter(([line]) => String(line).startsWith('[mail]')).length
    await addMember(db, household, 'ben', 'reader')
    const anas = await personalRoom('ana')
    const answer = async (email: string) => {
      told = []
      const response = await asAna(`/api/collections/${household}/members`, 'POST', { email, role: 'editor' })
      return { status: response.status, body: await response.json() }
    }
    expect(await answer('ben@example.com')).toEqual({ status: 200, body: {} })
    expect(told).toEqual([])
    expect(mails()).toBe(0)
    expect(await answer('dee@example.com')).toEqual({ status: 200, body: {} })
    expect(told).toEqual([anas])
    expect(mails()).toBe(1)
  })

  it('tells only the members of an invite for an address with no account', async () => {
    const anas = await personalRoom('ana')
    await asAna(`/api/collections/${household}/members`, 'POST', { email: 'dee@example.com', role: 'editor' })
    expect(told).toEqual([anas])
  })

  it('tells the members and the person when the person joins or declines', async () => {
    const anas = await personalRoom('ana')
    const bens = await personalRoom('ben')
    await asAna(`/api/collections/${household}/members`, 'POST', { email: 'ben@example.com', role: 'reader' })
    told = []
    signedIn.id = 'ben'
    expect((await asAna(`/api/collections/${household}/join`, 'POST')).status).toBe(200)
    expect(told.sort()).toEqual([anas, bens].sort())

    const garden = (await createCollection(db, 'ana', 'Garden')).id
    signedIn.id = 'ana'
    await asAna(`/api/collections/${garden}/members`, 'POST', { email: 'ben@example.com', role: 'reader' })
    told = []
    signedIn.id = 'ben'
    expect((await asAna(`/api/collections/${garden}/decline`, 'POST')).status).toBe(200)
    expect(told.sort()).toEqual([anas, bens].sort())
  })

  it('hears its waiting invites with its collections, and joins one there', async () => {
    await asAna(`/api/collections/${household}/members`, 'POST', { email: 'ben@example.com', role: 'editor' })
    signedIn.id = 'ben'
    const listed = (await (await asAna('/api/collections', 'GET')).json()) as { collections: { name: string }[]; invites: unknown[] }
    expect(listed.collections.map((collection) => collection.name)).toEqual(['Private'])
    expect(listed.invites).toEqual([{ collectionId: household, name: 'Household', role: 'editor', invitedBy: ['ana'] }])

    await asAna(`/api/collections/${household}/join`, 'POST')
    const after = (await (await asAna('/api/collections', 'GET')).json()) as { collections: { name: string; role: string }[]; invites: unknown[] }
    expect(after.collections.map((collection) => [collection.name, collection.role])).toEqual([['Private', 'editor'], ['Household', 'editor']])
    expect(after.invites).toEqual([])
  })

  it('answers a refusal at the limit in words', async () => {
    for (let index = 0; index < 10; index += 1) await createCollection(db, 'ben', `b${index}`)
    await asAna(`/api/collections/${household}/members`, 'POST', { email: 'ben@example.com', role: 'editor' })
    signedIn.id = 'ben'
    const refused = await asAna(`/api/collections/${household}/join`, 'POST')
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'You can edit 10 collections. Leave one, or ask to be invited as a reader.' })
  })

  it('is told when its role changes or it is removed', async () => {
    await addMember(db, household, 'ben', 'editor')
    const bens = await personalRoom('ben')

    await asAna(`/api/collections/${household}/members/ben`, 'PATCH', { role: 'reader', was: 'editor' })
    expect(told).toEqual([bens])

    await asAna(`/api/collections/${household}/members/ben`, 'DELETE')
    expect(told).toEqual([bens, bens])
  })

  it('is told, with every other member, when a collection is renamed or deleted', async () => {
    await addMember(db, household, 'ben', 'reader')
    const members = [await personalRoom('ana'), await personalRoom('ben')].sort()
    await personalRoom('cy')

    await asAna(`/api/collections/${household}`, 'PATCH', { name: 'Home', was: 'Household' })
    expect(told.sort()).toEqual(members)

    told = []
    await asAna(`/api/collections/${household}`, 'DELETE')
    expect(told.sort()).toEqual(members)
  })
})

describe('the last editor leaving', () => {
  beforeEach(async () => {
    await addMember(db, household, 'ben', 'reader')
    await resolveRoomAccess(db, 'ana', 'document_a', household)
  })

  it('is refused unless deleting the collection was asked for, and changes nothing', async () => {
    const response = await asAna(`/api/collections/${household}/members/ana`, 'DELETE')
    expect(response.status).toBe(409)
    expect(((await response.json()) as { error: string }).error).toMatch(/last editor/)
    expect(wiped).toEqual([])
    expect((await listCollections(db, 'ben')).map((each) => each.id)).toContain(household)
  })

  it('deletes the collection and its documents for every member, and tells the readers left', async () => {
    const bens = await personalRoom('ben')
    const response = await asAna(`/api/collections/${household}/members/ana`, 'DELETE', { deleteIfLast: true })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ deleted: true })
    expect(wiped.sort()).toEqual(['document_a', `collection_${household}`].sort())
    expect(told).toContain(bens)
    expect((await listCollections(db, 'ben')).map((each) => each.id)).not.toContain(household)
  })

  it('only leaves when another editor stays, even when deleting was asked for', async () => {
    await addMember(db, household, 'cy', 'editor')
    const response = await asAna(`/api/collections/${household}/members/ana`, 'DELETE', { deleteIfLast: true })
    expect(await response.json()).toEqual({})
    expect(wiped).toEqual([])
    expect((await listCollections(db, 'cy')).map((each) => each.id)).toContain(household)
  })
})
