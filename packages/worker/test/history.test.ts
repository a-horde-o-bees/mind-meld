import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { applyChanges, readRecords, readStructure, type Past } from '@mind-meld/document/collab/operations'
import { deleteField, deleteRecord, addConflict, setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { answerRoomCall } from '../src/agent'
import { DEFAULT_HISTORY_DAYS, History, HistoryError, SESSION_GAP_MS, thinningFor, type Thinning } from '../src/history'
import { memoryStorage as storage } from './history-storage'
import type { Seen } from '@mind-meld/document/lib/seen'

const DAY = 24 * 60 * 60 * 1000

/**
 * A room and the copies people hold of its document. A copy sends what the
 * room lacks when told to, as a device does on reconnecting.
 */
async function room(retention: Thinning = thinningFor(DEFAULT_HISTORY_DAYS)) {
  const store = storage()
  const server = new Y.Doc()
  let now = 1_000_000_000_000
  const history = new History(store)
  await history.open(null, now)
  // What each person's device last said it has on screen.
  const screens = new Map<string, Seen>()
  history.watch(server, (origin) => (typeof origin === 'string' ? origin : 'unknown'), () => now, undefined, (origin) => screens.get(origin as string) ?? null)
  const copy = () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server))
    return doc
  }
  const send = async (doc: Y.Doc, by: string) => {
    const update = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(server))
    history.arriving(server, update)
    Y.applyUpdate(server, update, by)
    await history.flush()
  }
  return {
    store,
    server,
    history,
    copy,
    send,
    show: (by: string, seen: Seen | null) => (seen ? screens.set(by, seen) : screens.delete(by)),
    pass: (ms: number) => (now += ms),
    now: () => now,
    /** Thin the history as a room does, and carry out at once a fold it leaves to the next load, as that load would. */
    compact: async (through = history.head) => {
      await history.compact(now, retention, through, server)
      await history.foldInStages()
    },
    steps: async () => (await history.versions()).sessions.flatMap((session) => session.steps),
  }
}

const values = (doc: Y.Doc) => listRecords(doc).map((record) => record.values)

