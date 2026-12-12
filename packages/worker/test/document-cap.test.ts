import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { History } from '../src/history'
import { CAPS } from '../src/limits'
import { AGENT_PATH, Room, USER_HEADERS } from '../src/room'
import { SavedDocument } from '../src/saved-document'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'

const MB = 1024 * 1024

/** One room's storage, and the room waking over it. */
function world() {
  const store = memoryStorage()
  const wake = async () => {
    const doc = new Y.Doc()
    const history = new History(store)
    const saved = new SavedDocument(store, history, () => 'document_a', () => {})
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

describe('what one document may hold', () => {
  it('lets an agent change a room whose history passes the cap while its contents do not, and charges its collection for the history', async () => {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    const household = await createCollection(db, ana, 'Household')
    await resolveRoomAccess(db, ana, 'document_a', household.id)
    const room = world()
    const before = await room.wake()
    await rewrite(before, 2 * MB, 7)
    const ctx = { id: { name: 'document_a' }, storage: room.store, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => [], waitUntil: () => {} }
    const server = new Room(ctx as never, { DB: db } as never)
    const response = await server.fetch(
      new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify({ call: 'change', changes: [{ op: 'add_table', name: 'Chores' }], people: {} }), headers: { [USER_HEADERS.id]: ana } }),
    )
    expect(response.status).toBe(200)
    const charged = (await db.prepare(`select "bytes" from "document" where "room" = ?`).bind('document_a').first<{ bytes: number }>())!.bytes
    expect(charged).toBeGreaterThan(CAPS.documentBytes)
    // Charged as the room woke, before the change, which moved it too little to report at once.
    expect(charged).toBe(before.history.bytes)
  })
})
