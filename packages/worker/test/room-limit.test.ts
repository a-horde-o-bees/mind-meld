import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { CHANGE_TOO_LARGE, DOCUMENT_BACKSTOP, DOCUMENT_FULL, DOCUMENT_LIMIT, sizeOf } from '@mind-meld/document/collab/fullness'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { CAPS, NOT_TAKING, recordDocumentBytes } from '../src/limits'
import { ACCESS_HEADERS, AGENT_PATH, Room, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, LOOK_AGAIN_MESSAGE, NEW_LEDGER } from '../src/room-ledger'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket, readSync, STEP_1, STEP_2, syncMessage, UPDATE } from './room-harness'

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getAuth: () => ({ api: { getSession: async () => ({ user: { id: 'ana' } }) } }),
}))

const MB = 1024 * 1024
/** What a copy may start a document with, well short of its limit. */
const START = DOCUMENT_LIMIT / 2
/** What takes a document from `START` past its backstop. */
const OVERSHOOT = DOCUMENT_BACKSTOP - START + 1000
const TOLD = /^__YPS:saving:/

/** A room for a second document of ana's, whose first document fills the collection when `refuse` is called, with copies of it open as a browser's provider holds them. */
async function scene(stored?: ReturnType<typeof memoryStorage>) {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const collection = await createCollection(db, ana, 'Household')
  await resolveRoomAccess(db, ana, 'document_first', collection.id)
  await resolveRoomAccess(db, ana, 'document_second', collection.id)
  const storage = stored ?? memoryStorage()
  // Checked just now, so no change sets off a session check of its own.
  await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
  const sockets: FakeSocket[] = []
  const ctx = { id: { name: 'document_second' }, storage, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => sockets, waitUntil: () => {} }
  const room = new Room(ctx as never, { DB: db } as never)
  await room.fetch(new Request('https://room.internal/', { method: 'GET' }))

  let opened = 0
  async function open() {
    const id = `copy-${++opened}`
    const socket = new FakeSocket()
    socket.attachment = { __pk: { id, tags: [id] }, __user: null }
    sockets.push(socket)
    const connection = [...room.getConnections()].find((each) => each.id === id)!
    const request = new Request('https://room.internal/parties/room/document_second', {
      headers: { [USER_HEADERS.id]: ana, [USER_HEADERS.email]: 'ana@example.test', [ACCESS_HEADERS.role]: 'editor' },
    })
    await room.onConnect(connection as never, { request } as never)
    const doc = new Y.Doc()
    const text = doc.getText('t')
    const send = async (change: () => void) => {
      const before = Y.encodeStateVector(doc)
      change()
      await room.webSocketMessage(socket as never, syncMessage(UPDATE, Y.encodeStateAsUpdate(doc, before)))
    }
    const copy = {
      doc,
      /** Read what the room sent, answering each ask with what this copy holds past it, as the provider does. */
      async answer() {
        while (socket.read < socket.received.length) {
          const sync = readSync(socket.received[socket.read++]!)
          if (!sync) continue
          if (sync.kind === STEP_1) await room.webSocketMessage(socket as never, syncMessage(STEP_2, Y.encodeStateAsUpdate(doc, sync.payload)))
          else Y.applyUpdate(doc, sync.payload, 'room')
        }
      },
      type: (added: string) => send(() => text.insert(text.length, added)),
      remove: (from: number, length: number) => send(() => text.delete(from, length)),
      asks: () => socket.received.filter((message) => readSync(message)?.kind === STEP_1).length,
      lookAgain: () => room.webSocketMessage(socket as never, `__YPS:${LOOK_AGAIN_MESSAGE}`),
      told: () => socket.received.filter((message): message is string => typeof message === 'string' && TOLD.test(message)).map((message) => JSON.parse(message.replace(TOLD, '')) as unknown),
    }
    // As the provider does on connecting: ask for what the room holds, and answer what it asks.
    await room.webSocketMessage(socket as never, syncMessage(STEP_1, Y.encodeStateVector(doc)))
    await copy.answer()
    return copy
  }

  const agent = async (body: Record<string, unknown>) => {
    const response = await room.fetch(new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify({ people: {}, ...body }), headers: { [USER_HEADERS.id]: ana } }))
    return { status: response.status, body: (await response.json()) as { result?: unknown; error?: string } }
  }

  return {
    room,
    storage,
    open,
    agent,
    text: () => room.document.getText('t').toString(),
    bytes: () => Y.encodeStateAsUpdate(room.document).byteLength,
    refuse: () => recordDocumentBytes(db, 'document_first', CAPS.storageBytesPerCollection + 1),
  }
}