describe('recording changes', () => {
  /** A room with one record and two fields, each made in its own change. */
  async function sheet() {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const note = addField(ana, { name: 'Note', kind: 'text' })
    const record = addRecord(ana, {})
    await world.send(ana, 'ana')
    const ben = world.copy()
    const edits = async () => (await world.steps()).filter((step) => step.version > 1).reverse()
    return { world, ana, ben, name, note, record, edits }
  }

  it('keeps one person’s changes to one field as a single step, pauses and all', async () => {
    const { world, ana, name, record, edits } = await sheet()
    for (const value of ['a', 'ab', 'abc']) {
      setValue(ana, record.id, name.id, value)
      await world.send(ana, 'ana')
      world.pass(SESSION_GAP_MS - 1)
    }
    expect(await edits()).toHaveLength(1)
    expect(values(await world.history.at(2))).toEqual([{ [name.id]: 'abc' }])
  })

  it('starts a new step when the person moves to another field, and another when they come back', async () => {
    const { world, ana, name, note, record, edits } = await sheet()
    for (const field of [name, note, name]) {
      setValue(ana, record.id, field.id, 'x')
      await world.send(ana, 'ana')
    }
    expect(await edits()).toHaveLength(3)
  })

  it('carries a step on past someone else’s change to another field', async () => {
    const { world, ana, ben, name, note, record, edits } = await sheet()
    setValue(ana, record.id, name.id, 'a')
    await world.send(ana, 'ana')
    setValue(ben, record.id, note.id, 'n')
    await world.send(ben, 'ben')
    setValue(ana, record.id, name.id, 'ab')
    await world.send(ana, 'ana')

    expect((await edits()).map((step) => step.by[0])).toEqual(['ana', 'ben'])
    expect(values(await world.history.at(2))).toEqual([{ [name.id]: 'ab' }])
    expect(values(await world.history.at(3))).toEqual([{ [name.id]: 'ab', [note.id]: 'n' }])
  })

  it('keeps a change to several places as one step that nothing adds to', async () => {
    const { world, ana, name, note, record, edits } = await sheet()
    setValue(ana, record.id, name.id, 'a')
    setValue(ana, record.id, note.id, 'n')
    await world.send(ana, 'ana')
    setValue(ana, record.id, name.id, 'ab')
    await world.send(ana, 'ana')
    expect(await edits()).toHaveLength(2)
  })

  it('still adds to a step after the room has slept', async () => {
    const { world, ana, name, record } = await sheet()
    setValue(ana, record.id, name.id, 'a')
    await world.send(ana, 'ana')

    const woken = new History(world.store)
    await woken.open(null, world.now())
    const server = new Y.Doc()
    Y.applyUpdate(server, Y.encodeStateAsUpdate(world.server))
    woken.watch(server, (origin) => (typeof origin === 'string' ? origin : 'unknown'), world.now)
    setValue(ana, record.id, name.id, 'ab')
    Y.applyUpdate(server, Y.encodeStateAsUpdate(ana, Y.encodeStateVector(server)), 'ana')
    await woken.flush()

    expect((await woken.versions()).sessions.flatMap((session) => session.steps)).toHaveLength(2)
  })

  it('writes two rows for a change that joins a run, however long the run', async () => {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, { values: { [name.id]: 'a' } })
    await world.send(ana, 'ana')
    for (const value of ['b', 'c', 'd']) {
      setValue(ana, record.id, name.id, value)
      await world.send(ana, 'ana')
    }
    const put = world.store.put
    const written: string[] = []
    world.store.put = async (entries) => {
      written.push(...Object.keys(entries))
      return put(entries)
    }
    setValue(ana, record.id, name.id, 'e')
    await world.send(ana, 'ana')
    expect(written).toHaveLength(2)
  })

  it('starts a new step when someone else changes something, or after a pause', async () => {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, { values: { [name.id]: 'a' } })
    await world.send(ana, 'ana')
    const ben = world.copy()
    setValue(ben, record.id, name.id, 'b')
    await world.send(ben, 'ben')
    Y.applyUpdate(ana, Y.encodeStateAsUpdate(world.server))
    setValue(ana, record.id, name.id, 'c')
    await world.send(ana, 'ana')
    world.pass(SESSION_GAP_MS)
    setValue(ana, record.id, name.id, 'd')
    await world.send(ana, 'ana')

    const versions = await world.steps()
    expect(versions.map((entry) => entry.by[0])).toEqual(['ana', 'ana', 'ben', 'ana'])
    expect(versions.map((entry) => entry.version)).toEqual([4, 3, 2, 1])
  })

  it('reads the structure and the data of any step', async () => {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, { values: { [name.id]: 'first' } })
    await world.send(ana, 'ana')
    world.pass(SESSION_GAP_MS)
    deleteField(ana, name.id)
    const title = addField(ana, { name: 'Title', kind: 'text' })
    setValue(ana, record.id, title.id, 'second')
    await world.send(ana, 'ana')

    const before = await world.history.at(1)
    expect(values(before)).toEqual([{ [name.id]: 'first' }])
    const after = await world.history.at(2)
    expect(values(after)).toEqual([{ [title.id]: 'second' }])
    await expect(world.history.at(7)).rejects.toThrow(HistoryError)
  })

  it('starts from the document as it stood when a history was first kept', async () => {
    const existing = new Y.Doc()
    const name = addField(existing, { name: 'Name', kind: 'text' })
    addRecord(existing, { values: { [name.id]: 'old' } })
    const history = new History(storage())
    await history.open(Y.encodeStateAsUpdate(existing), 5)
    expect(values(await history.at(0))).toEqual([{ [name.id]: 'old' }])
    expect(history.bytes).toBeGreaterThan(0)
  })

  it('picks up where it left off after the room has slept', async () => {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    await world.send(ana, 'ana')

    const woken = new History(world.store)
    await woken.open(null, world.now())
    woken.watch(world.server, () => 'ana', world.now)
    addRecord(world.server, { values: { [name.id]: 'x' } })
    await woken.flush()
    expect((await woken.versions()).sessions.flatMap((session) => session.steps.map((step) => step.version))).toEqual([2, 1])
    expect(values(await woken.at(2))).toEqual([{ [name.id]: 'x' }])
  })
})

describe('how a history kept for a number of days is thinned', () => {
  it('keeps every change for the first 30 days and one a day for the rest', () => {
    expect(thinningFor(365)).toEqual({ detailDays: 30, snapshotDays: 335 })
    expect(thinningFor(30)).toEqual({ detailDays: 30, snapshotDays: 0 })
    expect(thinningFor(10)).toEqual({ detailDays: 10, snapshotDays: 0 })
    expect(thinningFor(0)).toEqual({ detailDays: 0, snapshotDays: 0 })
  })
})

