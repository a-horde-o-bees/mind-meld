import { describe, expect, it, vi } from 'vitest'

vi.mock('yjs', async (original) => {
  const actual = await original<typeof import('yjs')>()
  return { ...actual, encodeStateAsUpdate: vi.fn(actual.encodeStateAsUpdate) }
})

import * as Y from 'yjs'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { History } from '../src/history'
import { CAPS } from '../src/limits'
import { AGENT_PATH, DocRoom, USER_HEADERS } from '../src/room'
import { SavedDocument } from '../src/saved-document'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'

const MB = 1024 * 1024
const encodes = vi.mocked(Y.encodeStateAsUpdate)

/** One room's storage, and the room waking over it. */
function world() {
  const store = memoryStorage()
  const wake = async () => {
    const doc = new Y.Doc()
    const history = new History(store)
    const saved = new SavedDocument(store, history, () => 'doc_a', () => {})
    await saved.load(doc)
    history.watch(doc, () => 'ana')
    return { doc, history, saved }
  }
  return { store, wake }
}

/** Text of `bytes` characters, different for each `seed`. */
const text = (bytes: number, seed: number) => `${seed} `.padEnd(bytes, String.fromCharCode(97 + (seed % 26)))

/** Rewrite the document's notes whole `times` times, each `bytes` long, saving each. */
async function rewrite(room: Awaited<ReturnType<ReturnType<typeof world>['wake']>>, bytes: number, times: number) {
  const notes = room.doc.getText('notes')
  for (let seed = 0; seed < times; seed++) {
    room.doc.transact(() => {
      notes.delete(0, notes.length)
      notes.insert(0, text(bytes, seed))
    })
    await room.saved.save(room.doc)
  }
}

const encodedHere = (doc: Y.Doc) => encodes.mock.calls.filter(([encoded]) => encoded === doc).length

describe('what one document may hold', () => {
  it('measures its contents, not its history: 2 MB of contents and well over 10 MB of history still take changes', async () => {
    const room = world()
    const awake = await room.wake()
    await rewrite(awake, 2 * MB, 7)
    expect(awake.saved.bytes).toBeGreaterThan(CAPS.documentBytes)
    expect(awake.saved.full(awake.doc, 0)).toBe(false)
    const woken = await room.wake()
    expect(woken.saved.bytes).toBeGreaterThan(CAPS.documentBytes)
    expect(woken.saved.full(woken.doc, 1000)).toBe(false)
  })

  it('stops taking changes once its contents pass the cap', async () => {
    const room = world()
    const awake = await room.wake()
    await rewrite(awake, CAPS.documentBytes + 1000, 1)
    expect(Y.encodeStateAsUpdate(awake.doc).byteLength).toBeGreaterThan(CAPS.documentBytes)
    expect(awake.saved.full(awake.doc, 0)).toBe(true)
    const woken = await room.wake()
    expect(woken.saved.full(woken.doc, 0)).toBe(true)
  })

  it('encodes nothing on a change while a bound on its contents is under the cap, and measures once until the next change', async () => {
    const room = world()
    const small = await room.wake()
    encodes.mockClear()
    for (let seed = 0; seed < 20; seed++) {
      small.doc.getText('notes').insert(0, text(100, seed))
      await small.saved.save(small.doc)
      expect(small.saved.full(small.doc, 100)).toBe(false)
    }
    expect(encodedHere(small.doc)).toBe(0)

    // Its history alone is no bound here, so the contents are measured once, and that measure bounds what follows.
    const large = await room.wake()
    await rewrite(large, 2 * MB, 7)
    encodes.mockClear()
    expect(large.saved.full(large.doc, 0)).toBe(false)
    expect(large.saved.full(large.doc, 0)).toBe(false)
    expect(encodedHere(large.doc)).toBe(1)
    for (let seed = 0; seed < 20; seed++) {
      large.doc.getText('other').insert(0, text(100, seed))
      await large.saved.save(large.doc)
      expect(large.saved.full(large.doc, 100)).toBe(false)
    }
    expect(encodedHere(large.doc)).toBe(1)
  })

  it('lets an agent change a room whose history passes the cap while its contents do not, and charges its collection for the history', async () => {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    const household = await createCollection(db, ana, 'Household')
    await resolveRoomAccess(db, ana, 'doc_a', household.id)
    const room = world()
    const before = await room.wake()
    await rewrite(before, 2 * MB, 7)
    const ctx = { id: { name: 'doc_a' }, storage: room.store, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => [], waitUntil: () => {} }
    const docRoom = new DocRoom(ctx as never, { DB: db } as never)
    const response = await docRoom.fetch(
      new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify({ call: 'change', changes: [{ op: 'add_table', name: 'Chores' }], people: {} }), headers: { [USER_HEADERS.id]: ana } }),
    )
    expect(response.status).toBe(200)
    const charged = (await db.prepare(`select "bytes" from "document" where "room" = ?`).bind('doc_a').first<{ bytes: number }>())!.bytes
    expect(charged).toBeGreaterThan(CAPS.documentBytes)
    // Charged as the room woke, before the change, which moved it too little to report at once.
    expect(charged).toBe(before.history.bytes)
  })
})