const told = (reason: keyof typeof NOT_TAKING) => ({ taking: false, reason, message: NOT_TAKING[reason] })

describe('a room short of its backstop', () => {
  it('takes no single message that would take the document past its backstop, and tells that copy alone why', async () => {
    const { open, text, bytes } = await scene()
    const ana = await open()
    const other = await open()
    await ana.type('a'.repeat(START))
    expect(text().length).toBe(START)
    await ana.type('b'.repeat(OVERSHOOT))
    expect(text().length).toBe(START)
    expect(bytes()).toBeLessThanOrEqual(DOCUMENT_BACKSTOP)
    expect(ana.told()).toEqual([told('change')])
    expect(other.told()).toEqual([])
  })

  it('asks a copy it turned away for what it lacks once that copy removes something, and takes what is left', async () => {
    const { open, text } = await scene()
    const ana = await open()
    await ana.type('a'.repeat(START))
    await ana.type('b'.repeat(OVERSHOOT))
    await ana.remove(START, OVERSHOOT)
    await ana.answer()
    await ana.type('c')
    expect(text()).toBe(`${'a'.repeat(START)}c`)
    expect(ana.told()).toEqual([told('change'), { taking: true }])
  })

  it('asks a copy it turned away for what it lacks when its tab comes back into view', async () => {
    const { open } = await scene()
    const ana = await open()
    await ana.type('a'.repeat(START))
    await ana.type('b'.repeat(OVERSHOOT))
    const asked = ana.asks()
    await ana.lookAgain()
    expect(ana.asks()).toBe(asked + 1)
  })

  it('takes every change of copies that each stayed within the limit while apart, past the limit, and tells nobody it is not saving', async () => {
    const { open, text, room } = await scene()
    const ana = await open()
    const apart = (DOCUMENT_BACKSTOP - DOCUMENT_LIMIT) / 2
    await ana.type('a'.repeat(DOCUMENT_LIMIT - apart))
    const ben = await open()
    await ana.type('b'.repeat(apart))
    await ben.type('c'.repeat(apart))
    expect(text().length).toBe(DOCUMENT_LIMIT + apart)
    expect(sizeOf(room.document).fullness().full).toBe(true)
    expect(ana.told()).toEqual([])
    expect(ben.told()).toEqual([])
  })

  it('starts a new document with nothing that alone passes its limit', async () => {
    const { open, text } = await scene()
    const ana = await open()
    await ana.type('a'.repeat(DOCUMENT_LIMIT + 1000))
    expect(text()).toBe('')
    expect(ana.told()).toEqual([told('change')])
  })
})

describe('a room woken with a document stored past its limit and short of its backstop', () => {
  it('takes every change, reads full, and tells nobody it is not saving', async () => {
    const before = await scene()
    before.room.document.getText('t').insert(0, 'a'.repeat((DOCUMENT_LIMIT + DOCUMENT_BACKSTOP) / 2))
    await before.room.onSave()
    const { room, open, text } = await scene(before.storage)
    expect(sizeOf(room.document).fullness().full).toBe(true)
    const ana = await open()
    await ana.remove(0, MB)
    await ana.type('b')
    expect(text()).toBe(`${'a'.repeat((DOCUMENT_LIMIT + DOCUMENT_BACKSTOP) / 2 - MB)}b`)
    expect(ana.told()).toEqual([])
  })
})

