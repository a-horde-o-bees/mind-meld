import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { sizeOf } from '@mind-meld/document/collab/fullness'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { History } from '../src/history'
import { Room } from '../src/room'
import { NEW_LEDGER, LEDGER_KEY } from '../src/room-ledger'
import { SavedDocument } from '../src/saved-document'
import { snapshotKey, SNAPSHOT_COUNT_KEY, splitSnapshot } from '../src/snapshot'
import { migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'

const values = (doc: Y.Doc) => listRecords(doc).map((record) => record.values)

/** A document of `count` records, stored as a snapshot alone, as one saved before changes were stored a row at a time. */
async function stored(count: number, length = 200) {
  const doc = new Y.Doc()
  const name = addField(doc, { name: 'Name', kind: 'text' })
  for (let index = 0; index < count; index++) addRecord(doc, { values: { [name.id]: `${index} `.padEnd(length, 'x') } })
  const snapshot = Y.encodeStateAsUpdate(doc)
  const store = memoryStorage()
  const parts = splitSnapshot(snapshot)
  await store.put({ [SNAPSHOT_COUNT_KEY]: parts.length, ...Object.fromEntries(parts.map((part, index) => [snapshotKey(index), part.buffer])) })
  return { doc, store, snapshot, parts }
}

describe('a room loading its document', () => {
  it('encodes none of it as a change while it loads, and is bounded by what it loaded from', async () => {
    const { doc, store, snapshot } = await stored(50)
    await store.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
    const ctx = { id: { name: 'document_a' }, storage: store, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => [], waitUntil: () => {} }
    const room = new Room(ctx as never, { DB: migratedDatabase() } as never)
    const saved = (room as unknown as { saved: SavedDocument }).saved
    const load = saved.load.bind(saved)
    const emitted: string[] = []
    const emit = room.document.emit.bind(room.document)
    let loading = false
    room.document.emit = ((name: string, args: unknown[]) => {
      if (loading) emitted.push(name)
      return emit(name as never, args as never)
    }) as typeof room.document.emit
    saved.load = async (...args) => {
      loading = true
      try {
        return await load(...args)
      } finally {
        loading = false
      }
    }

    await room.fetch(new Request('https://room.internal/', { method: 'GET' }))

    expect(values(room.document)).toEqual(values(doc))
    expect(emitted).not.toContain('update')
    expect(emitted).not.toContain('updateV2')
    expect(sizeOf(room.document).bound()).toBe(snapshot.byteLength)
  })
})

describe('what a load answers', () => {
  it('is the snapshot and every change after it, as a bound', async () => {
    const { store, snapshot } = await stored(5)
    const first = new Y.Doc()
    const history = new History(store)
    const saved = new SavedDocument(store, history, () => 'document_a', () => {})
    expect(await saved.load(first)).toEqual({ bytes: snapshot.byteLength, exact: false })
    history.watch(first, () => 'ana')
    const changes: number[] = []
    first.on('update', (update: Uint8Array) => changes.push(update.byteLength))
    addRecord(first, { values: {} })
    addRecord(first, { values: {} })
    await saved.save(first)

    const again = new Y.Doc()
    const loaded = await new SavedDocument(store, new History(store), () => 'document_a', () => {}).load(again)
    expect(loaded.exact).toBe(false)
    expect(values(again)).toEqual(values(first))
    // The snapshot was let go once the history was shown to make it, so the history's oldest state and changes are what load.
    expect(loaded.bytes).toBe(snapshot.byteLength + changes.reduce((sum, each) => sum + each, 0))
    expect(loaded.bytes).toBeGreaterThanOrEqual(Y.encodeStateAsUpdate(again).byteLength)
  })

  it('is exact when the load saved a fresh snapshot of the document', async () => {
    const store = memoryStorage()
    const first = new Y.Doc()
    const history = new History(store)
    const saved = new SavedDocument(store, history, () => 'document_a', () => {})
    await saved.load(first)
    history.watch(first, () => 'ana')
    for (let index = 0; index < 210; index++) {
      addRecord(first, { values: {} })
      await saved.save(first)
    }
    const again = new Y.Doc()
    const loaded = await new SavedDocument(store, new History(store), () => 'document_a', () => {}).load(again)
    expect(loaded).toEqual({ bytes: Y.encodeStateAsUpdate(again).byteLength, exact: true })
  })

  it('reads a snapshot of many chunks a call’s worth at a time', async () => {
    const { doc, store, parts } = await stored(50, 100_000)
    expect(parts.length).toBeGreaterThan(100)
    const got = vi.spyOn(store, 'get')
    const loaded = new Y.Doc()
    await new SavedDocument(store, new History(store), () => 'document_a', () => {}).load(loaded)
    expect(values(loaded)).toEqual(values(doc))
    const sizes = got.mock.calls.map(([keys]) => (Array.isArray(keys) ? keys.length : 1))
    expect(Math.max(...sizes)).toBeLessThanOrEqual(100)
  })
})
