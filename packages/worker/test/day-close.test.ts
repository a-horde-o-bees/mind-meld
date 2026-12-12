import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { normalize } from '@mind-meld/document/collab/normalize'
import { setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord } from '@mind-meld/document/collab/things'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { History, JOIN_REACH, SESSION_GAP_MS } from '../src/history'
import { AGENT_PATH, Room, SIZES_PATH, USER_HEADERS } from '../src/room'
import { TWICE_MOST_BYTES, SavedDocument, type HistorySizes } from '../src/saved-document'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'

// Counted, to hold that a day is measured only where a change may close it.
vi.mock('@mind-meld/document/collab/normalize', async (original) => {
  const actual = await original<typeof import('@mind-meld/document/collab/normalize')>()
  return { normalize: vi.fn(actual.normalize) }
})

/** Each normalising of a document, the first step of every measurement, from here on. */
function measuring() {
  vi.mocked(normalize).mockClear()
  return () => vi.mocked(normalize).mock.calls.length
}

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
const START = Date.UTC(2026, 10, 2)

const dayKey = (day: number) => `history:day:${String(day).padStart(12, '0')}`

/** What a document takes laid out the one way its state decides: a copy, so the document itself is left as it is. */
function measured(doc: Y.Doc): number {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  normalize(copy)
  return Y.encodeStateAsUpdate(copy).byteLength
}

/** Every second document the history builds beside the room's own, by replaying itself into it. */
function builds() {
  const spied = History.prototype as unknown as Record<'build' | 'replay' | 'apply', (...args: unknown[]) => unknown>
  return [vi.spyOn(spied, 'build'), vi.spyOn(spied, 'replay'), vi.spyOn(spied, 'apply')]
}

/** How many times a second document was built: a replay asked for no version builds none. */
const built = (spies: ReturnType<typeof builds>) => spies.flatMap((spy) => spy.mock.calls).filter((args) => !(Array.isArray(args[0]) && args[0].length === 0)).length

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** One room's storage and the room waking over it, with a clock that starts at midnight UTC. */
function world() {
  const store = memoryStorage()
  let now = START
  let who = 'ana'
  const wake = async () => {
    const doc = new Y.Doc()
    const history = new History(store)
    const saved = new SavedDocument(store, history, () => 'document_a', () => {})
    await saved.load(doc, () => now)
    history.watch(doc, () => who, () => now)
    return { doc, history, saved, save: () => saved.save(doc) }
  }
  return { store, wake, now: () => now, pass: (ms: number) => (now += ms), as: (writer: string) => (who = writer) }
}

/** A room awake over a day of changes at 9 and at 14, each a step of its own. */
async function aDay() {
  const room = world()
  room.pass(9 * HOUR)
  const awake = await room.wake()
  const name = addField(awake.doc, { name: 'Name', kind: 'text' }).id
  const record = addRecord(awake.doc, { values: { [name]: 'morning' } }).id
  await awake.save()
  room.pass(5 * HOUR)
  setValue(awake.doc, record, name, 'afternoon')
  await awake.save()
  return { room, awake, name, record }
}