describe('what a change was made on', () => {
  async function tasks() {
    const world = await room({ detailDays: 2, snapshotDays: 5 })
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, {})
    await world.send(ana, 'ana')
    const edits = async () => (await world.steps()).filter((step) => step.version > 1).reverse()
    return { world, ana, name, record, edits }
  }

  it('keeps with a step what its writer had on screen, and nothing when their device did not say', async () => {
    const { world, ana, name, record, edits } = await tasks()
    setValue(ana, record.id, name.id, 'a')
    await world.send(ana, 'ana')
    world.pass(SESSION_GAP_MS)
    world.show('ana', { block: 'list', record: record.id })
    setValue(ana, record.id, name.id, 'ab')
    await world.send(ana, 'ana')
    expect((await edits()).map((step) => step.seen)).toEqual([undefined, { block: 'list', record: record.id }])
    // A device that walks the history is handed it with each step.
    expect((await world.history.whole()).steps.map((step) => step.seen)).toEqual([undefined, undefined, { block: 'list', record: record.id }])
  })

  it('starts a new step when the same field is changed from another screen', async () => {
    const { world, ana, name, record, edits } = await tasks()
    for (const [seen, value] of [
      [{ block: 'list' }, 'a'],
      [{ block: 'list' }, 'ab'],
      [{ block: 'table' }, 'abc'],
    ] as const) {
      world.show('ana', seen)
      setValue(ana, record.id, name.id, value)
      await world.send(ana, 'ana')
    }
    expect((await edits()).map((step) => step.seen)).toEqual([{ block: 'list' }, { block: 'table' }])
  })

  it('says of a day’s changes merged into one step nothing of where they were made', async () => {
    const { world, ana, name, record } = await tasks()
    for (const [seen, value] of [
      [{ block: 'list' }, 'a'],
      [{ block: 'table' }, 'ab'],
    ] as const) {
      world.pass(SESSION_GAP_MS)
      world.show('ana', seen)
      setValue(ana, record.id, name.id, value)
      await world.send(ana, 'ana')
    }
    world.pass(3 * DAY)
    await world.compact()
    const merged = (await world.steps()).find((step) => step.version === 3)!
    expect(merged).not.toHaveProperty('seen')
  })
})

describe('where combining changes lost something', () => {
  async function shared() {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, { values: { [name.id]: 'start' } })
    await world.send(ana, 'ana')
    const ben = world.copy()
    return { world, ana, ben, name, record }
  }

  it('keeps the value that lost when two people set the same one without seeing each other’s', async () => {
    const { world, ana, ben, name, record } = await shared()
    setValue(ana, record.id, name.id, 'from ana')
    setValue(ben, record.id, name.id, 'from ben')
    await world.send(ana, 'ana')
    await world.send(ben, 'ben')

    const kept = values(world.server)[0]![name.id]
    const { lost } = await world.history.lost()
    expect(lost).toHaveLength(1)
    expect(lost[0]).toMatchObject({ kind: 'conflict', where: { map: 'records', id: record.id, key: name.id } })
    expect(lost[0]!.kept!.value).toBe(kept)
    expect([lost[0]!.kept!.by, lost[0]!.dropped.by].sort()).toEqual(['ana', 'ben'])
    expect(lost[0]!.dropped.value).toBe(kept === 'from ana' ? 'from ben' : 'from ana')
  })

  it('loses nothing when one change was made after seeing the other', async () => {
    const { world, ana, ben, name, record } = await shared()
    setValue(ana, record.id, name.id, 'from ana')
    await world.send(ana, 'ana')
    Y.applyUpdate(ben, Y.encodeStateAsUpdate(world.server))
    setValue(ben, record.id, name.id, 'from ben')
    await world.send(ben, 'ben')
    expect((await world.history.lost()).lost).toEqual([])
  })

  it('loses nothing when someone offline changes what nobody else touched', async () => {
    const { world, ana, ben, name, record } = await shared()
    const other = addRecord(ana, { values: { [name.id]: 'another' } })
    await world.send(ana, 'ana')
    setValue(ben, record.id, name.id, 'one')
    setValue(ben, record.id, name.id, 'two')
    await world.send(ben, 'ben')
    expect((await world.history.lost()).lost).toEqual([])
    expect(other.id).not.toBe(record.id)
  })

  it('loses nothing when both set the same value', async () => {
    const { world, ana, ben, name, record } = await shared()
    setValue(ana, record.id, name.id, 'same')
    setValue(ben, record.id, name.id, 'same')
    await world.send(ana, 'ana')
    await world.send(ben, 'ben')
    expect((await world.history.lost()).lost).toEqual([])
  })

  it('keeps a value written to a record that was removed meanwhile', async () => {
    const { world, ana, ben, name, record } = await shared()
    deleteRecord(ana, record.id)
    await world.send(ana, 'ana')
    setValue(ben, record.id, name.id, 'too late')
    await world.send(ben, 'ben')

    expect(values(world.server)).toEqual([])
    const { lost } = await world.history.lost()
    expect(lost).toEqual([
      expect.objectContaining({ kind: 'late', reason: 'removed', where: { map: 'records', id: record.id, key: name.id }, dropped: { by: 'ben', value: 'too late' } }),
    ])
    // The step before the removal still shows the record it was meant for.
    expect(values(await world.history.at(1))).toEqual([{ [name.id]: 'start' }])
  })

  it('keeps as lost a value written to a field that was removed meanwhile', async () => {
    const { world, ana, ben, name, record } = await shared()
    deleteField(ana, name.id)
    await world.send(ana, 'ana')
    setValue(ben, record.id, name.id, 'for the old structure')
    await world.send(ben, 'ben')

    const { lost } = await world.history.lost()
    expect(lost).toEqual([
      expect.objectContaining({ kind: 'late', reason: 'no field', where: { map: 'records', id: record.id, key: name.id }, dropped: { by: 'ben', value: 'for the old structure' } }),
    ])
  })

  it('names each value by who sent it, when a copy wrote under a number someone else wrote under first', async () => {
    const { world, ana, ben, name, record } = await shared()
    const anas = ana.clientID
    ana.clientID = anas + 1
    ben.clientID = anas
    setValue(ana, record.id, name.id, 'from ana')
    setValue(ben, record.id, name.id, 'from ben')
    await world.send(ana, 'ana')
    await world.send(ben, 'ben')
    const [lost] = (await world.history.lost()).lost
    expect([lost!.kept!, lost!.dropped].map(({ by, value }) => `${value} ${by}`).sort()).toEqual(['from ana ana', 'from ben ben'])
  })

  it.todo('keeps as lost a value cleared by one person and set by another at once')
  it.todo('keeps as lost text typed into a rich text field that was removed meanwhile')
})

