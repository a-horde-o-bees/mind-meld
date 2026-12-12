import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { ACCESS_HEADERS, AGENT_PATH, DocRoom, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket, readSync, STEP_1, STEP_2, syncMessage } from './room-harness'

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getAuth: () => ({ api: { getSession: async () => ({ user: { id: 'ana' } }) } }),
}))

/** A room with a copy of its document open, as a browser holds one, and an agent asking it. */
async function scene() {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const collection = await createCollection(db, ana, 'Household')
  await resolveRoomAccess(db, ana, 'doc_one', collection.id)
  const storage = memoryStorage()
  await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
  const sockets: FakeSocket[] = []
  const ctx = { id: { name: 'doc_one' }, storage, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => sockets, waitUntil: () => {} }
  const room = new DocRoom(ctx as never, { DB: db } as never)
  await room.fetch(new Request('https://room.internal/', { method: 'GET' }))

  let opened = 0
  async function open() {
    const id = `copy-${++opened}`
    const socket = new FakeSocket()
    socket.attachment = { __pk: { id, tags: [id] }, __user: null }
    sockets.push(socket)
    const connection = [...room.getConnections()].find((each) => each.id === id)!
    const request = new Request('https://room.internal/parties/doc-room/doc_one', { headers: { [USER_HEADERS.id]: ana, [USER_HEADERS.email]: 'ana@example.test', [ACCESS_HEADERS.role]: 'editor' } })
    await room.onConnect(connection as never, { request } as never)
    const doc = new Y.Doc()
    const answer = async () => {
      while (socket.read < socket.received.length) {
        const sync = readSync(socket.received[socket.read++]!)
        if (!sync) continue
        if (sync.kind === STEP_1) await room.webSocketMessage(socket as never, syncMessage(STEP_2, Y.encodeStateAsUpdate(doc, sync.payload)))
        else Y.applyUpdate(doc, sync.payload, 'room')
      }
    }
    await room.webSocketMessage(socket as never, syncMessage(STEP_1, Y.encodeStateVector(doc)))
    await answer()
    return { doc, socket, answer }
  }

  const agent = async (body: Record<string, unknown>) => {
    const response = await room.fetch(new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify({ people: {}, ...body }), headers: { [USER_HEADERS.id]: ana } }))
    return { status: response.status, body: (await response.json()) as { result?: unknown; error?: string } }
  }
  const steps = async () => ((await agent({ call: 'history' })).body.result as { steps: unknown[] }).steps.length
  return { room, open, agent, steps }
}

describe('an agent’s list that is only asked about, refused or held for its consequences', () => {
  it('leaves the room’s document, its history and every open copy as they were, and a kept one reaches them once', async () => {
    const { room, open, agent, steps } = await scene()
    const ana = await open()
    const made = await agent({ call: 'change', changes: [{ op: 'add_table', name: 'Tasks', as: 't' }, { op: 'add_field', table: '@t', name: 'Name', kind: 'text' }] })
    expect(made.status).toBe(200)
    const [table, field] = (made.body.result as { id: string }[]).map((each) => each.id) as [string, string]
    await agent({ call: 'change', changes: [{ op: 'add_record', table, values: { [field]: 'Sweep' } }] })
    await ana.answer()
    const before = Y.encodeStateAsUpdate(room.document)
    const recorded = await steps()
    const sent = ana.socket.received.length

    expect((await agent({ call: 'what_if', changes: [{ op: 'add_record', table, values: { [field]: 'Mop' } }] })).body.result).toMatchObject({ would: 'go_through' })
    expect((await agent({ call: 'change', changes: [{ op: 'add_record', table, values: { [field]: 'Mop' } }, { op: 'set_values', record: 'nobody', values: {} }] })).status).toBe(400)
    expect((await agent({ call: 'change', changes: [{ op: 'delete_table', table }] })).body.error).toMatch(/Repeat the call with "confirm": true/)
    expect((await agent({ call: 'what_if', changes: [{ op: 'delete_table', table }] })).body.result).toMatchObject({ would: 'need_accepting' })

    expect(Y.encodeStateAsUpdate(room.document)).toEqual(before)
    expect(await steps()).toBe(recorded)
    expect(ana.socket.received.slice(sent)).toEqual([])
    const late = await open()
    expect(late.doc.getMap('records').toJSON()).toEqual(room.document.getMap('records').toJSON())

    expect((await agent({ call: 'change', changes: [{ op: 'add_record', table, values: { [field]: 'Mop' } }] })).status).toBe(200)
    expect(ana.socket.received.slice(sent).filter((message) => readSync(message)?.kind === 2)).toHaveLength(1)
    expect(await steps()).toBe(recorded + 1)
    await ana.answer()
    expect(ana.doc.getMap('records').toJSON()).toEqual(room.document.getMap('records').toJSON())
  })
})
