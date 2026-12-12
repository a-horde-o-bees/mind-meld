import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { createCollection, moveDocument, resolveRoomAccess } from '../src/collections'
import { CAPS, recordDocumentBytes } from '../src/limits'
import { ACCESS_HEADERS, Room, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket, readSync, STEP_1, STEP_2, syncMessage, UPDATE } from './room-harness'

// The room re-checks each open copy's session when the Worker tells it of a move; every copy here is ana's, signed in.
vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getAuth: () => ({ api: { getSession: async () => ({ user: { id: 'ana' } }) } }),
}))

/** A room for a second document of ana's, with copies of it open as a browser's provider would hold them. */
async function scene() {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const collection = await createCollection(db, ana, 'Household')
  await resolveRoomAccess(db, ana, 'document_first', collection.id)
  await resolveRoomAccess(db, ana, 'document_second', collection.id)
  const storage = memoryStorage()
  // Checked just now, so no change sets off a session check this harness has no auth for.
  await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
  const sockets: FakeSocket[] = []
  const ctx = {
    id: { name: 'document_second' },
    storage,
    blockConcurrencyWhile: (run: () => unknown) => run(),
    getWebSockets: () => sockets,
    waitUntil: () => {},
  }
  const room = new Room(ctx as never, { DB: db } as never)
  // Any request starts the room.
  await room.fetch(new Request('https://room.internal/', { method: 'GET' }))

  let opened = 0
  async function open(role: 'editor' | 'reader') {
    const id = `copy-${++opened}`
    const socket = new FakeSocket()
    socket.attachment = { __pk: { id, tags: [id] }, __user: null }
    sockets.push(socket)
    const connection = [...room.getConnections()].find((each) => each.id === id)!
    const request = new Request(`https://room.internal/parties/room/document_second`, {
      headers: { [USER_HEADERS.id]: ana, [USER_HEADERS.email]: 'ana@example.test', [ACCESS_HEADERS.role]: role },
    })
    await room.onConnect(connection as never, { request } as never)
    const doc = new Y.Doc()
    const copy = {
      doc,
      socket,
      /** Read what the room sent, answering each ask with what this copy holds past it, as the provider does. */
      async answer() {
        while (socket.read < socket.received.length) {
          const sync = readSync(socket.received[socket.read++]!)
          if (!sync) continue
          if (sync.kind === STEP_1) await room.webSocketMessage(socket as never, syncMessage(STEP_2, Y.encodeStateAsUpdate(doc, sync.payload)))
          else Y.applyUpdate(doc, sync.payload, 'room')
        }
      },
      /** Type into this copy and send the change once, as the provider does. */
      async type(text: string) {
        const before = Y.encodeStateVector(doc)
        doc.getText('t').insert(doc.getText('t').length, text)
        await room.webSocketMessage(socket as never, syncMessage(UPDATE, Y.encodeStateAsUpdate(doc, before)))
      },
      asks() {
        return socket.received.filter((message) => readSync(message)?.kind === STEP_1).length
      },
    }
    await copy.answer()
    return copy
  }

  return {
    room,
    open,
    text: () => room.document.getText('t').toString(),
    refuse: () => recordDocumentBytes(db, 'document_first', CAPS.storageBytesPerCollection + 1),
    allow: () => recordDocumentBytes(db, 'document_first', 0),
    /** Move the document to a collection of its own, and tell its room as the Worker does after a move. */
    async moveOut() {
      await moveDocument(db, ana, 'document_second', (await createCollection(db, ana, 'Work')).id)
      expect((await room.fetch(new Request('https://room.internal/', { method: 'POST' }))).status).toBe(204)
    },
  }
}

describe('a room that takes changes again', () => {
  it('asks each open copy for what it lacks', async () => {
    const { open, refuse, allow } = await scene()
    await refuse()
    const first = await open('editor')
    await first.type('M1')
    const asked = first.asks()
    await allow()
    await open('editor')
    expect(first.asks()).toBe(asked + 1)
  })

  it('takes what a copy held back while it refused, without that copy reconnecting, and its changes after', async () => {
    const { open, text, refuse, allow } = await scene()
    await refuse()
    const first = await open('editor')
    await first.type('M1')
    expect(text()).toBe('')

    await allow()
    const second = await open('editor')
    await first.answer()
    await second.answer()
    expect(text()).toBe('M1')
    expect(second.doc.getText('t').toString()).toBe('M1')

    await first.type('M2')
    await second.answer()
    expect(text()).toBe('M1M2')
    expect(second.doc.getText('t').toString()).toBe('M1M2')
  })

  it('takes what a copy held back once its document is moved out of the full collection, with no copy reconnecting', async () => {
    const { open, text, refuse, moveOut } = await scene()
    await refuse()
    const first = await open('editor')
    await first.type('M1')
    expect(text()).toBe('')

    await moveOut()
    await first.answer()
    expect(text()).toBe('M1')
  })

  it('still drops what a reader holds when it answers', async () => {
    const { open, text, refuse, allow } = await scene()
    await refuse()
    const writer = await open('editor')
    const reader = await open('reader')
    await writer.type('W')
    await reader.type('R')

    await allow()
    await open('editor')
    expect(reader.asks()).toBeGreaterThan(1)
    await reader.answer()
    await writer.answer()
    expect(text()).toBe('W')
  })

  it('asks nobody when nothing was turned away', async () => {
    const { open, refuse, allow } = await scene()
    await refuse()
    const reader = await open('reader')
    await reader.type('R')
    const asked = reader.asks()
    await allow()
    await open('editor')
    expect(reader.asks()).toBe(asked)
  })
})
