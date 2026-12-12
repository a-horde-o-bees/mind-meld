import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { CAPS, recordDocumentBytes } from '../src/limits'
import { ACCESS_HEADERS, DocRoom, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'

// partyserver reads a socket's attachment through the Workers runtime's
// WebSocket, which Node's lacks.
const runtime = globalThis.WebSocket as unknown as { READY_STATE_OPEN: number; prototype: Record<string, unknown> }
runtime.READY_STATE_OPEN = 1
runtime.prototype.serializeAttachment = function (this: FakeSocket, attachment: unknown) {
  this.attachment = structuredClone(attachment)
}
runtime.prototype.deserializeAttachment = function (this: FakeSocket) {
  return this.attachment
}

class FakeSocket {
  readyState = 1
  attachment: unknown
  received: (string | Uint8Array)[] = []
  read = 0
  send(message: string | ArrayBuffer | Uint8Array) {
    this.received.push(typeof message === 'string' ? message : new Uint8Array(message))
  }
  close() {
    this.readyState = 3
  }
}

const SYNC = 0
const STEP_1 = 0
const STEP_2 = 1
const UPDATE = 2

function varUint(value: number): number[] {
  const bytes: number[] = []
  for (; value >= 0x80; value = Math.floor(value / 128)) bytes.push((value & 0x7f) | 0x80)
  bytes.push(value)
  return bytes
}

function syncMessage(kind: number, payload: Uint8Array): Uint8Array {
  return Uint8Array.from([SYNC, kind, ...varUint(payload.byteLength), ...payload])
}

/** The kind and payload of a sync message, or null for anything else. */
function readSync(message: string | Uint8Array): { kind: number; payload: Uint8Array } | null {
  if (typeof message === 'string' || message[0] !== SYNC) return null
  let at = 2
  let length = 0
  for (let shift = 0; ; shift += 7) {
    const byte = message[at++]!
    length += (byte & 0x7f) * 2 ** shift
    if (byte < 0x80) break
  }
  return { kind: message[1]!, payload: message.subarray(at, at + length) }
}

/** A room for a second document of ana's, with copies of it open as a browser's provider would hold them. */
async function scene() {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const collection = await createCollection(db, ana, 'Household')
  await resolveRoomAccess(db, ana, 'doc_first', collection.id)
  await resolveRoomAccess(db, ana, 'doc_second', collection.id)
  const storage = memoryStorage()
  // Checked just now, so no change sets off a session check this harness has no auth for.
  await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
  const sockets: FakeSocket[] = []
  const ctx = {
    id: { name: 'doc_second' },
    storage,
    blockConcurrencyWhile: (run: () => unknown) => run(),
    getWebSockets: () => sockets,
    waitUntil: () => {},
  }
  const room = new DocRoom(ctx as never, { DB: db } as never)
  // Any request starts the room.
  await room.fetch(new Request('https://room.internal/', { method: 'GET' }))

  let opened = 0
  async function open(role: 'editor' | 'reader') {
    const id = `copy-${++opened}`
    const socket = new FakeSocket()
    socket.attachment = { __pk: { id, tags: [id] }, __user: null }
    sockets.push(socket)
    const connection = [...room.getConnections()].find((each) => each.id === id)!
    const request = new Request(`https://room.internal/parties/doc-room/doc_second`, {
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
    refuse: () => recordDocumentBytes(db, 'doc_first', CAPS.storageBytesPerAccount + 1),
    allow: () => recordDocumentBytes(db, 'doc_first', 0),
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