describe('who sent what is written under a number', () => {
  const WRITERS = 'history:writers'

  it('keeps one writer for each number while only one sends under it', async () => {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, {})
    await world.send(ana, 'ana')
    const ben = world.copy()
    for (const value of ['one', 'two', 'three']) {
      setValue(ana, record.id, name.id, `${value} from ana`)
      await world.send(ana, 'ana')
      Y.applyUpdate(ben, Y.encodeStateAsUpdate(world.server, Y.encodeStateVector(ben)))
      setValue(ben, record.id, name.id, `${value} from ben`)
      await world.send(ben, 'ben')
      Y.applyUpdate(ana, Y.encodeStateAsUpdate(world.server, Y.encodeStateVector(ana)))
    }
    expect(world.store.data.get(WRITERS)).toEqual({ [ana.clientID]: 'ana', [ben.clientID]: 'ben' })
  })

  it('names each part of a number by who sent it, and keeps the first part as it was', async () => {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, {})
    await world.send(ana, 'ana')
    const anas = { client: ana.clientID, clock: Y.getState(ana.store, ana.clientID) - 1 }
    const ben = world.copy()
    ben.clientID = ana.clientID
    setValue(ben, record.id, name.id, 'from ben')
    await world.send(ben, 'ben')
    const bens = { client: ben.clientID, clock: Y.getState(ben.store, ben.clientID) - 1 }
    // Yjs moves a copy that sees its number used by another to a new one: Ana's goes back.
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    Y.applyUpdate(ana, Y.encodeStateAsUpdate(world.server, Y.encodeStateVector(ana)))
    ana.clientID = anas.client
    setValue(ana, record.id, name.id, 'from ana')
    await world.send(ana, 'ana')
    expect(Object.values(world.store.data.get(WRITERS) as object)).toEqual([[[0, 'ana'], [bens.clock, 'ben'], [bens.clock + 1, 'ana']]])
    expect([world.history.writerOf({ client: anas.client, clock: 0 }), world.history.writerOf(anas), world.history.writerOf(bens)]).toEqual(['ana', 'ana', 'ben'])
    expect(world.history.writerOf({ client: anas.client, clock: Y.getState(world.server.store, anas.client) - 1 })).toBe('ana')
    expect(world.history.writers().sort()).toEqual(['ana', 'ben'])
  })

  it('reads a number stored with one writer as theirs from its first clock', async () => {
    const store = storage()
    await store.put({ [WRITERS]: { 7: 'ana' } })
    const history = new History(store)
    await history.open(null, 0)
    expect([0, 40].map((clock) => history.writerOf({ client: 7, clock }))).toEqual(['ana', 'ana'])
    expect(history.writerOf({ client: 8, clock: 0 })).toBe('unknown')
    expect(history.used(7)).toBe(true)
    expect(history.writers()).toEqual(['ana'])
  })
})