describe('closing a day', () => {
  it('writes the day’s record as the next step begins after midnight, measured on the room’s own document just before it, building nothing', async () => {
    const { room, awake, name, record } = await aDay()
    room.pass(DAY - 14 * HOUR + 8 * HOUR)
    const expected = { reach: awake.history.head, base: measured(awake.doc) }
    const spies = builds()
    const listed = vi.spyOn(room.store, 'list')
    const got = vi.spyOn(room.store, 'get')
    setValue(awake.doc, record, name, 'the next morning')
    await awake.save()
    expect(room.store.data.get(dayKey(START))).toEqual(expected)
    expect(built(spies)).toBe(0)
    // The save read the newest entries alone, and nothing of the oldest state or any entry's changes.
    for (const [options] of listed.mock.calls) expect(options.limit).toBeLessThanOrEqual(JOIN_REACH)
    expect(got.mock.calls.flatMap(([keys]) => [keys].flat()).filter((key) => key.startsWith('history:base:') || key.startsWith('history:update:'))).toEqual([])
  })

  it('sets no timer, and starts no fill when every day closed with its record', async () => {
    const { room, awake, name, record } = await aDay()
    room.pass(DAY)
    const timers = vi.spyOn(globalThis, 'setTimeout')
    setValue(awake.doc, record, name, 'the next day')
    await awake.save()
    expect(room.store.data.has(dayKey(START))).toBe(true)
    expect(timers).not.toHaveBeenCalled()
  })

  /** A room awake as one writer types into one value from a quarter hour before midnight to past it, each keystroke saved. */
  async function across() {
    const room = world()
    room.pass(DAY - HOUR / 4)
    const awake = await room.wake()
    const name = addField(awake.doc, { name: 'Name', kind: 'text' }).id
    const other = addField(awake.doc, { name: 'Other', kind: 'text' }).id
    const record = addRecord(awake.doc, {}).id
    await awake.save()
    setValue(awake.doc, record, name, 'b')
    await awake.save()
    const measures = measuring()
    for (const typed of ['be', 'bef', 'befo', 'after', 'after midnight']) {
      room.pass(HOUR / 12)
      setValue(awake.doc, record, name, typed)
      await awake.save()
    }
    return { room, awake, record, other, measures, run: awake.history.head }
  }

  it('measures nothing while one writer’s run goes on across midnight as one step, nor while a second writer begins a step during it, and measures the day once, at the first change made once both have ended', async () => {
    const { room, awake, record, other, measures, run } = await across()
    expect(measures()).toBe(0)
    expect((await awake.history.versions()).sessions[0]!.steps[0]).toMatchObject({ version: run })
    room.as('ben')
    room.pass(HOUR / 12)
    setValue(awake.doc, record, other, 'ben while ana is mid-run')
    await awake.save()
    expect(measures()).toBe(0)
    expect(room.store.data.has(dayKey(START))).toBe(false)
    const head = awake.history.head
    room.pass(HOUR)
    const expected = measured(awake.doc)
    const closing = measuring()
    room.as('cy')
    setValue(awake.doc, record, other, 'once nothing is in progress')
    await awake.save()
    expect(closing()).toBe(1)
    expect(room.store.data.get(dayKey(START))).toEqual({ reach: head, base: expected })
  })

  it('measures nothing as the same writer turns from the run to a step of its own after midnight: that step belongs to the day too, which closes once nothing is in progress', async () => {
    const { room, awake, record, other, measures } = await across()
    room.pass(HOUR / 12)
    setValue(awake.doc, record, other, 'the same writer, another field')
    await awake.save()
    expect(measures()).toBe(0)
    expect(room.store.data.has(dayKey(START))).toBe(false)
    const turned = awake.history.head
    room.pass(HOUR)
    const expected = measured(awake.doc)
    const closing = measuring()
    setValue(awake.doc, record, other, 'an hour later')
    await awake.save()
    expect(closing()).toBe(1)
    expect(room.store.data.get(dayKey(START))).toEqual({ reach: turned, base: expected })
  })

  it('takes a transaction that makes nothing, or from which no update results, as no change: no step, no day closed, and its measurement still stands', async () => {
    const { room, awake, name, record } = await aDay()
    room.pass(DAY - 14 * HOUR + 8 * HOUR)
    const head = awake.history.head
    const writers = awake.history.writers()
    const expected = measured(awake.doc)
    const measures = measuring()
    awake.doc.transact(() => {})
    // Everything in it is already known, as with a change made and taken back before its transaction ends.
    Y.applyUpdate(awake.doc, Y.encodeStateAsUpdate(awake.doc))
    await awake.save()
    expect(awake.history.head).toBe(head)
    expect(awake.history.writers()).toEqual(writers)
    expect(room.store.data.has(dayKey(START))).toBe(false)
    setValue(awake.doc, record, name, 'the next morning')
    await awake.save()
    // Measured once, before the first of them, and that stood for the change that closed the day.
    expect(measures()).toBe(1)
    expect(room.store.data.get(dayKey(START))).toEqual({ reach: head, base: expected })
  })

  it('writes the record of the newest step’s day as a room wakes days later, on the document it loads, building nothing', async () => {
    const { room, awake } = await aDay()
    const expected = { reach: awake.history.head, base: measured(awake.doc) }
    room.pass(3 * DAY)
    const spies = builds()
    const woken = await room.wake()
    expect(room.store.data.get(dayKey(START))).toEqual(expected)
    expect(built(spies)).toBe(0)
  })

  it('waits, as a room wakes within an hour of the last change, for no change to be able to join the step in progress', async () => {
    const room = world()
    room.pass(DAY - HOUR / 4)
    const awake = await room.wake()
    const name = addField(awake.doc, { name: 'Name', kind: 'text' }).id
    const record = addRecord(awake.doc, {}).id
    await awake.save()
    setValue(awake.doc, record, name, 'before midnight')
    await awake.save()
    room.pass(HOUR / 2)
    const woken = await room.wake()
    expect(room.store.data.has(dayKey(START))).toBe(false)
    setValue(woken.doc, record, name, 'after midnight, the same step')
    await woken.save()
    expect(room.store.data.has(dayKey(START))).toBe(false)
    room.pass(SESSION_GAP_MS)
    const expected = { reach: woken.history.head, base: measured(woken.doc) }
    await room.wake()
    expect(room.store.data.get(dayKey(START))).toEqual(expected)
  })

  it('does not measure the document while the history does not make it, and keeps the day open until a change it can measure', async () => {
    const { room, awake, name, record } = await aDay()
    room.pass(DAY)
    awake.history.makesDocument(false)
    const measures = measuring()
    setValue(awake.doc, record, name, 'the next day')
    await awake.save()
    expect(measures()).toBe(0)
    expect(room.store.data.has(dayKey(START))).toBe(false)
    const head = awake.history.head
    awake.history.makesDocument(true)
    room.pass(HOUR)
    const expected = measured(awake.doc)
    setValue(awake.doc, record, name, 'an hour later')
    await awake.save()
    expect(room.store.data.get(dayKey(START))).toEqual({ reach: head, base: expected })
  })

  it('lists a step begun after midnight with the day it belongs to once the run it went with is folded away, so the figures start there', async () => {
    const room = world()
    room.pass(DAY - HOUR / 6)
    const awake = await room.wake()
    const name = addField(awake.doc, { name: 'Name', kind: 'text' }).id
    const other = addField(awake.doc, { name: 'Other', kind: 'text' }).id
    const record = addRecord(awake.doc, {}).id
    await awake.save()
    for (const [writer, field, after] of [['ana', name, 0], ['ben', other, HOUR / 3], ['ana', name, HOUR / 6], ['ben', other, HOUR / 12]] as const) {
      room.as(writer)
      room.pass(after)
      setValue(awake.doc, record, field, `${writer} at ${room.now()}`)
      await awake.save()
    }
    // Ana's run, ended at 00:20, is folded away; Ben's, begun at 00:10 and going on to 00:25, is kept.
    expect(await awake.history.compact(START + DAY + HOUR / 3 + HOUR / 30, { detailDays: 0, snapshotDays: 0 }, awake.history.head)).toBe('at load')
    // The fold is carried out as the room loads again.
    const folded = await room.wake()
    const steps = (await folded.history.versions()).sessions.flatMap((session) => session.steps)
    expect(steps.map((step) => step.by)).toEqual([['ben']])
    expect(steps[0]!.from).toBeGreaterThan(START + DAY)
    room.pass(DAY)
    const sizes = await folded.saved.historySizes(folded.doc, room.now())
    expect(sizes.days[0]).toMatchObject({ start: START, frees: 0 })
    const copy = await room.wake()
    const was = copy.saved.bytes
    expect(await copy.saved.discardHistory(copy.doc, START + DAY, room.now())).toBe(false)
    expect(was - copy.saved.bytes).toBe(sizes.days[1]!.frees)
  })

  it('lets a fill find the days where the room closed them, from the stored steps alone, and measures the same records', async () => {
    const { room, awake, record, other } = await across()
    room.as('ben')
    room.pass(HOUR / 12)
    setValue(awake.doc, record, other, 'ben while ana is mid-run')
    await awake.save()
    for (const [writer, after] of [['cy', HOUR + HOUR / 12], ['ana', DAY], ['ben', DAY + HOUR]] as const) {
      room.as(writer)
      room.pass(after)
      setValue(awake.doc, record, other, `${writer} later`)
      await awake.save()
    }
    const live = [...room.store.data].filter(([key]) => key.startsWith('history:day:'))
    expect(live).toHaveLength(3)
    for (const [key] of live) room.store.data.delete(key)
    const woken = await room.wake()
    await woken.saved.startFill()
    expect([...room.store.data].filter(([key]) => key.startsWith('history:day:'))).toEqual(live)
  })
})

