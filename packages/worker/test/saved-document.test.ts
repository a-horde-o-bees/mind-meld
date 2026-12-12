import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { PENDING_BYTES, PENDING_ROWS, QUIET_MS } from '../src/compaction'
import { History, SESSION_GAP_MS } from '../src/history'
import { SavedDocument } from '../src/saved-document'
import { SNAPSHOT_COUNT_KEY, SNAPSHOT_THROUGH_KEY, snapshotKey, splitSnapshot } from '../src/snapshot'
import { memoryStorage } from './history-storage'

const values = (doc: Y.Doc) => listRecords(doc).map((record) => record.values)

/** One room's storage, and the room waking over it as often as asked. */
function world() {
  const store = memoryStorage()
  const logs: { rule: string; pendingRows: number; pendingBytes: number; documentBytes: number }[] = []
  let now = 1_000_000_000_000
  const wake = async () => {
    const doc = new Y.Doc()
    const history = new History(store)
    const saved = new SavedDocument(store, history, () => 'doc_a', (line) => logs.push(JSON.parse(line)))
    await saved.load(doc, () => now)
    history.watch(doc, () => 'ana', () => now)
    return { doc, history, saved, save: () => saved.save(doc) }
  }
  const written = () => {
    const keys: string[] = []
    const put = store.put
    store.put = async (entries) => {
      keys.push(...Object.keys(entries))
      return put(entries)
    }
    return keys
  }
  return { store, logs, wake, written, pass: (ms: number) => (now += ms) }
}

describe('saving a change', () => {
  it('stores it as history and does not rewrite the document', async () => {
    const room = world()
    const first = await room.wake()
    const name = addField(first.doc, { name: 'Name', kind: 'text' })
    const record = addRecord(first.doc, { values: { [name.id]: 'a' } })
    await first.save()
    await first.saved.whenFilled()

    const keys = room.written()
    setValue(first.doc, record.id, name.id, 'b')
    await first.save()
    expect(keys.filter((key) => key.startsWith('snapshot:'))).toEqual([])
    expect(keys).toHaveLength(2)
  })

  it('is all there for the next room to wake, and the one after', async () => {
    const room = world()
    const first = await room.wake()
    const name = addField(first.doc, { name: 'Name', kind: 'text' })
    const record = addRecord(first.doc, { values: { [name.id]: 'a' } })
    await first.save()

    const second = await room.wake()
    expect(values(second.doc)).toEqual([{ [name.id]: 'a' }])
    setValue(second.doc, record.id, name.id, 'b')
    await second.save()

    const third = await room.wake()
    expect(values(third.doc)).toEqual([{ [name.id]: 'b' }])
    expect(room.logs).toEqual([])
    expect(room.store.data.has(snapshotKey(0))).toBe(false)
  })

  it('falls back to saving the whole document when the history cannot take it', async () => {
    const room = world()
    const first = await room.wake()
    const name = addField(first.doc, { name: 'Name', kind: 'text' })
    addRecord(first.doc, { values: { [name.id]: 'kept' } })
    const put = room.store.put
    room.store.put = async (entries) => {
      if (Object.keys(entries).some((key) => key.startsWith('history:entry:'))) throw new Error('storage refused')
      return put(entries)
    }
    await first.save()
    room.store.put = put

    expect(room.logs.map((log) => log.rule)).toEqual(['history failed'])
    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'kept' }])
  })
})

describe('a document saved before changes were stored a row at a time', () => {
  it('loads from its snapshot, and saves what changes from then on as rows', async () => {
    const old = new Y.Doc()
    const name = addField(old, { name: 'Name', kind: 'text' })
    const record = addRecord(old, { values: { [name.id]: 'old' } })
    const room = world()
    const parts = splitSnapshot(Y.encodeStateAsUpdate(old))
    await room.store.put({ [SNAPSHOT_COUNT_KEY]: parts.length, ...Object.fromEntries(parts.map((part, index) => [snapshotKey(index), part.buffer])) })

    const first = await room.wake()
    expect(values(first.doc)).toEqual([{ [name.id]: 'old' }])
    expect(room.store.data.get(SNAPSHOT_THROUGH_KEY)).toBe(0)
    setValue(first.doc, record.id, name.id, 'new')
    await first.save()

    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'new' }])
  })
})