describe('a room at its backstop', () => {
  it('takes only removals, and takes the rest again once removals bring it under, asking for what it turned away', async () => {
    const { room, open, text } = await scene()
    room.document.getText('t').insert(0, 'a'.repeat(DOCUMENT_BACKSTOP + 1000))
    const ana = await open()
    expect(ana.told()).toEqual([told('document')])
    await ana.type('held')
    expect(text().endsWith('held')).toBe(false)
    await ana.remove(0, 2 * MB)
    expect(text().length).toBe(DOCUMENT_BACKSTOP + 1000 - 2 * MB)
    expect(ana.told()).toEqual([told('document'), { taking: true }])
    await ana.answer()
    expect(text().endsWith('held')).toBe(true)
  })

  it('wakes with a document stored past its backstop, as one kept under larger numbers is, and takes a removal from it', async () => {
    const before = await scene()
    before.room.document.getText('t').insert(0, 'a'.repeat(DOCUMENT_BACKSTOP + 1000))
    await before.room.onSave()
    const { room, open, text, storage } = await scene(before.storage)
    expect(text().length).toBe(DOCUMENT_BACKSTOP + 1000)
    const ana = await open()
    expect(ana.told()).toEqual([told('document')])
    await ana.type('held')
    await ana.remove(0, MB)
    expect(text()).toBe('a'.repeat(DOCUMENT_BACKSTOP + 1000 - MB))
    await room.onSave()
    expect((await scene(storage)).text()).toBe('a'.repeat(DOCUMENT_BACKSTOP + 1000 - MB))
  })

  it('shrinks at once by what a removal takes away', async () => {
    const { room, open, bytes } = await scene()
    room.document.getText('t').insert(0, 'a'.repeat(DOCUMENT_BACKSTOP + 1000))
    const before = bytes()
    const ana = await open()
    await ana.remove(0, MB)
    expect(bytes()).toBeLessThan(before - MB + 100)
  })
})

describe('a room whose collection is full', () => {
  it('takes removals from an editor and drops what adds', async () => {
    const { room, open, text, refuse } = await scene()
    room.document.getText('t').insert(0, 'hello world')
    await refuse()
    const ana = await open()
    expect(ana.told()).toEqual([told('collection')])
    await ana.type('!')
    await ana.remove(0, 6)
    expect(text()).toBe('world')
  })
})

describe("an agent's change to a full document or collection", () => {
  async function withRecord() {
    const world = await scene()
    const made = await world.agent({ call: 'change', changes: [{ op: 'add_table', name: 'Chores', as: 't' }, { op: 'add_field', table: '@t', name: 'Name', kind: 'text', as: 'name' }, { op: 'add_record', table: '@t', values: { '@name': 'Sweep' } }] })
    const [table, field, record] = (made.body.result as { id: string }[]).map((each) => each.id)
    return { ...world, table: table!, field: field!, record: record! }
  }

  it('removes from a document in a full collection, and is refused an addition in the same words a person is given', async () => {
    const { agent, refuse, table, field, record } = await withRecord()
    await refuse()
    const adding = [{ op: 'add_record', table }]
    expect(await agent({ call: 'change', changes: adding })).toEqual({ status: 400, body: { error: NOT_TAKING.collection } })
    expect(await agent({ call: 'what_if', changes: adding })).toEqual({ status: 200, body: { result: { would: 'refuse', message: NOT_TAKING.collection, reason: NOT_TAKING.collection } } })
    expect((await agent({ call: 'change', changes: [{ op: 'set_values', record, values: { [field]: null } }] })).status).toBe(200)
    expect((await agent({ call: 'change', changes: [{ op: 'delete_record', record }] })).status).toBe(200)
  })

  it('removes from a document at its limit, and is refused an addition, saying removing makes room', async () => {
    const { room, agent, table, record } = await withRecord()
    room.document.getText('t').insert(0, 'a'.repeat(DOCUMENT_LIMIT))
    expect(await agent({ call: 'change', changes: [{ op: 'add_record', table }] })).toEqual({ status: 400, body: { error: DOCUMENT_FULL } })
    expect((await agent({ call: 'change', changes: [{ op: 'delete_record', record }] })).status).toBe(200)
  })

  it('is refused a change that would itself take the document past its limit, and nothing of it is made', async () => {
    const { agent, table, field } = await withRecord()
    const big = { op: 'add_record', table, values: { [field]: 'a'.repeat(DOCUMENT_LIMIT) } }
    expect(await agent({ call: 'change', changes: [big] })).toEqual({ status: 400, body: { error: CHANGE_TOO_LARGE } })
    expect(((await agent({ call: 'records', query: { table } })).body.result as { total: number }).total).toBe(1)
  })

  it('reads how full the document is with its structure', async () => {
    const { room, agent } = await withRecord()
    const read = (await agent({ call: 'structure' })).body.result as { size: unknown }
    expect(read.size).toEqual({ bytes: Y.encodeStateAsUpdate(room.document).byteLength, limit: DOCUMENT_LIMIT, full: false })
  })
})