describe('days whose records are lost', () => {
  /** Lose the days' records, as for a fill to measure them again. */
  function loseRecords(store: ReturnType<typeof memoryStorage>) {
    for (const key of [...store.data.keys()]) if (key.startsWith('history:day:')) store.data.delete(key)
  }

  it('are measured again by a fill while two copies of the document fit, so the figures are whole and exact', async () => {
    const { room, awake, name, record } = await aDay()
    for (let day = 1; day < 4; day++) {
      room.pass(DAY)
      setValue(awake.doc, record, name, `day ${day}`)
      await awake.save()
    }
    loseRecords(room.store)
    const woken = await room.wake()
    const first = await woken.saved.historySizes(woken.doc, room.now())
    expect(first.complete).toBe(false)
    await woken.saved.whenFilled()
    const sizes = await woken.saved.historySizes(woken.doc, room.now())
    expect(sizes.complete).toBe(true)
    expect(sizes.days.every((day) => day.frees !== null)).toBe(true)
  })

  it('stay unmeasured past the size two copies fit in, without a fill: the figures say so, and cutting at a recorded day or everything is still exact', async () => {
    const room = world()
    room.pass(9 * HOUR)
    const awake = await room.wake()
    const name = addField(awake.doc, { name: 'Name', kind: 'text' }).id
    const notes = addField(awake.doc, { name: 'Notes', kind: 'text' }).id
    const record = addRecord(awake.doc, { values: { [notes]: 'x'.repeat(TWICE_MOST_BYTES) } }).id
    await awake.save()
    for (let day = 1; day < 4; day++) {
      room.pass(DAY)
      setValue(awake.doc, record, name, `day ${day}`)
      await awake.save()
    }
    loseRecords(room.store)
    room.pass(DAY)
    const spies = builds()
    const woken = await room.wake()
    setValue(woken.doc, record, name, 'today')
    await woken.save()
    const sizes = await woken.saved.historySizes(woken.doc, room.now())
    await woken.saved.whenFilled()
    expect(built(spies)).toBe(0)
    // The day the room woke on closed on its own document; the three before it lost their records.
    expect(sizes.days.map((day) => day.frees === null)).toEqual([false, true, true, true, false])
    expect(sizes.complete).toBe(true)

    const kept = new Map([...room.store.data].map(([key, value]) => [key, structuredClone(value)]))
    for (const [index, before] of [[0, sizes.days[0]!.start], [4, sizes.days[4]!.start], [5, room.now()]] as const) {
      const copy = await room.wake()
      const was = copy.saved.bytes
      await copy.saved.discardHistory(copy.doc, before, room.now())
      const frees = index === 5 ? sizes.stored - sizes.contents : sizes.days[index]!.frees
      expect(was - (await room.wake()).saved.bytes).toBe(frees)
      room.store.data.clear()
      for (const [key, value] of kept) room.store.data.set(key, structuredClone(value))
    }
  })
})

