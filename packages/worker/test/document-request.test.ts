import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCollection, resolveRoomAccess } from '../src/collections'
import type { Env } from '../src/env'
import worker from '../src/index'
import { CAPS, recordDocumentBytes } from '../src/limits'
import { listRoomOf } from '../src/routing'
import { addMember, addUser, migratedDatabase } from './d1'
import * as Y from 'yjs'
import { listDocument, updateListed } from '@mind-meld/core/collab/collection-list'
import { readConflicts, readDocuments } from '@mind-meld/core/collab/contents'
import { CONTENTS_PLACES } from '@mind-meld/core/collab/contents-conflicts'
import { addPlaceConflict } from '@mind-meld/core/collab/place-conflicts'
import { answerRoomCall, type RoomCall } from '../src/agent'
import type { History } from '../src/history'
import { AGENT_PATH } from '../src/room'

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
  for (const room of ['document_first', 'document_second', 'document_third']) await resolveRoomAccess(db, 'ana', room, household)
  asked = []
  waited = []
  signedIn.id = 'ana'
  env = {
    DB: db,
    APP_URL: 'https://planner.example.com',
    Room: {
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
    expect(await register('document_new')).toEqual({ status: 200, body: { collectionId: household } })
    expect(await registered('document_new')).toBe(1)
  })

  it('refuses one in a collection whose storage is used up, saying why, and registers nothing', async () => {
    await recordDocumentBytes(db, 'document_first', CAPS.storageBytesPerCollection)
    expect(await register('document_new')).toEqual({
      status: 409,
      body: { error: 'This collection has no room for another document: it has used the 100 MB a collection can store. Free some of its storage to make one.' },
    })
    expect(await registered('document_new')).toBe(0)
  })

  it('refuses one in a collection that holds all the documents it may, saying why', async () => {
    await db.batch(
      Array.from({ length: CAPS.documentsPerCollection - 3 }, (_, index) =>
        db.prepare(`insert into "document" ("room", "collectionId", "createdBy") values (?, ?, 'ana')`).bind(`document_fill${index}`, household),
      ),
    )
    expect(await register('document_new')).toEqual({
      status: 409,
      body: { error: 'This collection has no room for another document: it holds 1,000 documents, the most a collection can. Delete one to make another.' },
    })
  })

  it('refuses a reader, anyone outside the collection, a collection’s list and a missing collection', async () => {
    signedIn.id = 'ben'
    expect((await register('document_new')).status).toBe(403)
    signedIn.id = 'cy'
    expect((await register('document_new')).status).toBe(404)
    signedIn.id = 'ana'
    expect((await register(listRoomOf(household))).status).toBe(404)
    expect((await register('document_new', null)).status).toBe(400)
    expect(await registered('document_new')).toBe(0)
  })
})

describe('registering a copy', () => {
  /** Each list as its room holds it, answering what the Worker asks of it as a room does. */
  let lists: Map<string, Y.Doc>
  const listOf = (room: string) => {
    if (!lists.has(room)) lists.set(room, new Y.Doc())
    return lists.get(room)!
  }
  beforeEach(() => {
    lists = new Map()
    env.Room.get = ((name: string) => ({
      fetch: async (request: Request) => {
        asked.push(`${name} ${request.method} ${new URL(request.url).pathname}`)
        if (new URL(request.url).pathname !== AGENT_PATH) return new Response(null, { status: 204 })
        const call = (await request.json()) as RoomCall
        asked.push(`${name} ${call.call}`)
        return Response.json({ result: await answerRoomCall(listOf(name), call as never, undefined as unknown as History) })
      },
    })) as never
  })
  const copying = (room: string, collectionId: string, copy: unknown) => ask(room, { method: 'PUT', body: JSON.stringify({ collectionId, copying: copy }) })

  it('keeps the title and icon in conflict of the document it copies where the copy is made, and answers what the copy starts as', async () => {
    const source = listDocument(listOf(listRoomOf(household)), 'document', 'Plan', 'ana', null, '📝', undefined, 'first')
    updateListed(listOf(listRoomOf(household)), source.id, { title: 'Plan B' })
    addPlaceConflict(listOf(listRoomOf(household)), { map: 'documents', id: source.id, key: 'title' }, [{ value: 'Plan A', by: 'cy' }], CONTENTS_PLACES)
    const garden = (await createCollection(db, 'ana', 'Garden')).id
    expect(await copying('document_copy', garden, { source: 'first', title: 'copy', icon: true })).toEqual({ status: 200, body: { collectionId: garden, start: { title: 'Plan B copy', icon: '📝' } } })
    expect(asked.filter((each) => !each.includes(' POST /'))).toEqual([`${listRoomOf(household)} read_copied`, `${listRoomOf(garden)} carry`])
    listDocument(listOf(listRoomOf(garden)), 'document', 'Plan B copy', 'ana', null, '📝', undefined, 'copy')
    expect(readDocuments(listOf(listRoomOf(garden)))[0]!.unsettled).toEqual(['title'])
    expect(readConflicts(listOf(listRoomOf(garden)))[0]!.candidates).toEqual([{ value: 'Plan A copy', by: 'cy' }, { value: 'Plan B copy', by: 'unknown' }])
  })

  it('asks no list to carry anything where nothing is in conflict', async () => {
    listDocument(listOf(listRoomOf(household)), 'document', 'Plan', 'ana', null, '📝', undefined, 'first')
    expect((await copying('document_copy', household, { source: 'first', title: 'same', icon: false })).body).toEqual({ collectionId: household, start: { title: 'Plan', icon: '📝' } })
    expect(asked.filter((each) => !each.includes(' POST /'))).toEqual([`${listRoomOf(household)} read_copied`])
  })

  it('refuses a copy of a document the account cannot read, and one that does not say what it takes', async () => {
    const theirs = (await createCollection(db, 'cy', 'Cy’s')).id
    await resolveRoomAccess(db, 'cy', 'document_secret', theirs)
    expect(await copying('document_copy', household, { source: 'secret', title: 'copy', icon: true })).toEqual({ status: 404, body: { error: 'No such document.' } })
    expect((await copying('document_other', household, { source: 'first', title: 'twice' })).status).toBe(400)
    expect(await registered('document_other')).toBe(0)
  })
})

describe('deleting a document', () => {
  it('has the rest of a collection it took from full to not look again', async () => {
    await recordDocumentBytes(db, 'document_first', CAPS.storageBytesPerCollection + 1)
    expect((await ask('document_first', { method: 'DELETE' })).status).toBe(200)
    expect(asked.slice(1).sort()).toEqual(['document_second POST /', 'document_third POST /'])
  })

  it('wakes no other room when the collection was not full, or is full still', async () => {
    expect((await ask('document_first', { method: 'DELETE' })).status).toBe(200)
    await recordDocumentBytes(db, 'document_second', CAPS.storageBytesPerCollection + 1)
    await recordDocumentBytes(db, 'document_third', 1)
    expect((await ask('document_third', { method: 'DELETE' })).status).toBe(200)
    expect(asked).toEqual(['document_first DELETE /', 'document_third DELETE /'])
  })
})
