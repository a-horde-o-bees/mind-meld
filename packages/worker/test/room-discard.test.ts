import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { CAPS, recordDocumentBytes } from '../src/limits'
import { ACCESS_HEADERS, DISCARD_PATH, Room, SIZES_PATH, USER_HEADERS, type DiscardAnswer } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import type { HistorySizes } from '../src/saved-document'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket, readSync, STEP_1, STEP_2, syncMessage, UPDATE } from './room-harness'

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getAuth: () => ({ api: { getSession: async () => ({ user: { id: 'ana' } }) } }),
}))

/** The room of ana's second document in Household, which also holds her first, with copies of it open as a browser's provider holds them. */
async function scene() {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const collection = await createCollection(db, ana, 'Household')
  await resolveRoomAccess(db, ana, 'document_first', collection.id)
  await resolveRoomAccess(db, ana, 'document_second', collection.id)
  const storage = memoryStorage()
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
    const copy = {
      doc,
      async answer() {
        while (socket.read < socket.received.length) {
          const sync = readSync(socket.received[socket.read++]!)
          if (!sync) continue
          if (sync.kind === STEP_1) await room.webSocketMessage(socket as never, syncMessage(STEP_2, Y.encodeStateAsUpdate(doc, sync.payload)))
          else Y.applyUpdate(doc, sync.payload, 'room')
        }
      },
      /** Type into this copy, send the change once, and let the room save it. */
      async type(text: string) {
        const before = Y.encodeStateVector(doc)
        doc.getText('t').insert(doc.getText('t').length, text)
        await room.webSocketMessage(socket as never, syncMessage(UPDATE, Y.encodeStateAsUpdate(doc, before)))
        await room.onSave()
      },
    }
    // A provider asks for what the room holds as it connects.
    await room.webSocketMessage(socket as never, syncMessage(STEP_1, Y.encodeStateVector(doc)))
    await copy.answer()
    return copy
  }

  const stored = async () => ((await room.fetch(new Request(`https://room.internal${SIZES_PATH}`))).json() as Promise<HistorySizes>)
  const recorded = async (room: string) => (await db.prepare(`select "bytes" from "document" where "room" = ?`).bind(room).first<{ bytes: number }>())!.bytes
  return {
    room,
    open,
    recorded,
    text: () => room.document.getText('t').toString(),
    /** Fill the collection so that, with what this document stores now recorded, it is over its storage by one byte. */
    async fill() {
      const bytes = (await stored()).stored
      await recordDocumentBytes(db, 'document_second', bytes)
      await recordDocumentBytes(db, 'document_first', CAPS.storageBytesPerCollection - bytes + 1)
    },
    async discard(before: number): Promise<DiscardAnswer> {
      const response = await room.fetch(new Request(`https://room.internal${DISCARD_PATH}`, { method: 'POST', body: JSON.stringify({ before }) }))
      expect(response.status).toBe(200)
      return response.json()
    },
    sizes: stored,
  }
}

describe('a room asked to discard its history', () => {
  it('discards while its collection is full, records its new size at once, and takes what an open copy held back', async () => {
    const { open, text, fill, discard, recorded } = await scene()
    const writer = await open()
    for (const word of ['one ', 'two ', 'three ']) await writer.type(word)
    await fill()
    const held = await open()
    await held.answer()
    await held.type('held')
    expect(text()).toBe('one two three ')

    const answer = await discard(Date.now() + 1)

    expect(answer.reopened).toBe(true)
    expect(answer.storedAfter).toBeLessThan(answer.storedBefore)
    expect(await recorded('document_second')).toBe(answer.storedAfter)
    await held.answer()
    expect(text()).toBe('one two three held')
  })

  it('says it reopened nothing when its collection was not full', async () => {
    const { open, discard } = await scene()
    const writer = await open()
    await writer.type('one')
    expect((await discard(Date.now() + 1)).reopened).toBe(false)
  })

  it('leaves the live document as it is for every open copy', async () => {
    const { open, text, discard } = await scene()
    const writer = await open()
    await writer.type('kept')
    const watching = await open()
    await discard(Date.now() + 1)
    await writer.type(' and more')
    await watching.answer()
    expect(text()).toBe('kept and more')
    expect(watching.doc.getText('t').toString()).toBe('kept and more')
  })

  it('records what it stores as it answers its figures, so they agree with what its collection is counted as storing', async () => {
    const { open, sizes, recorded } = await scene()
    const writer = await open()
    await writer.type('one ')
    const first = await recorded('document_second')
    // A small change soon after the last is not reported to the database on its own.
    await writer.type('two ')
    expect(await recorded('document_second')).toBe(first)
    const answer = await sizes()
    expect(answer.stored).toBeGreaterThan(first)
    expect(await recorded('document_second')).toBe(answer.stored)
  })

  it('answers figures that add up to what it stores, and fall to what no discard frees', async () => {
    const { open, discard, sizes } = await scene()
    const writer = await open()
    for (const word of ['one ', 'two ']) await writer.type(word)
    const before = await sizes()
    expect(before.contents + before.days.reduce((sum, day) => sum + day.bytes!, 0)).toBe(before.stored)

    const { storedAfter } = await discard(Date.now() + 1)
    expect(storedAfter).toBe(before.contents)
    expect(await sizes()).toEqual({ stored: storedAfter, contents: storedAfter, days: [], complete: true })
  })
})