describe('a room closing a day', () => {
  async function scene() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(START + 10 * HOUR)
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    const household = await createCollection(db, ana, 'Household')
    await resolveRoomAccess(db, ana, 'document_a', household.id)
    const store = memoryStorage()
    const wake = async () => {
      const ctx = { id: { name: 'document_a' }, storage: store, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => [], waitUntil: () => {} }
      const server = new Room(ctx as never, { DB: db } as never)
      await server.fetch(new Request('https://room.internal/', { method: 'GET' }))
      return server
    }
    const call = async (room: Room, body: Record<string, unknown>) => {
      const response = await room.fetch(new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify({ people: {}, ...body }), headers: { [USER_HEADERS.id]: ana } }))
      return { status: response.status, body: (await response.json()) as { result?: unknown; error?: string } }
    }
    const agent = async (room: Room, name: string) => {
      expect((await call(room, { call: 'change', changes: [{ op: 'add_table', name }] })).status).toBe(200)
    }
    return { store, wake, agent, call }
  }

  it('closes the day before on an agent’s change made the day after, on the document as it stood, building nothing', async () => {
    const { store, wake, agent } = await scene()
    const room = await wake()
    await agent(room, 'Chores')
    await agent(room, 'Errands')
    const head = (store.data.get('history:meta') as { next: number }).next - 1
    vi.setSystemTime(START + DAY + 10 * HOUR)
    const expected = { reach: head, base: measured(room.document) }
    const spies = builds()
    await agent(room, 'Garden')
    expect(store.data.get(dayKey(START))).toEqual(expected)
    expect(built(spies)).toBe(0)
  })

  it('records no step, closes no day and measures nothing more for a what-if, a list held for accepting or a refused one taken back while a day is due, and the next change closes the day exactly', async () => {
    const { store, wake, agent, call } = await scene()
    const room = await wake()
    await agent(room, 'Chores')
    const table = (store.data.get('history:meta') as { next: number }).next - 1
    const head = table
    vi.setSystemTime(START + DAY + 10 * HOUR)
    const expected = measured(room.document)
    const vector = Y.encodeStateVector(room.document)
    const measures = measuring()
    const asked = await call(room, { call: 'what_if', changes: [{ op: 'add_table', name: 'Only asked about' }] })
    expect(asked.status).toBe(200)
    const tables = (await call(room, { call: 'structure' })).body.result as { tables: { id: string; name: string }[] }
    const chores = tables.tables.find((each) => each.name === 'Chores')!.id
    const held = await call(room, { call: 'change', changes: [{ op: 'add_field', table: chores, name: 'Size', kind: 'number' }, { op: 'delete_table', table: chores }] })
    const refused = await call(room, { call: 'change', changes: [{ op: 'add_field', table: chores, name: 'Size', kind: 'number' }, { op: 'add_field', table: 'no such table', name: 'Size', kind: 'number' }] })
    expect([held.status, refused.status]).toEqual([400, 400])
    expect(held.body).toHaveProperty('consequences')
    expect(refused.body.error).toMatch(/no such table/)
    expect(Y.encodeStateVector(room.document)).toEqual(vector)
    expect((store.data.get('history:meta') as { next: number }).next - 1).toBe(head)
    expect(store.data.has(dayKey(START))).toBe(false)
    expect(measures()).toBe(1)
    await agent(room, 'Garden')
    expect(measures()).toBe(1)
    expect(store.data.get(dayKey(START))).toEqual({ reach: head, base: expected })
  })

  it('closes the day as it wakes for its figures days later, building nothing', async () => {
    const { store, wake, agent } = await scene()
    const before = await wake()
    await agent(before, 'Chores')
    const expected = { reach: (store.data.get('history:meta') as { next: number }).next - 1, base: measured(before.document) }
    vi.setSystemTime(START + 3 * DAY + 10 * HOUR)
    const spies = builds()
    const room = await wake()
    const sizes = (await (await room.fetch(new Request(`https://room.internal${SIZES_PATH}`))).json()) as HistorySizes
    expect(store.data.get(dayKey(START))).toEqual(expected)
    expect(built(spies)).toBe(0)
    expect(sizes.complete).toBe(true)
    expect(sizes.days.every((day) => day.frees !== null)).toBe(true)
  })
})