describe('handing the whole history to a device', () => {
  it('gives a base and steps that rebuild every version, and the lost values with them', async () => {
    const world = await room({ detailDays: 1, snapshotDays: 1 })
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, { values: { [name.id]: 'a' } })
    await world.send(ana, 'ana')
    world.pass(3 * DAY)
    await world.compact()
    const ben = world.copy()
    setValue(ana, record.id, name.id, 'b')
    setValue(ben, record.id, name.id, 'c')
    await world.send(ana, 'ana')
    await world.send(ben, 'ben')

    const whole = await world.history.whole()
    expect(whole.oldest).toBe(1)
    expect(whole.steps.map((step) => step.version)).toEqual([2, 3])
    expect(whole.lost).toHaveLength(1)

    const doc = new Y.Doc()
    Y.applyUpdate(doc, whole.base)
    expect(values(doc)).toEqual(values(await world.history.at(1)))
    for (const step of whole.steps) {
      Y.applyUpdate(doc, step.update)
      expect(values(doc)).toEqual(values(await world.history.at(step.version)))
    }
  })

  it('answers a room call for a page of it with the changes as text', async () => {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    addRecord(ana, { values: { [name.id]: 'a' } })
    await world.send(ana, 'ana')

    const answer = (await answerRoomCall(world.server, { call: 'history_steps' }, world.history)) as { oldestBytes: number; steps: { update: string }[] }
    const bytes = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))
    const doc = new Y.Doc()
    expect(answer.oldestBytes).toBe(0)
    for (const step of answer.steps) Y.applyUpdate(doc, bytes(step.update))
    expect(values(doc)).toEqual([{ [name.id]: 'a' }])
  })
})

describe('compacting', () => {
  async function aged() {
    const world = await room({ detailDays: 2, snapshotDays: 5 })
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, { values: { [name.id]: 'v0' } })
    await world.send(ana, 'ana')
    return { world, ana, name, record }
  }

  it('leaves what is inside the detailed period alone', async () => {
    const { world, ana, name, record } = await aged()
    world.pass(SESSION_GAP_MS)
    setValue(ana, record.id, name.id, 'v1')
    await world.send(ana, 'ana')
    world.pass(DAY)
    await world.compact()
    expect(await world.steps()).toHaveLength(2)
  })

  it('merges a day’s older changes into one step that names everyone in it', async () => {
    const { world, ana, name, record } = await aged()
    const ben = world.copy()
    world.pass(SESSION_GAP_MS)
    setValue(ben, record.id, name.id, 'v1')
    await world.send(ben, 'ben')
    Y.applyUpdate(ana, Y.encodeStateAsUpdate(world.server))
    world.pass(SESSION_GAP_MS)
    setValue(ana, record.id, name.id, 'v2')
    await world.send(ana, 'ana')
    const before = world.history.bytes

    world.pass(3 * DAY)
    await world.compact()
    const versions = await world.steps()
    const oldest = world.history.oldest
    // The first step changed the structure, so it stays apart from the two after it.
    expect(versions.map(({ version, by, structure }) => ({ version, by, structure }))).toEqual([
      { version: 3, by: ['ben', 'ana'], structure: false },
      { version: 1, by: ['ana'], structure: true },
    ])
    expect(oldest).toBe(0)
    expect(values(await world.history.at(3))).toEqual([{ [name.id]: 'v2' }])
    expect(values(await world.history.at(1))).toEqual([{ [name.id]: 'v0' }])
    await expect(world.history.at(2)).rejects.toThrow(/no version 2/)
    expect(world.history.bytes).toBeLessThanOrEqual(before)
  })

  it('folds what has aged out of the history into the oldest state, and drops its lost values', async () => {
    const { world, ana, name, record } = await aged()
    const ben = world.copy()
    setValue(ana, record.id, name.id, 'from ana')
    setValue(ben, record.id, name.id, 'from ben')
    await world.send(ana, 'ana')
    await world.send(ben, 'ben')
    expect((await world.history.lost()).lost).toHaveLength(1)

    world.pass(8 * DAY)
    Y.applyUpdate(ana, Y.encodeStateAsUpdate(world.server))
    setValue(ana, record.id, name.id, 'today')
    await world.send(ana, 'ana')
    await world.compact()

    const versions = await world.steps()
    const oldest = world.history.oldest
    expect(versions.map((entry) => entry.version)).toEqual([oldest + 1])
    expect(values(await world.history.at(oldest))[0]![name.id]).toMatch(/^from /)
    expect(values(await world.history.at(oldest + 1))).toEqual([{ [name.id]: 'today' }])
    expect((await world.history.lost()).lost).toEqual([])
    const keys = [...world.store.data.keys()]
    expect(keys.filter((key) => key.startsWith('history:entry:'))).toHaveLength(1)
    expect(keys.filter((key) => key.startsWith('history:lost:'))).toHaveLength(0)
  })

  it('keeps nothing but the current state when both periods are zero', async () => {
    const world = await room({ detailDays: 0, snapshotDays: 0 })
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    addRecord(ana, { values: { [name.id]: 'only' } })
    await world.send(ana, 'ana')
    world.pass(1)
    await world.compact()
    const versions = await world.steps()
    const oldest = world.history.oldest
    expect(versions).toEqual([])
    expect(values(await world.history.at(oldest))).toEqual([{ [name.id]: 'only' }])
  })

  it('keeps recording after everything was folded away', async () => {
    const world = await room({ detailDays: 0, snapshotDays: 0 })
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    await world.send(ana, 'ana')
    world.pass(1)
    await world.compact()
    addRecord(ana, { values: { [name.id]: 'next' } })
    await world.send(ana, 'ana')
    const versions = await world.steps()
    expect(versions).toHaveLength(1)
    expect(values(await world.history.at(versions[0]!.version))).toEqual([{ [name.id]: 'next' }])
  })
})

