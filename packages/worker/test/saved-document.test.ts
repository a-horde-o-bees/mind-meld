import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { PENDING_BYTES, PENDING_ROWS, QUIET_MS } from '../src/compaction'
import { History, SESSION_GAP_MS } from '../src/history'
import { SavedDocument } from '../src/saved-document'
import { SNAPSHOT_COUNT_KEY, SNAPSHOT_THROUGH_KEY, snapshotKey, splitSnapshot } from '../src/snapshot'
import { memoryStorage } from './history-storage'

const HOUR = 60 * 60 * 1000

const values = (doc: Y.Doc) => listRecords(doc).map((record) => record.values)

/** One room's storage, and the room waking over it as often as asked. */
function world() {
  const store = memoryStorage()
  const logs: { rule: string; pendingRows: number; pendingBytes: number; documentBytes: number }[] = []
  let now = 1_000_000_000_000
  const wake = async () => {
    const doc = new Y.Doc()
    const history = new History(store)
    const saved = new SavedDocument(store, history, () => 'document_a', (line) => logs.push(JSON.parse(line)))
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
    expect(woken.saved.bytes).toBe(woken.history.bytes)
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
    expect(woken.saved.bytes).toBe(woken.history.bytes)
    setValue(woken.doc, record.id, name.id, 'new')
    await woken.save()
    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'new' }])
  })

  it('lets go a snapshot that held a change the history could not store, once the next load has stored that change as history', async () => {
    const room = world()
    const first = await room.wake()
    const name = addField(first.doc, { name: 'Name', kind: 'text' })
    addRecord(first.doc, { values: { [name.id]: 'kept' } })
    const restore = refuseHistory(room.store)
    await first.save()
    restore()
    const woken = await room.wake()
    await woken.saved.discardHistory(woken.doc, Number.POSITIVE_INFINITY)
    expect(room.store.data.get(SNAPSHOT_COUNT_KEY)).toBe(0)
    expect(woken.saved.bytes).toBe(woken.history.bytes)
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

  it('counts the document as its history alone, not the snapshot kept beside it for load speed, which is still stored', async () => {
    const { room, name, record } = await worked()
    const before = await room.wake()
    expect(before.saved.bytes).toBe(before.history.bytes)
    for (let count = 0; count <= PENDING_ROWS; count++) {
      room.pass(SESSION_GAP_MS)
      setValue(before.doc, record.id, name.id, `v${count}`)
      await before.save()
    }
    const after = await room.wake()
    expect(snapshotBytes(room.store)).toBe(Y.encodeStateAsUpdate(after.doc).byteLength)
    expect(after.saved.bytes).toBe(after.history.bytes)
  })

  it('counts a busy document that only grew as about what it holds, not twice', async () => {
    const room = world()
    const awake = await room.wake()
    const notes = awake.doc.getText('notes')
    for (let count = 0; count <= PENDING_ROWS; count++) {
      room.pass(SESSION_GAP_MS)
      notes.insert(notes.length, `${count} `.padEnd(400, 'x'))
      await awake.save()
    }
    const woken = await room.wake()
    expect(room.logs.map((log) => log.rule)).toEqual(['pending rows'])
    const holds = Y.encodeStateAsUpdate(woken.doc).byteLength
    expect(snapshotBytes(room.store)).toBe(holds)
    expect(woken.saved.bytes).toBeGreaterThanOrEqual(holds)
    expect(woken.saved.bytes).toBeLessThan(holds * 1.1)
  })

  it('shows once, as a room loads however long its replay, that the history makes a snapshot not yet shown to, and from then counts only the history', async () => {
    const { room, name, record } = await worked()
    const busy = await room.wake()
    for (let count = 0; count <= PENDING_ROWS; count++) {
      room.pass(SESSION_GAP_MS)
      setValue(busy.doc, record.id, name.id, `v${count}`)
      await busy.save()
    }
    await room.wake()
    room.store.data.delete('snapshot:made')
    const woken = await room.wake()
    expect(room.store.data.get('snapshot:made')).toBe(true)
    expect(woken.saved.bytes).toBe(woken.history.bytes)
  })
})