describe('saving a new snapshot as a room wakes', () => {
  async function worked() {
    const room = world()
    const first = await room.wake()
    // The field and the table made for it are one change, so two changes are pending.
    const name = first.doc.transact(() => addField(first.doc, { name: 'Name', kind: 'text' }))
    const record = addRecord(first.doc, { values: { [name.id]: 'a' } })
    await first.save()
    return { room, name, record }
  }

  it('does not happen while the history replays quickly: the document is kept once, as its history', async () => {
    const { room, name } = await worked()
    room.pass(QUIET_MS + 1)
    const woken = await room.wake()
    expect(room.logs).toEqual([])
    expect(woken.saved.storedBytes).toBe(woken.history.bytes)
    expect(values(woken.doc)).toEqual([{ [name.id]: 'a' }])
  })

  it('happens, once a snapshot is needed, again after the document has been quiet for an hour, and not again until it changes', async () => {
    const { room, name, record } = await worked()
    const busy = await room.wake()
    for (let count = 0; count <= PENDING_ROWS; count++) {
      room.pass(SESSION_GAP_MS)
      setValue(busy.doc, record.id, name.id, `v${count}`)
      await busy.save()
    }
    await room.wake()
    expect(room.logs.map((log) => log.rule)).toEqual(['pending rows'])
    const again = await room.wake()
    setValue(again.doc, record.id, name.id, 'later')
    await again.save()
    room.pass(QUIET_MS + 1)
    const woken = await room.wake()
    expect(room.logs.map((log) => log.rule)).toEqual(['pending rows', 'quiet hour'])
    expect(room.logs[1]!.documentBytes).toBe(Y.encodeStateAsUpdate(woken.doc).byteLength)
    room.pass(QUIET_MS + 1)
    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'later' }])
    expect(room.logs).toHaveLength(2)
  })

  it('lets a snapshot go as a room wakes, once the history replays quickly, so the document is not kept twice', async () => {
    const old = new Y.Doc()
    const name = addField(old, { name: 'Name', kind: 'text' })
    const record = addRecord(old, { values: { [name.id]: 'old' } })
    const room = world()
    const parts = splitSnapshot(Y.encodeStateAsUpdate(old))
    await room.store.put({ [SNAPSHOT_COUNT_KEY]: parts.length, ...Object.fromEntries(parts.map((part, index) => [snapshotKey(index), part.buffer])) })

    const woken = await room.wake()
    expect(room.store.data.get(SNAPSHOT_COUNT_KEY)).toBe(0)
    expect(woken.saved.storedBytes).toBe(woken.history.bytes)
    setValue(woken.doc, record.id, name.id, 'new')
    await woken.save()
    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'new' }])
  })

  it('keeps a snapshot that holds a change the history could not store', async () => {
    const room = world()
    const first = await room.wake()
    const name = addField(first.doc, { name: 'Name', kind: 'text' })
    addRecord(first.doc, { values: { [name.id]: 'kept' } })
    const put = room.store.put
    room.store.put = async (entries) => {
      if (Object.keys(entries).some((key) => key.startsWith('history:entry:'))) throw new Error('storage refused')
      return put(entries)
    }
    await first.save()
    room.store.put = put
    const woken = await room.wake()
    await woken.saved.discardHistory(woken.doc, Number.POSITIVE_INFINITY)
    expect(room.store.data.get(SNAPSHOT_COUNT_KEY)).toBeGreaterThan(0)
    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'kept' }])
  })

  it('happens past 2 MB of pending changes', async () => {
    const { room, name, record } = await worked()
    const busy = await room.wake()
    const large = 'x'.repeat(PENDING_BYTES / 8)
    for (let count = 0; count <= 8; count++) {
      setValue(busy.doc, record.id, name.id, `${count}${large}`)
      await busy.save()
    }
    const woken = await room.wake()
    expect(room.logs).toEqual([expect.objectContaining({ rule: 'pending bytes' })])
    expect(room.logs[0]!.pendingBytes).toBeGreaterThan(PENDING_BYTES)
    expect(room.logs[0]!.pendingRows).toBeLessThanOrEqual(PENDING_ROWS)
    expect(values(woken.doc)[0]![name.id]).toBe(`8${large}`)
  })

  it('happens past 200 pending rows', async () => {
    const { room, name, record } = await worked()
    const busy = await room.wake()
    for (let count = 0; count <= PENDING_ROWS; count++) {
      room.pass(SESSION_GAP_MS)
      setValue(busy.doc, record.id, name.id, `v${count}`)
      await busy.save()
    }
    const woken = await room.wake()
    expect(room.logs).toEqual([expect.objectContaining({ rule: 'pending rows', pendingRows: PENDING_ROWS + 3 })])
    expect(values(woken.doc)).toEqual([{ [name.id]: `v${PENDING_ROWS}` }])
  })

  it('leaves the changes it took in to be read as history, and starts the next change as a new step', async () => {
    const { room, name, record } = await worked()
    room.pass(QUIET_MS + 1)
    const woken = await room.wake()
    setValue(woken.doc, record.id, name.id, 'b')
    await woken.save()

    const { sessions } = await woken.history.versions()
    expect(sessions.map((session) => session.steps.map((step) => step.version))).toEqual([[3], [2, 1]])
    expect(values(await woken.history.at(2))).toEqual([{ [name.id]: 'a' }])
    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'b' }])
  })

  it('counts storage once: the snapshot, and the history that holds the changes since', async () => {
    const { room, name, record } = await worked()
    const before = await room.wake()
    expect(before.saved.storedBytes).toBe(before.history.bytes)
    for (let count = 0; count <= PENDING_ROWS; count++) {
      room.pass(SESSION_GAP_MS)
      setValue(before.doc, record.id, name.id, `v${count}`)
      await before.save()
    }
    const after = await room.wake()
    expect(after.saved.bytes).toBe(Y.encodeStateAsUpdate(after.doc).byteLength)
    expect(after.saved.storedBytes).toBe(after.saved.bytes + after.history.bytes)
  })
})