describe('saving a document as a snapshot and the changes since', () => {
  /** What a room that loads would hold: its snapshot with the changes since replayed. */
  async function loaded(world: Awaited<ReturnType<typeof room>>, snapshot: Uint8Array | null, through: number) {
    const doc = new Y.Doc()
    if (snapshot) Y.applyUpdate(doc, snapshot)
    const pending = await world.history.changesSince(through)
    for (const update of pending.updates) Y.applyUpdate(doc, update)
    return { doc, pending }
  }

  it('rebuilds the document from nothing but the stored changes', async () => {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, { values: { [name.id]: 'a' } })
    await world.send(ana, 'ana')
    const ben = world.copy()
    setValue(ben, record.id, name.id, 'b')
    deleteRecord(ana, record.id)
    await world.send(ben, 'ben')
    await world.send(ana, 'ana')

    const { doc, pending } = await loaded(world, null, 0)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(Y.encodeStateAsUpdate(world.server))
    expect(pending.rows).toBe((await world.steps()).length)
    expect(pending.newestAt).toBe(world.now())
  })

  it('replays only what came after the snapshot, and leaves the entries the snapshot holds alone', async () => {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, { values: { [name.id]: 'a' } })
    await world.send(ana, 'ana')
    const snapshot = Y.encodeStateAsUpdate(world.server)
    const through = world.history.head
    world.history.seal(through)

    // Close enough to join the run, were the run not held by the snapshot.
    setValue(ana, record.id, name.id, 'b')
    await world.send(ana, 'ana')
    expect(world.history.head).toBe(through + 1)

    const { doc, pending } = await loaded(world, snapshot, through)
    expect(pending.rows).toBe(1)
    expect(values(doc)).toEqual([{ [name.id]: 'b' }])
  })

  it('never folds away a change the snapshot does not hold, however short the history is kept', async () => {
    const world = await room({ detailDays: 0, snapshotDays: 0 })
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    await world.send(ana, 'ana')
    const snapshot = Y.encodeStateAsUpdate(world.server)
    const through = world.history.head
    world.history.seal(through)
    addRecord(ana, { values: { [name.id]: 'after' } })
    await world.send(ana, 'ana')
    world.pass(1)
    await world.compact(through)

    expect(world.history.oldest).toBe(through)
    const { doc } = await loaded(world, snapshot, through)
    expect(values(doc)).toEqual([{ [name.id]: 'after' }])
  })

  it('still rebuilds the document when a snapshot is older than the oldest state kept', async () => {
    const world = await room({ detailDays: 0, snapshotDays: 0 })
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    addRecord(ana, { values: { [name.id]: 'folded' } })
    await world.send(ana, 'ana')
    world.pass(1)
    await world.compact()
    const { doc } = await loaded(world, null, 0)
    expect(values(doc)).toEqual([{ [name.id]: 'folded' }])
  })

  it('answers a save with the bytes it stored', async () => {
    const world = await room()
    addField(world.server, { name: 'Name', kind: 'text' })
    expect(await world.history.flush()).toBeGreaterThan(0)
    expect(await world.history.flush()).toBe(0)
  })
})