describe('repairing a history that lacks what the document holds', () => {
  /** A document of a record and some text, whose next change the history fails to store. */
  async function failing() {
    const room = world()
    const first = await room.wake()
    const name = addField(first.doc, { name: 'Name', kind: 'text' })
    const record = addRecord(first.doc, { values: { [name.id]: 'a' } })
    first.doc.getText('notes').insert(0, 'keep this, drop this')
    await first.save()
    room.pass(SESSION_GAP_MS)
    return { room, first, name, record }
  }

  /** Whether the history alone, as stored, makes `doc`: what each holds and what each has deleted. */
  async function historyMakes(room: ReturnType<typeof world>, doc: Y.Doc) {
    const history = new History(room.store)
    await history.open(null, 0)
    const built = await history.at(history.head)
    return Y.equalSnapshots(Y.snapshot(built), Y.snapshot(doc))
  }

  for (const [kind, change] of [
    ['an insertion', (doc: Y.Doc, ids: { name: string; record: string }) => setValue(doc, ids.record, ids.name, 'only in the snapshot')],
    ['a deletion and nothing else', (doc: Y.Doc) => doc.getText('notes').delete(9, 11)],
  ] as const) {
    it(`stores ${kind} the history lacks as a step of its own as the room loads, made then by an unknown writer, and lets the snapshot go`, async () => {
      const { room, first, name, record } = await failing()
      const restore = refuseHistory(room.store)
      change(first.doc, { name: name.id, record: record.id })
      await first.save()
      restore()
      expect(room.store.data.get('snapshot:needed')).toBe(true)
      const lacks = await historyMakes(room, first.doc)
      expect(lacks).toBe(false)

      const at = room.pass(HOUR)
      const woken = await room.wake()
      expect(await historyMakes(room, woken.doc)).toBe(true)
      expect(room.store.data.has('snapshot:needed')).toBe(false)
      expect(room.store.data.get(SNAPSHOT_COUNT_KEY)).toBe(0)
      const steps = (await woken.history.versions()).sessions.flatMap((session) => session.steps)
      expect(steps[0]).toMatchObject({ by: ['unknown'], from: at, to: at })
      expect(woken.saved.bytes).toBe(woken.history.bytes)
      expect(woken.history.bytes).toBe(storedHistoryBytes(room.store))

      const cold = await room.wake()
      expect(Y.equalSnapshots(Y.snapshot(cold.doc), Y.snapshot(first.doc))).toBe(true)
      expect(cold.doc.getText('notes').toString()).toBe(first.doc.getText('notes').toString())
      expect(values(cold.doc)).toEqual(values(first.doc))
    })
  }

  it('keeps the snapshot and its mark while the repair cannot be stored, counting both, and repairs at the next load', async () => {
    const { room, first, name, record } = await failing()
    const restore = refuseHistory(room.store)
    setValue(first.doc, record.id, name.id, 'only in the snapshot')
    await first.save()
    const held = await room.wake()
    expect(room.store.data.get('snapshot:needed')).toBe(true)
    expect(snapshotBytes(room.store)).toBeGreaterThan(0)
    expect(held.saved.bytes).toBe(held.history.bytes + snapshotBytes(room.store))
    expect(values(held.doc)).toEqual([{ [name.id]: 'only in the snapshot' }])
    restore()

    const woken = await room.wake()
    expect(room.store.data.has('snapshot:needed')).toBe(false)
    expect(snapshotBytes(room.store)).toBe(0)
    expect(await historyMakes(room, woken.doc)).toBe(true)
    expect(values(woken.doc)).toEqual([{ [name.id]: 'only in the snapshot' }])
  })

  it('repairs at the next save that stores, in the same wake, without waiting for a load', async () => {
    const { room, first, name, record } = await failing()
    const restore = refuseHistory(room.store)
    setValue(first.doc, record.id, name.id, 'only in the snapshot')
    await first.save()
    restore()
    first.doc.getText('notes').insert(0, '> ')
    await first.save()
    expect(room.store.data.has('snapshot:needed')).toBe(false)
    expect(snapshotBytes(room.store)).toBe(0)
    expect(await historyMakes(room, first.doc)).toBe(true)
    expect(first.saved.bytes).toBe(first.history.bytes)
    expect(first.history.bytes).toBe(storedHistoryBytes(room.store))
  })

  it('counts, after a change it failed to store, only what storage holds', async () => {
    const { room, first, name, record } = await failing()
    const restore = refuseHistory(room.store)
    setValue(first.doc, record.id, name.id, 'only in memory')
    await expect(first.history.flush()).rejects.toThrow('storage refused')
    restore()
    first.doc.getText('notes').insert(0, '> ')
    await first.history.flush()
    expect(first.history.bytes).toBe(storedHistoryBytes(room.store))
    expect((await room.wake()).history.bytes).toBe(storedHistoryBytes(room.store))
  })
})

/** Make storage refuse every new history step until the answer is called. */
function refuseHistory(store: ReturnType<typeof world>['store']): () => void {
  const put = store.put
  store.put = async (entries) => {
    if (Object.keys(entries).some((key) => key.startsWith('history:entry:'))) throw new Error('storage refused')
    return put(entries)
  }
  return () => {
    store.put = put
  }
}

/** What the history takes as stored: its oldest state and every step after it. */
function storedHistoryBytes(store: ReturnType<typeof world>['store']): number {
  const meta = store.data.get('history:meta') as { base: number; baseBytes: number }
  const steps = [...store.data].filter(([key, entry]) => key.startsWith('history:entry:') && (entry as { version: number }).version > meta.base)
  return meta.baseBytes + steps.reduce((sum, [, entry]) => sum + (entry as { bytes: number }).bytes, 0)
}

/** What the snapshot stored apart from the history takes. */
function snapshotBytes(store: ReturnType<typeof world>['store']): number {
  const count = (store.data.get(SNAPSHOT_COUNT_KEY) as number | undefined) ?? 0
  return Array.from({ length: count }, (_, index) => (store.data.get(snapshotKey(index)) as ArrayBuffer).byteLength).reduce((sum, each) => sum + each, 0)
}

describe('letting a snapshot go', () => {
  // The count is written before the chunks go: a room stopped between the two leaves chunks no load reads or counts.
  it.fails('leaves no chunk that nothing reads or counts, stopped part-way', async () => {
    const old = new Y.Doc()
    addRecord(old, { values: { [addField(old, { name: 'Name', kind: 'text' }).id]: 'old' } })
    const room = world()
    const parts = splitSnapshot(Y.encodeStateAsUpdate(old))
    await room.store.put({ [SNAPSHOT_COUNT_KEY]: parts.length, ...Object.fromEntries(parts.map((part, index) => [snapshotKey(index), part.buffer])) })
    const remove = room.store.delete
    room.store.delete = async (keys) => {
      if (keys.some((key) => key === snapshotKey(0))) throw new Error('room stopped')
      return remove(keys)
    }
    await expect(room.wake()).rejects.toThrow('room stopped')
    room.store.delete = remove
    await room.wake()
    expect([...room.store.data.keys()].filter((key) => /^snapshot:\d+$/.test(key))).toEqual([])
  })
})
