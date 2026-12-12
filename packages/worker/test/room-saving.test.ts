import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { CAPS, NOT_TAKING, recordDocumentBytes } from '../src/limits'
import { ACCESS_HEADERS, Room, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, LOOK_AGAIN_MESSAGE, NEW_LEDGER } from '../src/room-ledger'
import { addMember, addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket, syncMessage, UPDATE } from './room-harness'

// The room re-checks each open copy's session when the Worker asks it to look again; each copy's cookie names whose it is, signed in.
vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getAuth: () => ({ api: { getSession: async ({ headers }: { headers: Headers }) => ({ user: { id: headers.get('cookie')!.split('=')[1] } }) } }),
}))

const TOLD = /^__YPS:saving:/

/** A room for a second document of ana's, which ben may read, whose first document fills the collection when `refuse` is called. */
async function scene() {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const collection = await createCollection(db, ana, 'Household')
  const ben = await addUser(db, 'ben')
  await addMember(db, collection.id, ben, 'reader')
  await resolveRoomAccess(db, ana, 'document_first', collection.id)
  await resolveRoomAccess(db, ana, 'document_second', collection.id)
  const storage = memoryStorage()
  // Checked just now, so no change sets off a session check of its own.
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
  await room.fetch(new Request('https://room.internal/', { method: 'GET' }))

  let opened = 0
  async function open(role: 'editor' | 'reader') {
    const id = `copy-${++opened}`
    const socket = new FakeSocket()
    socket.attachment = { __pk: { id, tags: [id] }, __user: null }
    sockets.push(socket)
    const connection = [...room.getConnections()].find((each) => each.id === id)!
    const user = role === 'editor' ? ana : ben
    const request = new Request('https://room.internal/parties/room/document_second', {
      headers: { [USER_HEADERS.id]: user, [USER_HEADERS.email]: `${user}@example.test`, [ACCESS_HEADERS.role]: role, cookie: `session_token=${user}` },
    })
    await room.onConnect(connection as never, { request } as never)
    const doc = new Y.Doc()
    return {
      /** What the room has told this copy about saving, in order. */
      told: () => socket.received.filter((message): message is string => typeof message === 'string' && TOLD.test(message)).map((message) => JSON.parse(message.replace(TOLD, ''))),
      lookAgain: () => room.webSocketMessage(socket as never, `__YPS:${LOOK_AGAIN_MESSAGE}`),
      async type(text: string) {
        const before = Y.encodeStateVector(doc)
        doc.getText('t').insert(doc.getText('t').length, text)
        await room.webSocketMessage(socket as never, syncMessage(UPDATE, Y.encodeStateAsUpdate(doc, before)))
      },
    }
  }

  return {
    db,
    room,
    open,
    refuse: () => recordDocumentBytes(db, 'document_first', CAPS.storageBytesPerCollection + 1),
    allow: () => recordDocumentBytes(db, 'document_first', 0),
    /** Ask the room to look again, as the Worker does after a move or after something in the collection is freed. */
    recheck: () => room.fetch(new Request('https://room.internal/', { method: 'POST' })),
  }
}

const collectionFull = { taking: false, reason: 'collection', message: NOT_TAKING.collection }
const documentFull = { taking: false, reason: 'document', message: NOT_TAKING.document }

describe('telling an open copy whether its changes are taken', () => {
  it('tells an editor that connects to a full collection why, and a reader nothing', async () => {
    const { open, refuse } = await scene()
    await refuse()
    const editor = await open('editor')
    const reader = await open('reader')
    expect(editor.told()).toEqual([collectionFull])
    expect(reader.told()).toEqual([])
  })

  it('tells a copy that connects while changes are taken nothing, as it starts out saving', async () => {
    const { open } = await scene()
    expect((await open('editor')).told()).toEqual([])
  })

  it('tells a connected editor when the room stops taking changes and when it takes them again, once each', async () => {
    const { open, refuse, allow, recheck } = await scene()
    const editor = await open('editor')
    const reader = await open('reader')
    await refuse()
    await recheck()
    await editor.type('held')
    await recheck()
    expect(editor.told()).toEqual([collectionFull])

    await allow()
    await recheck()
    expect(editor.told()).toEqual([collectionFull, { taking: true }])
    expect(reader.told()).toEqual([])
  })

  it('tells an editor its document holds more than a room takes changes to, once it does, and a reader nothing', async () => {
    const { room, open } = await scene()
    const editor = await open('editor')
    const reader = await open('reader')
    room.document.getText('t').insert(0, 'x'.repeat(CAPS.documentBackstopBytes))
    expect(editor.told()).toEqual([])
    await editor.type('x')
    expect(editor.told()).toEqual([documentFull])
    expect(reader.told()).toEqual([])
  })
})

describe('a copy asking the room to look again as its tab comes back into view', () => {
  it('has a room that takes no changes look again, and tell the copy once it takes them', async () => {
    const { open, refuse, allow } = await scene()
    await refuse()
    const editor = await open('editor')
    await editor.type('held')
    await allow()
    expect(editor.told()).toEqual([collectionFull])
    await editor.lookAgain()
    expect(editor.told()).toEqual([collectionFull, { taking: true }])
  })

  it('asks nothing of the database while the room takes changes, nor for a reader', async () => {
    const { db, open, refuse, allow } = await scene()
    const editor = await open('editor')
    const asked = vi.spyOn(db, 'prepare')
    await editor.lookAgain()
    expect(asked).not.toHaveBeenCalled()

    await refuse()
    const reader = await open('reader')
    await allow()
    asked.mockClear()
    await reader.lookAgain()
    expect(asked).not.toHaveBeenCalled()
  })
})

describe('an agent’s change', () => {
  // A save the library starts on its own timer marks the change saved before it is stored, and a save asked for meanwhile finds nothing to do.
  it.todo('is answered only once it is stored, even while a save the library timed is under way')
})