describe('reading the history as stretches of work', () => {
  it('gathers steps with less than an hour of quiet between them, each still there to read', async () => {
    const world = await room()
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const record = addRecord(ana, { values: { [name.id]: 'a' } })
    await world.send(ana, 'ana')
    const ben = world.copy()
    setValue(ben, record.id, name.id, 'b')
    await world.send(ben, 'ben')
    world.pass(SESSION_GAP_MS)
    Y.applyUpdate(ana, Y.encodeStateAsUpdate(world.server))
    setValue(ana, record.id, name.id, 'c')
    await world.send(ana, 'ana')

    const { sessions } = await world.history.versions()
    expect(sessions.map(({ by, structure, steps }) => ({ by, structure, steps: steps.map((step) => step.version) }))).toEqual([
      { by: ['ana'], structure: false, steps: [3] },
      { by: ['ben', 'ana'], structure: true, steps: [2, 1] },
    ])
    expect(sessions[1]!.from).toBe(sessions[1]!.steps[1]!.from)
    expect(sessions[1]!.to).toBe(sessions[1]!.steps[0]!.to)
    expect(values(await world.history.at(2))).toEqual([{ [name.id]: 'b' }])
  })
})

describe('building several versions in one pass', () => {
  /** A history that starts from a stored state and has four steps, each by someone else, over formatted text, links, outcomes, counts and a conflict. */
  async function changed() {
    const seed = new Y.Doc()
    const [table, title, notes, done] = applyChanges(seed, [
      { op: 'add_table', name: 'Tasks', as: 't' },
      { op: 'add_field', table: '@t', name: 'Title', kind: 'text', as: 'title' },
      { op: 'add_field', table: '@t', name: 'Notes', kind: 'richtext', as: 'notes' },
      { op: 'add_field', table: '@t', name: 'Done', kind: 'counter', as: 'done' },
      { op: 'add_field', table: '@t', name: 'When', kind: 'schedule', as: 'when' },
      { op: 'add_field', table: '@t', name: 'Blocks', kind: 'reference', target: '@t', several: true, as: 'blocks' },
      { op: 'add_record', table: '@t', as: 'a', values: { '@title': 'Water plants', '@notes': 'Use the **small** can.', '@when': { start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } } } },
      { op: 'add_record', table: '@t', as: 'b', values: { '@title': 'Buy a can' } },
      { op: 'add_link', field: '@blocks', from: '@b', to: '@a' },
      { op: 'set_outcome', record: '@a', field: '@when', scheduled: '2026-01-05', state: 'done', on: '2026-01-05' },
      { op: 'count', record: '@a', field: '@done', by: 2 },
    ]).map((made) => made.id)
    const [a, b] = readRecords(seed, { table }).map((record) => record.id)

    const store = storage()
    const history = new History(store)
    await history.open(Y.encodeStateAsUpdate(seed), 1_000_000_000_000)
    const server = new Y.Doc()
    Y.applyUpdate(server, Y.encodeStateAsUpdate(seed))
    history.watch(server, (origin) => (typeof origin === 'string' ? origin : 'unknown'))
    const send = async (by: string, change: (doc: Y.Doc) => void) => {
      const doc = new Y.Doc()
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(server))
      change(doc)
      Y.applyUpdate(server, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(server)), by)
      await history.flush()
    }
    await send('ana', (doc) => addConflict(doc, b!, title!, [{ value: 'Buy a can', by: 'ana' }, { value: 'Buy a jug', by: 'ben' }]))
    await send('ben', (doc) => applyChanges(doc, [{ op: 'set_values', record: a!, values: { [title!]: 'Water ferns', [notes!]: 'Use the *big* can.' } }, { op: 'count', record: a!, field: done!, by: 1 }]))
    await send('cy', (doc) => applyChanges(doc, [{ op: 'delete_record', record: b!, confirm: true }, { op: 'change_field', field: title!, name: 'Task' }]))
    await send('dee', (doc) => applyChanges(doc, [{ op: 'add_field', table: table!, name: 'Extra', kind: 'number' }]))
    const read = (doc: Y.Doc) => ({ structure: readStructure(doc), records: readRecords(doc, { table }) })
    return { store, history, server, read, table: table!, a: a!, b: b!, notes: notes! }
  }

  it('gives each version asked for as past gives it one at a time', async () => {
    const { history, read } = await changed()
    expect((await history.versions()).sessions.flatMap((session) => session.steps.map((step) => step.version))).toEqual([4, 3, 2, 1])
    const found = await history.pasts([0, 1, 2, 3, 4])
    expect([...found.keys()].sort()).toEqual([0, 1, 2, 3, 4])
    const reads = new Set<string>()
    for (const version of [0, 1, 2, 3, 4]) {
      const one = await history.past(version)
      expect(found.get(version)!.at).toBe(one.at)
      expect(read(found.get(version)!.doc)).toEqual(read(one.doc))
      reads.add(JSON.stringify(read(one.doc)))
    }
    expect(reads.size).toBe(5)
  })

  it('reads the stored state and each step’s changes once, however many versions are asked for', async () => {
    const { store, history } = await changed()
    const got = vi.spyOn(store, 'get')
    const listed = vi.spyOn(store, 'list')
    await history.pasts([0, 1, 2, 3, 4])
    const keys = got.mock.calls.flatMap(([keys]) => (Array.isArray(keys) ? keys : [keys]))
    expect(keys.some((key) => key.startsWith('history:base:'))).toBe(true)
    expect(new Set(keys).size).toBe(keys.length)
    expect(listed).toHaveBeenCalledTimes(1)
  })

  it('keeps an early version as it was while the pass goes on to a later one', async () => {
    const { history, read } = await changed()
    const found = await history.pasts([4, 1])
    const early = read(found.get(1)!.doc)
    expect(early.records.map((record) => record.values)).toHaveLength(2)
    expect(early.records[1]!.conflicts).toBeDefined()
    expect(early.structure.tables[0]!.fields.map((field) => field.name)).not.toContain('Extra')
    expect(read(found.get(4)!.doc).structure.tables[0]!.fields.map((field) => field.name)).toContain('Extra')
    expect(early).toEqual(read((await history.past(1)).doc))
  })

  it('leaves out a version it does not keep and answers the rest, the oldest state with no time', async () => {
    const { history } = await changed()
    const found = await history.pasts([-1, 0, 2, 9, 99])
    expect([...found.keys()].sort()).toEqual([0, 2])
    expect(found.get(0)!.at).toBeNull()
    expect(found.get(2)!.at).toBe((await history.past(2)).at)
    expect((await history.pasts([7, 99])).size).toBe(0)
  })

  it('restores the same from a version kept in the pass as from one built alone', async () => {
    const { history, server, read, a, b, notes } = await changed()
    const found = await history.pasts([1, 2, 3])
    for (const version of [1, 2]) {
      for (const changes of [
        [{ op: 'restore_version', version }],
        [{ op: 'restore_record', version, record: b }],
        [{ op: 'restore_field', version, record: a, field: notes }],
      ]) {
        const alone = await history.past(version)
        const made = (past: Past) => {
          const live = new Y.Doc()
          Y.applyUpdate(live, Y.encodeStateAsUpdate(server))
          applyChanges(live, changes, { past: () => past })
          return read(live)
        }
        const restored = made(found.get(version)!)
        expect(restored).toEqual(made(alone))
        if (version === 1) expect(restored).not.toEqual(read(server))
      }
    }
  })
})

