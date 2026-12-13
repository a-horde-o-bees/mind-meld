import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { addRecord } from '@mind-meld/core/collab/things'
import { answerRoomCall } from '../src/agent'
import { createCollection, resolveRoomAccess } from '../src/collections'
import type { Env } from '../src/env'
import { History } from '../src/history'
import worker from '../src/index'
import { ACCESS_HEADERS, Room, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket } from './room-harness'

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getSessionUser: async () => ({ id: 'ana', name: 'ana', email: 'ana@example.com', image: null }),
}))

/** A document's history, watching it as a room does, on a clock the test moves. */
async function watched(storage = memoryStorage()) {
  const doc = new Y.Doc()
  let now = 1_700_000_000_000
  const history = new History(storage)
  await history.open(null, now)
  history.watch(doc, () => 'ana', () => now)
  return { doc, history, storage, pass: (ms: number) => (now += ms), now: () => now }
}

describe('when a document last changed, as its history dates it', () => {
  it('is null while the document has no change', async () => {
    const { doc, history } = await watched()
    expect(await history.changedAt()).toBeNull()
    expect(await answerRoomCall(doc, { call: 'last_changed' }, history)).toBeNull()
  })

  it('is when its latest change was made, stored or not yet', async () => {
    const { doc, history, pass, now } = await watched()
    addRecord(doc)
    await history.flush()
    const first = now()
    expect(await history.changedAt()).toBe(first)
    pass(5 * 60_000)
    addRecord(doc)
    expect(await history.changedAt()).toBe(now())
    await history.flush()
    expect(await answerRoomCall(doc, { call: 'last_changed' }, history)).toBe(now())
  })

  it('is dated by its newest step in a history stored before its totals counted it', async () => {
    const { doc, history, storage, now } = await watched()
    addRecord(doc)
    await history.flush()
    const meta = storage.data.get('history:meta') as { changedAt?: number }
    delete meta.changedAt
    const reopened = new History(storage)
    await reopened.open(null, now())
    expect(await reopened.changedAt()).toBe(now())
  })
})

describe('a copy joining a document’s room', () => {
  async function room(name: string, change?: (doc: Y.Doc) => void) {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    const collection = await createCollection(db, ana, 'Household')
    const storage = memoryStorage()
    await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
    const sockets: FakeSocket[] = []
    const ctx = { id: { name }, storage, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => sockets, waitUntil: () => {} }
    const room = new Room(ctx as never, { DB: db } as never)
    await room.fetch(new Request('https://room.internal/', { method: 'GET' }))
    if (change) {
      ;(room as unknown as { document: Y.Doc }).document.transact(() => change((room as unknown as { document: Y.Doc }).document))
      await (room as unknown as { history: History }).history.flush()
    }
    const socket = new FakeSocket()
    socket.attachment = { __pk: { id: 'ana-0', tags: ['ana-0'] }, __user: null }
    sockets.push(socket)
    const connection = [...room.getConnections()].find((each) => each.id === 'ana-0')!
    const request = new Request(`https://room.internal/parties/room/${name}?collection=${collection.id}`, {
      headers: { [USER_HEADERS.id]: ana, [USER_HEADERS.email]: 'ana@example.com', [ACCESS_HEADERS.role]: 'reader' },
    })
    await room.onConnect(connection as never, { request } as never)
    return socket.received.filter((message): message is string => typeof message === 'string' && message.startsWith('__YPS:changed:'))
  }

  it('is told when the document last changed, a reader too', async () => {
    const before = Date.now()
    const told = await room('document_dated', (doc) => addRecord(doc))
    expect(told).toHaveLength(1)
    const at = JSON.parse(told[0]!.slice('__YPS:changed:'.length)) as number
    expect(at).toBeGreaterThanOrEqual(before)
    expect(at).toBeLessThanOrEqual(Date.now())
  })

  it('is told null for a document with no change', async () => {
    expect(await room('document_new')).toEqual(['__YPS:changed:null'])
  })

  it('of a collection’s list is told nothing of it', async () => {
    expect(await room('collection_c1')).toEqual([])
  })
})

describe('a person asking when a document last changed', () => {
  let env: Env
  const asked: unknown[] = []
  let answer: unknown = 1_700_000_123_000

  beforeEach(async () => {
    const db = migratedDatabase()
    await addUser(db, 'ana')
    await addUser(db, 'ben')
    const household = await createCollection(db, 'ana', 'Household')
    await resolveRoomAccess(db, 'ana', 'document_first', household.id)
    const bens = await createCollection(db, 'ben', 'Ben’s')
    await resolveRoomAccess(db, 'ben', 'document_bens', bens.id)
    asked.length = 0
    answer = 1_700_000_123_000
    env = {
      DB: db,
      APP_URL: 'https://planner.example.com',
      Room: {
        idFromName: (name: string) => name,
        get: (name: string) => ({
          fetch: async (request: Request) => {
            asked.push({ room: name, call: await request.json() })
            return Response.json({ result: answer })
          },
        }),
      },
    } as unknown as Env
  })

  const changed = (room: string, method = 'GET') => worker.fetch(new Request(`https://planner.example.com/api/rooms/${room}/changed`, { method }), env, { waitUntil: () => {} } as unknown as ExecutionContext)

  it('is answered from the document’s room', async () => {
    const response = await changed('document_first')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ changedAt: 1_700_000_123_000 })
    expect(asked).toEqual([{ room: 'document_first', call: { call: 'last_changed' } }])
  })

  it('is answered null for a document with no change yet', async () => {
    answer = null
    expect(await (await changed('document_first')).json()).toEqual({ changedAt: null })
  })

  it('is refused for a document in a collection the person is not a member of, without asking its room', async () => {
    expect((await changed('document_bens')).status).toBe(404)
    expect((await changed(`collection_x`)).status).toBe(404)
    expect(asked).toEqual([])
  })

  it('is only read', async () => {
    expect((await changed('document_first', 'POST')).status).toBe(405)
    expect(asked).toEqual([])
  })
})