describe('a thinning after an older step grew past a newer one', () => {
  it('folds only the run of steps from the oldest that have all aged, leaving no step stored that nothing reads or counts', async () => {
    const world = await room({ detailDays: 1, snapshotDays: 0 })
    const ana = world.copy()
    const name = addField(ana, { name: 'Name', kind: 'text' })
    const other = addField(ana, { name: 'Other', kind: 'text' })
    const record = addRecord(ana, {})
    await world.send(ana, 'ana')
    const ben = world.copy()
    setValue(ana, record.id, name.id, 'a1')
    await world.send(ana, 'ana')
    world.pass(60 * 1000)
    setValue(ben, record.id, other.id, 'b1')
    await world.send(ben, 'ben')
    // Ana's run grows past Ben's step, which ages first.
    world.pass(49 * 60 * 1000)
    setValue(ana, record.id, name.id, 'a2')
    await world.send(ana, 'ana')
    world.pass(DAY - 20 * 60 * 1000)
    await world.compact()

    expect((await world.steps()).map((step) => step.by)).toEqual([['ben'], ['ana']])
    const entries = [...world.store.data].filter(([key]) => key.startsWith('history:entry:')).map(([, entry]) => entry as { version: number; bytes: number })
    expect(entries.every((entry) => entry.version > world.history.oldest)).toBe(true)
    expect(world.history.bytes).toBe(world.history.oldestBytes + entries.reduce((sum, entry) => sum + entry.bytes, 0))

    world.pass(DAY)
    await world.compact()
    expect(await world.steps()).toEqual([])
    expect(values(await world.history.at(world.history.oldest))).toEqual([{ [name.id]: 'a2', [other.id]: 'b1' }])
  })

})
