import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { richText, setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { PENDING_ROWS } from '../src/compaction'
import { normalize } from '@mind-meld/document/collab/normalize'
import { History, SESSION_GAP_MS } from '../src/history'
import { SavedDocument, type HistorySizes } from '../src/saved-document'
import { memoryStorage } from './history-storage'

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

const values = (doc: Y.Doc) => listRecords(doc).map((record) => record.values)

/** One room's storage, and the room waking over it, with a clock that starts at midnight UTC. */
function world() {
  const store = memoryStorage()
  const start = Date.UTC(2026, 10, 2)
  let now = start
  const logs: { rule: string }[] = []
  // A room woken again replaces the one before, once that one's fill ends, or plainly has stopped.
  let previous: SavedDocument | null = null
  let current = 0
  const wake = async (pause?: () => Promise<void>) => {
    if (previous) await Promise.race([previous.whenFilled(), new Promise((resolve) => setTimeout(resolve, 50))])
    const mine = ++current
    const paused = () => (mine !== current ? new Promise<void>(() => {}) : (pause ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0))))())
    const doc = new Y.Doc()
    const history = new History(store)
    const saved = new SavedDocument(store, history, () => 'doc_a', (line) => logs.push(JSON.parse(line)), paused)
    await saved.load(doc, () => now)
    history.watch(doc, () => 'ana', () => now)
    previous = saved
    return { doc, history, saved, save: () => saved.save(doc) }
  }
  const settle = () => previous?.whenFilled()
  return { store, logs, start, wake, settle, now: () => now, pass: (ms: number) => (now += ms) }
}

/**
 * A document worked on at 9 each morning for `days` days, a value rewritten
 * each day, with the room sleeping overnight. Answers what each version held
 * and when each day's work was done.
 */
async function worked(days = 4) {
  const room = world()
  room.pass(9 * HOUR)
  const first = await room.wake()
  const name = addField(first.doc, { name: 'Name', kind: 'text' })
  const record = addRecord(first.doc, { values: { [name.id]: 'day 0' } })
  await first.save()
  const made = [room.now()]
  for (let day = 1; day < days; day++) {
    room.pass(DAY)
    const woken = await room.wake()
    setValue(woken.doc, record.id, name.id, `day ${day}`)
    await woken.save()
    made.push(room.now())
  }
  return { room, name, record, made }
}

/** What a document takes laid out the one way its state decides, as every measured encoding is. */
const encodedLength = (doc: Y.Doc) => {
  normalize(doc)
  return Y.encodeStateAsUpdate(doc).byteLength
}

const stepsOf = async (history: History) => (await history.versions()).sessions.flatMap((session) => session.steps).reverse()

describe('discarding a document’s history before an instant', () => {
  it('keeps the document as it stood at that instant as the oldest state, and every step after it as it was', async () => {
    const { room, name, made } = await worked()
    const before = await room.wake()
    const kept = (await stepsOf(before.history)).filter((step) => step.to >= made[2]!)
    const keptChanges = (await before.history.whole()).steps.filter((step) => step.to >= made[2]!)

    await before.saved.discardHistory(before.doc, made[2]!)

    const after = await room.wake()
    const oldest = after.history.oldest
    expect(values(await after.history.at(oldest))).toEqual([{ [name.id]: 'day 1' }])
    expect(await stepsOf(after.history)).toEqual(kept)
    expect((await after.history.whole()).steps).toEqual(keptChanges)
    expect(values(after.doc)).toEqual([{ [name.id]: 'day 3' }])
  })

  it('discards every step for an instant at or after now, leaving the document as it is', async () => {
    const { room, name } = await worked()
    const before = await room.wake()
    const head = before.history.head

    await before.saved.discardHistory(before.doc, room.now(), room.now())

    const after = await room.wake()
    expect(await stepsOf(after.history)).toEqual([])
    expect(after.history.oldest).toBe(head)
    expect(values(await after.history.at(head))).toEqual([{ [name.id]: 'day 3' }])
    expect(values(after.doc)).toEqual([{ [name.id]: 'day 3' }])
  })

  it('changes nothing for an instant before the oldest step kept', async () => {
    const { room, made } = await worked()
    const before = await room.wake()
    const stored = new Map(room.store.data)

    await before.saved.discardHistory(before.doc, made[0]! - 1)

    expect(room.store.data).toEqual(stored)
  })

  it('keeps whole a step still being made at the instant, and every step after it', async () => {
    const room = world()
    const first = await room.wake()
    const name = addField(first.doc, { name: 'Name', kind: 'text' })
    const record = addRecord(first.doc, {})
    await first.save()
    setValue(first.doc, record.id, name.id, 'a')
    await first.save()
    room.pass(SESSION_GAP_MS - 1)
    setValue(first.doc, record.id, name.id, 'ab')
    await first.save()
    const straddling = (await stepsOf(first.history)).pop()!
    expect(straddling.to).toBeGreaterThan(straddling.from)

    await first.saved.discardHistory(first.doc, straddling.from + 1, room.now())

    expect((await stepsOf(first.history)).pop()).toEqual(straddling)
  })

  it('loads after a cold start with the document whole, also when the discard reached changes no snapshot held', async () => {
    const { room, name, record } = await worked()
    const busy = await room.wake()
    setValue(busy.doc, record.id, name.id, 'unsnapshotted')
    await busy.save()

    await busy.saved.discardHistory(busy.doc, room.now() + 1)

    // Nothing is written but the new oldest state: no snapshot of the whole document.
    expect(room.logs.map((log) => log.rule).filter((rule) => !['quiet hour'].includes(rule))).toEqual([])
    const cold = await room.wake()
    expect(values(cold.doc)).toEqual([{ [name.id]: 'unsnapshotted' }])
    setValue(cold.doc, record.id, name.id, 'after')
    await cold.save()
    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'after' }])
  })

  it('keeps the document once, not as a snapshot and an oldest state both, once everything is discarded, and loads and saves on from there', async () => {
    const { room, name, record } = await worked()
    const woken = await room.wake()
    await woken.saved.discardHistory(woken.doc, room.now(), room.now())

    expect([...room.store.data.keys()].filter((key) => key.startsWith('snapshot:') && key !== 'snapshot:through' && key !== 'snapshot:chunks')).toEqual([])
    expect(woken.saved.bytes).toBe(woken.history.oldestBytes)
    const cold = await room.wake()
    expect(cold.saved.bytes).toBe(woken.saved.bytes)
    expect(values(cold.doc)).toEqual([{ [name.id]: 'day 3' }])

    setValue(cold.doc, record.id, name.id, 'later')
    await cold.save()
    room.pass(2 * HOUR)
    const quiet = await room.wake()
    // Its history replays quickly, so no snapshot keeps it a second time.
    expect(room.logs.map((log) => log.rule)).not.toContain('quiet hour')
    expect(quiet.saved.bytes).toBe(quiet.history.bytes)
    expect(values(quiet.doc)).toEqual([{ [name.id]: 'later' }])
    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'later' }])
  })

  it('never stores more than before, for a document that only grew while its room stayed awake, so no snapshot was ever taken', async () => {
    const room = world()
    room.pass(9 * HOUR)
    const awake = await room.wake()
    const text = awake.doc.getText('notes')
    for (let day = 0; day < 6; day++) {
      text.insert(text.length, `day ${day} `.repeat(400))
      await awake.save()
      room.pass(DAY)
    }
    const kinds = () => {
      const bytes = { snapshot: 0, base: 0, entries: 0 }
      for (const [key, value] of room.store.data) {
        const size = value instanceof ArrayBuffer ? value.byteLength : ((value as { inline?: ArrayBuffer } | null)?.inline?.byteLength ?? 0)
        if (key.startsWith('snapshot:')) bytes.snapshot += size
        else if (key.startsWith('history:base:')) bytes.base += size
        else if (key.startsWith('history:entry:') || key.startsWith('history:update:')) bytes.entries += size
      }
      return bytes
    }
    const before = { stored: awake.saved.bytes, ...kinds() }
    expect(before.snapshot).toBe(0)

    await awake.saved.discardHistory(awake.doc, room.start + 3 * DAY, room.now())

    const after = { stored: awake.saved.bytes, ...kinds() }
    expect(after.stored).toBeLessThanOrEqual(before.stored)
    // The history alone still makes the whole document: no snapshot was written beside it.
    expect(after.snapshot).toBe(0)
    expect(after.base + after.entries).toBe(after.stored)
    const cold = await room.wake()
    expect(cold.saved.bytes).toBe(after.stored)
    expect(cold.doc.getText('notes').toString()).toBe(text.toString())
  })

  it('records no step of its own, and leaves when history was last thinned', async () => {
    const { room, made } = await worked()
    const before = await room.wake()
    const head = before.history.head
    const due = (at: number) => before.history.compactDue(at)
    const dueBefore = [room.now(), room.now() + HOUR].map(due)

    await before.saved.discardHistory(before.doc, made[2]!)

    expect(before.history.head).toBe(head)
    expect([room.now(), room.now() + HOUR].map(due)).toEqual(dueBefore)
  })

  it('leaves the next thinning to the history setting', async () => {
    const { room, name, record, made } = await worked()
    const woken = await room.wake()
    await woken.saved.discardHistory(woken.doc, made[1]!)
    // Two changes in one day, far enough apart to be two steps, which the
    // setting keeps apart for 30 days and then merges into one.
    setValue(woken.doc, record.id, name.id, 'morning')
    await woken.save()
    room.pass(2 * SESSION_GAP_MS)
    setValue(woken.doc, record.id, name.id, 'evening')
    await woken.save()
    const steps = (await stepsOf(woken.history)).length

    room.pass(10 * DAY)
    await woken.saved.thinHistory(room.now(), 365)
    expect(await stepsOf(woken.history)).toHaveLength(steps)

    room.pass(30 * DAY)
    await woken.saved.thinHistory(room.now(), 365)
    expect(await stepsOf(woken.history)).toHaveLength(steps - 1)
    expect(values(woken.doc)).toEqual([{ [name.id]: 'evening' }])
  })
})

/**
 * Hold that each day's figure is, to the byte, what a real discard before
 * that day leaves, and that discarding everything leaves `contents`. Each
 * discard runs on a copy of the room's storage, which is left as it was.
 */
async function holdsExactly(room: ReturnType<typeof world>) {
  const woken = await room.wake()
  await woken.saved.startFill()
  const sizes = await woken.saved.historySizes(woken.doc, room.now())
  expect(sizes.stored).toBe(woken.saved.bytes)
  const kept = new Map([...room.store.data].map(([key, value]) => [key, structuredClone(value)]))
  const restore = () => {
    room.store.data.clear()
    for (const [key, value] of kept) room.store.data.set(key, structuredClone(value))
  }
  expect(sizes.complete).toBe(true)
  let added = 0
  for (const day of sizes.days) {
    expect(day.frees).toBe(added)
    // No discard stores more than before, and a later one frees at least what an earlier one does.
    expect(day.frees).toBeGreaterThanOrEqual(0)
    expect(day.bytes).toBeGreaterThanOrEqual(0)
    added += day.bytes!
    const copy = await room.wake()
    await copy.saved.discardHistory(copy.doc, day.start, room.now())
    expect(sizes.stored - (await room.wake()).saved.bytes).toBe(day.frees)
    restore()
  }
  const copy = await room.wake()
  await copy.saved.discardHistory(copy.doc, room.now(), room.now())
  expect((await room.wake()).saved.bytes).toBe(sizes.contents)
  expect(sizes.contents + added).toBe(sizes.stored)
  restore()
  return sizes
}

/** Make the room's storage as a history kept before days were recorded left it. */
async function predateRecords(room: ReturnType<typeof world>) {
  await room.settle()
  for (const key of [...room.store.data.keys()]) if (key.startsWith('history:day:')) room.store.data.delete(key)
  const { changedAt: _changedAt, closed: _closed, newestDay: _newestDay, unrecorded: _unrecorded, recordRule: _recordRule, ...meta } = room.store.data.get('history:meta') as Record<string, unknown>
  room.store.data.set('history:meta', meta)
}

const records = (room: ReturnType<typeof world>) =>
  [...room.store.data.keys()]
    .filter((key) => key.startsWith('history:day:'))
    .map((key) => new Date(Number(key.slice('history:day:'.length))).toISOString().slice(0, 10))
    .sort()

/** The keys a room writes from here on. */
function writes(room: ReturnType<typeof world>) {
  const keys: string[] = []
  const put = room.store.put
  room.store.put = async (entries) => {
    keys.push(...Object.keys(entries))
    return put(entries)
  }
  return keys
}

describe('what a document’s history adds each day', () => {
  it('lists each UTC day from the oldest step kept to today', async () => {
    const { room } = await worked()
    const woken = await room.wake()
    const { days } = await woken.saved.historySizes(woken.doc, room.now())
    expect(days.map((day) => day.day)).toEqual(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'])
    expect(days.map((day) => day.start)).toEqual([0, 1, 2, 3].map((index) => room.start + index * DAY))
  })

  it('says to the byte what a discard before the start of each day frees, and what discarding everything leaves, with changes no snapshot holds yet', async () => {
    const { room, name, record } = await worked(6)
    const busy = await room.wake()
    setValue(busy.doc, record.id, name.id, 'not in a snapshot yet')
    await busy.save()
    await holdsExactly(room)
  })

  it('builds nothing again when asked again with nothing changed', async () => {
    const { room } = await worked(6)
    const first = await holdsExactly(room)
    const woken = await room.wake()
    const keys = writes(room)
    const reads: string[][] = []
    const get = room.store.get
    room.store.get = (async (keys: string | string[]) => {
      if (Array.isArray(keys)) reads.push(keys)
      return get(keys as never)
    }) as typeof get
    expect(await woken.saved.historySizes(woken.doc, room.now())).toEqual(first)
    expect(keys).toEqual([])
    expect(reads.flat().filter((key) => key.startsWith('history:update:') || key.startsWith('history:base:'))).toEqual([])
  })

  it('stays exact after a new change, building again only what discards reaching that change fold', async () => {
    const { room, name, record } = await worked(6)
    const before = await holdsExactly(room)
    room.pass(DAY)
    const keys = writes(room)
    const woken = await room.wake()
    setValue(woken.doc, record.id, name.id, 'a new day')
    await woken.save()
    await woken.saved.startFill()
    // The day before the new change is recorded as the room wakes on the next, and nothing else is measured again.
    expect(keys.filter((key) => key.startsWith('history:day:'))).toHaveLength(1)
    const after = await holdsExactly(room)
    const settled = before.days.length - 1
    expect(after.days.slice(0, settled).map((day) => day.frees)).toEqual(before.days.slice(0, settled).map((day) => day.frees))
  })

  it('keeps one writer’s run across midnight one step, with the day it began in: a discard before that midnight folds it whole', async () => {
    const room = world()
    room.pass(DAY - SESSION_GAP_MS / 4)
    const woken = await room.wake()
    const name = addField(woken.doc, { name: 'Name', kind: 'text' })
    const other = addField(woken.doc, { name: 'Other', kind: 'text' })
    const record = addRecord(woken.doc, {})
    await woken.save()
    setValue(woken.doc, record.id, name.id, 'before midnight')
    await woken.save()
    room.pass(SESSION_GAP_MS / 2)
    setValue(woken.doc, record.id, name.id, 'after midnight')
    await woken.save()
    const across = (await stepsOf(woken.history)).pop()!
    expect(across.from).toBeLessThan(room.start + DAY)
    expect(across.to).toBeGreaterThan(room.start + DAY)
    // The day closes at the first change once the run has ended: its writer's hour has passed.
    room.pass(SESSION_GAP_MS)
    setValue(woken.doc, record.id, other.id, 'the next step')
    await woken.save()
    const next = (await stepsOf(woken.history)).pop()!
    const sizes = await holdsExactly(room)
    expect(sizes.days.map((day) => day.start)).toEqual([room.start, room.start + DAY])
    const cutting = await room.wake()
    await cutting.saved.discardHistory(cutting.doc, room.start + DAY, room.now())
    expect(cutting.history.oldest).toBe(across.version)
    expect(await stepsOf(cutting.history)).toEqual([next])
  })

  it('stays exact after an ordinary thinning, a new snapshot and a discard', async () => {
    const { room, name, record } = await worked(6)
    const busy = await room.wake()
    for (const value of ['one', 'two']) {
      room.pass(2 * SESSION_GAP_MS)
      setValue(busy.doc, record.id, name.id, value)
      await busy.save()
    }
    await holdsExactly(room)

    room.pass(31 * DAY)
    await busy.saved.thinHistory(room.now(), 365)
    await holdsExactly(room)

    for (let count = 0; count <= PENDING_ROWS; count++) {
      room.pass(2 * SESSION_GAP_MS)
      setValue(busy.doc, record.id, name.id, `busy ${count}`)
      await busy.save()
    }
    await room.wake()
    expect(room.logs.map((log) => log.rule)).toContain('pending rows')
    await holdsExactly(room)

    const sizes = await holdsExactly(room)
    const cutting = await room.wake()
    await cutting.saved.discardHistory(cutting.doc, sizes.days[2]!.start, room.now())
    await holdsExactly(room)
  })

  it('answers a history kept before days were recorded at once, with the days not yet recorded unknown, and fills them in the room meanwhile', async () => {
    const { room } = await worked(8)
    await predateRecords(room)
    const woken = await room.wake()
    const first = await woken.saved.historySizes(woken.doc, room.now())
    expect(first.complete).toBe(false)
    expect(first.days.filter((day) => day.frees === null).length).toBeGreaterThan(0)
    await woken.saved.startFill()
    expect(await woken.saved.historySizes(woken.doc, room.now())).toEqual(await holdsExactly(room))
  })

  it('lists no day once every step is discarded', async () => {
    const { room } = await worked()
    const woken = await room.wake()
    await woken.saved.discardHistory(woken.doc, room.now() + 1, room.now())
    expect(await woken.saved.historySizes(woken.doc, room.now())).toEqual({ stored: woken.saved.bytes, contents: woken.saved.bytes, days: [], complete: true })
  })
})

/** Make storage refuse every new history step until the answer is called. */
function refuseHistory(room: ReturnType<typeof world>): () => void {
  const put = room.store.put
  room.store.put = async (entries) => {
    if (Object.keys(entries).some((key) => key.startsWith('history:entry:'))) throw new Error('storage refused')
    return put(entries)
  }
  return () => {
    room.store.put = put
  }
}

/** What the snapshot stored apart from the history takes. */
function snapshotBytes(room: ReturnType<typeof world>): number {
  const count = (room.store.data.get('snapshot:chunks') as number | undefined) ?? 0
  return Array.from({ length: count }, (_, index) => (room.store.data.get(`snapshot:${index}`) as ArrayBuffer).byteLength).reduce((sum, each) => sum + each, 0)
}

describe('the figures of a document kept with a snapshot for load speed', () => {
  it('are those of the same document kept without one: what it counts as, and what a discard before each day frees', async () => {
    const room = world()
    room.pass(9 * HOUR)
    const awake = await room.wake()
    const name = addField(awake.doc, { name: 'Name', kind: 'text' })
    const record = addRecord(awake.doc, {})
    await awake.save()
    for (let day = 0; day < 4; day++) {
      for (let count = 0; count < 60; count++) {
        room.pass(2 * SESSION_GAP_MS)
        setValue(awake.doc, record.id, name.id, `day ${day} ${count}`)
        await awake.save()
      }
      room.pass(DAY - (room.now() % DAY) + 9 * HOUR)
    }
    await awake.saved.startFill()
    const without = await awake.saved.historySizes(awake.doc, room.now())
    expect(without.complete).toBe(true)
    expect(snapshotBytes(room)).toBe(0)

    const woken = await room.wake()
    expect(room.logs.map((log) => log.rule)).toEqual(['pending rows'])
    expect(snapshotBytes(room)).toBeGreaterThan(0)
    expect(await woken.saved.historySizes(woken.doc, room.now())).toEqual(without)
    expect(await holdsExactly(room)).toEqual(without)
  })
})

describe('the figures of documents worked on over weeks, held to the byte for every day', () => {
  /** A room woken each morning for `days` days, its history thinned as a room thins it, kept for `keep` days. */
  async function weeks(days: number, keep: number, setup: (doc: Y.Doc) => void, work: (doc: Y.Doc, next: () => number, save: () => Promise<void>) => Promise<void>) {
    const room = world()
    room.pass(9 * HOUR)
    const first = await room.wake()
    setup(first.doc)
    await first.save()
    let seed = 7
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
    for (let day = 0; day < days; day++) {
      const woken = await room.wake()
      await work(woken.doc, next, async () => {
        room.pass(2000)
        await woken.save()
        if (woken.history.compactDue(room.now())) await woken.saved.thinHistory(room.now(), keep)
      })
      room.pass(DAY - (room.now() % DAY) + 9 * HOUR)
    }
    return holdsExactly(room)
  }

  it('mostly typed text, with words deleted as they are typed and passages cut', async () => {
    const ids = { field: '', record: '' }
    await weeks(
      12,
      5,
      (doc) => {
        ids.field = addField(doc, { name: 'Body', kind: 'richtext' }).id
        ids.record = addRecord(doc, {}).id
      },
      async (doc, next, save) => {
        const body = richText(doc, ids.record, ids.field)
        const paragraph = new Y.XmlElement('paragraph')
        paragraph.insert(0, [new Y.XmlText()])
        body.insert(body.length, [paragraph])
        await save()
        const text = paragraph.get(0) as Y.XmlText
        for (let typed = 0; typed < 80; typed++) {
          text.insert(text.length, 'abcde fghij'[Math.floor(next() * 11)]!)
          await save()
          if (next() < 0.15) {
            text.delete(text.length - 1, 1)
            await save()
          }
        }
        if (body.length > 2 && next() < 0.5) {
          const earlier = (body.get(0) as Y.XmlElement).get(0) as Y.XmlText
          earlier.delete(0, Math.min(20, earlier.length))
          await save()
        }
      },
    )
  })

  it('records whose values are rewritten many times', async () => {
    let fields: string[] = []
    let records: string[] = []
    await weeks(
      12,
      5,
      (doc) => {
        fields = ['A', 'B', 'C'].map((name) => addField(doc, { name, kind: 'text' }).id)
        records = Array.from({ length: 15 }, () => addRecord(doc, {}).id)
      },
      async (doc, next, save) => {
        for (let written = 0; written < 40; written++) {
          setValue(doc, records[Math.floor(next() * records.length)]!, fields[Math.floor(next() * fields.length)]!, `value ${Math.floor(next() * 1e6)}`)
          await save()
        }
      },
    )
  })

  it('records that only ever grow', async () => {
    let fields: string[] = []
    const sizes = await weeks(
      12,
      365,
      (doc) => {
        fields = ['A', 'B'].map((name) => addField(doc, { name, kind: 'text' }).id)
      },
      async (doc, next, save) => {
        for (let added = 0; added < 10; added++) {
          addRecord(doc, { values: Object.fromEntries(fields.map((field) => [field, `value ${Math.floor(next() * 1e6)}`])) })
          await save()
        }
      },
    )
    expect(sizes.days).toHaveLength(13)
  })
})

describe('the record each day that had changes leaves', () => {
  /** A room awake throughout, changed twice in each of `days` days, with a step by one person that runs across each midnight when `across` is set. */
  async function daily(days: number, across: boolean) {
    const room = world()
    room.pass(9 * HOUR)
    const awake = await room.wake()
    const name = addField(awake.doc, { name: 'Name', kind: 'text' })
    const body = addField(awake.doc, { name: 'Body', kind: 'richtext' })
    const ids = Array.from({ length: 4 }, () => addRecord(awake.doc, {}).id)
    await awake.save()
    for (let day = 0; day < days; day++) {
      for (let k = 0; k < 3; k++) {
        const record = ids[(day + k) % ids.length]!
        if (k === 1) {
          const paragraph = new Y.XmlElement('paragraph')
          paragraph.insert(0, [new Y.XmlText(`day ${day} `.repeat(10))])
          richText(awake.doc, record, body.id).insert(0, [paragraph])
        } else setValue(awake.doc, record, name.id, `day ${day} ${k}`)
        await awake.save()
        await awake.saved.whenFilled()
        room.pass(2 * SESSION_GAP_MS)
      }
      room.pass(DAY - (room.now() % DAY) - (across ? SESSION_GAP_MS / 3 : 0))
      if (across) {
        setValue(awake.doc, ids[0]!, name.id, `late ${day}`)
        await awake.save()
        room.pass(SESSION_GAP_MS / 2)
        setValue(awake.doc, ids[0]!, name.id, `after midnight ${day}`)
        await awake.save()
      }
      room.pass(9 * HOUR)
    }
    return { room, awake }
  }

  /** What a discard before each midnight leaves, built afresh from the history as it is now: every step that began before it folded. */
  async function built(history: History, befores: number[]) {
    const { steps } = await history.whole()
    const answers = []
    for (const before of befores) {
      const end = steps.findIndex((step) => step.from >= before)
      const folded = end === -1 ? steps : steps.slice(0, end)
      if (folded.length === 0) {
        answers.push({ reach: history.oldest, bytes: history.sizes.bytes, base: history.sizes.base })
        continue
      }
      const reach = folded.at(-1)!.version
      const base = encodedLength(await history.at(reach))
      answers.push({ reach, bytes: history.sizes.bytes - history.sizes.base - folded.reduce((sum, step) => sum + step.update.byteLength, 0) + base, base })
    }
    return answers
  }

  for (const across of [false, true]) {
    it(`keeps each surviving day's figure to the byte through thinning and an earlier discard, unbuilt${across ? ', with steps that run across midnight' : ''}`, async () => {
      const { room, awake } = await daily(45, across)
      const midnights = Array.from({ length: 45 }, (_, index) => room.start + (index + 1) * DAY)
      await awake.saved.startFill()
      const before = (await awake.history.cutsBefore(midnights, room.now(), encodedLength(awake.doc))).answers
      expect(before).toEqual(await built(awake.history, midnights))

      // Kept 40 days: the oldest ten merged into a step a day, and older ones folded.
      await awake.saved.thinHistory(room.now(), 40)
      await awake.saved.discardHistory(awake.doc, midnights[8]!, room.now())
      const reads = writes(room)
      await awake.saved.startFill()
      const after = (await awake.history.cutsBefore(midnights, room.now(), encodedLength(awake.doc))).answers
      expect(reads.filter((key) => key.startsWith('history:day:'))).toEqual([])
      expect(after).toEqual(await built(awake.history, midnights))
      const surviving = midnights.map((_, index) => index).filter((index) => after[index]!.reach > awake.history.oldest)
      // Among them the days thinning merged into one step each.
      expect(surviving.length).toBeGreaterThan(30)
      for (const index of surviving) expect(after[index]!.base).toBe(before[index]!.base)
      await holdsExactly(room)
    })
  }

  it('is written once for a day, when a later day brings the next change, however many quiet days lie between', async () => {
    const { room, awake } = await daily(3, false)
    await awake.saved.whenFilled()
    // The last day's record waits for a fill to start, which a change or a request for the figures does.
    const kept = records(room)
    room.pass(5 * DAY)
    setValue(awake.doc, addRecord(awake.doc, {}).id, addField(awake.doc, { name: 'Late', kind: 'text' }).id, 'after a quiet week')
    await awake.save()
    await awake.saved.startFill()
    expect(records(room).filter((day) => !kept.includes(day))).toHaveLength(1)
    const sizes = await holdsExactly(room)
    // A cut on a quiet day frees what a cut at the midnight after the last change does.
    const quiet = sizes.days.slice(-5, -1)
    expect(new Set(quiet.map((day) => day.frees)).size).toBe(1)
  })

  it('divides neither run when a second writer begins a step after midnight while the first is mid-run: both belong to the earlier day, which closes at the next step begun once both have ended', async () => {
    const room = world()
    room.pass(DAY - SESSION_GAP_MS / 3)
    let who = 'ana'
    const doc = new Y.Doc()
    const history = new History(room.store)
    const saved = new SavedDocument(room.store, history, () => 'doc_a', () => {})
    await saved.load(doc, () => room.now())
    history.watch(doc, () => who, () => room.now())
    const name = addField(doc, { name: 'Name', kind: 'text' })
    const other = addField(doc, { name: 'Other', kind: 'text' })
    const later = addField(doc, { name: 'Later', kind: 'text' })
    const record = addRecord(doc, {})
    await saved.save(doc)
    const write = async (writer: string, field: string, value: string, after: number) => {
      room.pass(after)
      who = writer
      setValue(doc, record.id, field, value)
      await saved.save(doc)
      return (await stepsOf(history)).length
    }
    const steps = await write('ana', name.id, 'ana at 23:40', 0)
    // Ben begins after midnight while Ana's run goes on; Ana carries on after midnight too.
    expect(await write('ben', other.id, 'ben at 00:10', SESSION_GAP_MS / 2)).toBe(steps + 1)
    expect(await write('ana', name.id, 'ana at 00:15', SESSION_GAP_MS / 12)).toBe(steps + 1)
    expect(await write('ben', other.id, 'ben at 00:20', SESSION_GAP_MS / 12)).toBe(steps + 1)
    const [ana, ben] = (await stepsOf(history)).slice(-2)
    expect(ana!.from).toBeLessThan(room.start + DAY)
    expect(ana!.to).toBeGreaterThan(room.start + DAY)
    expect(ben!.from).toBeGreaterThan(room.start + DAY)
    expect(records(room)).toEqual([])
    // Within the hour of Ben's last change his step is still in progress, so the day stays open.
    await write('cal', later.id, 'cal at 01:05', (3 * SESSION_GAP_MS) / 4)
    expect(records(room)).toEqual([])
    // Nor at Cal's next change while his own step is: only once nothing is in progress.
    await write('cal', name.id, 'cal at 01:30', SESSION_GAP_MS / 2.4)
    expect(records(room)).toEqual([])
    const closing = await write('dan', other.id, 'dan at 02:35', SESSION_GAP_MS + SESSION_GAP_MS / 12)
    expect(records(room)).toEqual(['2026-11-02'])
    const reach = (await stepsOf(history))[closing - 2]!.version
    expect(room.store.data.get(`history:day:${String(room.start).padStart(12, '0')}`)).toEqual({ reach, base: encodedLength(await history.at(reach)) })
    room.pass(DAY)
    const sizes = await holdsExactly(room)
    const cutting = await room.wake()
    await cutting.saved.discardHistory(cutting.doc, sizes.days[1]!.start, room.now())
    // Both runs went whole with the earlier day, and so did Cal's steps, made while a step was in progress.
    expect(cutting.history.oldest).toBe(reach)
    expect((await stepsOf(cutting.history)).map((step) => step.by)).toEqual([['dan']])
  })

  it('fills every day that ended without one, oldest first, from one change', async () => {
    const { room, awake } = await daily(6, false)
    await awake.saved.startFill()
    // The last day has not closed: no step has begun after it.
    expect(records(room)).toHaveLength(5)
    await predateRecords(room)
    const woken = await room.wake()
    setValue(woken.doc, addRecord(woken.doc, {}).id, addField(woken.doc, { name: 'New', kind: 'text' }).id, 'one change')
    await woken.save()
    await woken.saved.startFill()
    expect(records(room)).toHaveLength(6)
  })

  it('runs one fill at a time, however many changes come while it runs, and measures each day once', async () => {
    const { room } = await daily(6, false)
    await predateRecords(room)
    const keys = writes(room)
    const woken = await room.wake()
    const field = addField(woken.doc, { name: 'New', kind: 'text' }).id
    const record = addRecord(woken.doc, {}).id
    await woken.save()
    const running = woken.saved.startFill()
    for (let change = 0; change < 5; change++) {
      setValue(woken.doc, record, field, `change ${change}`)
      await woken.save()
      expect(woken.saved.startFill()).toBe(running)
    }
    await running
    const written = keys.filter((key) => key.startsWith('history:day:'))
    expect(written).toHaveLength(6)
    expect(new Set(written).size).toBe(6)
  })

  it('takes a change sent while it runs before it ends', async () => {
    const { room } = await daily(12, false)
    await predateRecords(room)
    const woken = await room.wake()
    const field = addField(woken.doc, { name: 'New', kind: 'text' }).id
    const record = addRecord(woken.doc, {}).id
    const order: string[] = []
    const running = woken.saved.startFill().then(() => order.push('fill ended'))
    setTimeout(() => {
      setValue(woken.doc, record, field, 'sent mid-fill')
      void woken.save().then(() => order.push('change saved'))
    }, 0)
    await running
    expect(order).toEqual(['change saved', 'fill ended'])
    expect(values((await room.wake()).doc).some((each) => each[field] === 'sent mid-fill')).toBe(true)
  })

  it('leaves nothing pending once it ends, so it keeps no room awake that nobody changes', async () => {
    const { room } = await daily(6, false)
    await predateRecords(room)
    const woken = await room.wake()
    const real = globalThis.setTimeout
    let pending = 0
    let set = 0
    globalThis.setTimeout = ((run: () => void, ms?: number) => {
      pending++
      set++
      return real(() => {
        pending--
        run()
      }, ms)
    }) as typeof setTimeout
    try {
      await woken.saved.startFill()
      expect(records(room)).toHaveLength(6)
      // It paused between days, and nothing it set is left to fire.
      expect(set).toBeGreaterThan(0)
      expect(pending).toBe(0)
    } finally {
      globalThis.setTimeout = real
    }
  })

  // A document of many small records takes more memory per encoded byte than plain text, and a discard's
  // fold sits beside the room's own copy; near 10 MB the two may pass the 128 MB an isolate may hold.
  it.todo('discards the history of a record-heavy document near 10 MB within the 128 MB an isolate may hold')

  it('is completed after a room stopped part-way, with no day skipped or measured twice', async () => {
    const { room } = await daily(6, false)
    const woken0 = await room.wake()
    await woken0.saved.startFill()
    const all = records(room)
    await predateRecords(room)
    const keys = writes(room)
    // A room that stops for good after its second day's record.
    let days = 0
    const stopping = await room.wake(() => (++days >= 2 ? new Promise<void>(() => {}) : Promise.resolve()))
    void stopping.saved.startFill()
    await new Promise((resolve) => setTimeout(resolve, 20))
    // The newest step's day closed as the room woke, on its own document.
    expect(records(room)).toEqual([...all.slice(0, 2), all.at(-1)])

    const next = await room.wake()
    setValue(next.doc, addRecord(next.doc, {}).id, addField(next.doc, { name: 'New', kind: 'text' }).id, 'next change')
    await next.save()
    await next.saved.startFill()
    expect(records(room)).toEqual(all)
    const written = keys.filter((key) => key.startsWith('history:day:'))
    expect(new Set(written).size).toBe(written.length)
    expect(written).toHaveLength(all.length)
  })
})

describe('a snapshot holding a change its history never stored', () => {
  /**
   * A document worked on over six days, `busy` with more changes than a load
   * replays, then a change the history failed to store, and the room stopped
   * there. `marked` leaves the mark a room sets on such a snapshot; without
   * it, the snapshot is as one saved before snapshots were marked.
   */
  async function lostChange({ busy = false, marked = true } = {}) {
    const room = world()
    room.pass(9 * HOUR)
    const first = await room.wake()
    const name = addField(first.doc, { name: 'Name', kind: 'text' })
    const lost = addField(first.doc, { name: 'Lost', kind: 'text' })
    const record = addRecord(first.doc, {})
    await first.save()
    for (let day = 1; day <= 6; day++) {
      room.pass(DAY)
      setValue(first.doc, record.id, name.id, `day ${day}`)
      await first.save()
    }
    for (let count = 0; busy && count <= PENDING_ROWS; count++) {
      room.pass(2 * SESSION_GAP_MS)
      setValue(first.doc, record.id, name.id, `v${count}`)
      await first.save()
    }
    await first.saved.whenFilled()
    const restore = refuseHistory(room)
    setValue(first.doc, record.id, lost.id, 'only in the snapshot')
    await first.save()
    restore()
    if (!marked) room.store.data.delete('snapshot:needed')
    const holds = async () => values((await room.wake()).doc)[0]![lost.id]
    return { room, holds }
  }

  it('is repaired as a room loads, marked or not: the history then makes the document, and the snapshot is let go', async () => {
    for (const marked of [true, false]) {
      const { room, holds } = await lostChange({ marked })
      expect(await holds()).toBe('only in the snapshot')
      expect(room.store.data.get('snapshot:chunks')).toBe(0)
      expect(room.store.data.has('snapshot:needed')).toBe(false)
      const woken = await room.wake()
      const built = await woken.history.at(woken.history.head)
      expect(Y.equalSnapshots(Y.snapshot(built), Y.snapshot(woken.doc))).toBe(true)
    }
  })

  it('keeps it through a discard of part of the history, and of all of it, and through thinning', async () => {
    for (const cut of ['part', 'all', 'thin'] as const) {
      const { room, holds } = await lostChange()
      const woken = await room.wake()
      if (cut === 'part') await woken.saved.discardHistory(woken.doc, room.start + 3 * DAY, room.now())
      if (cut === 'all') await woken.saved.discardHistory(woken.doc, room.now(), room.now())
      if (cut === 'thin') await woken.saved.thinHistory(room.now() + 10 * DAY, 5)
      expect(await holds()).toBe('only in the snapshot')
    }
  })

  it('counts, once repaired, as its history alone, and answers exact figures, also where replaying the history is slow and the snapshot is kept for it', async () => {
    for (const busy of [false, true]) {
      const { room } = await lostChange({ busy })
      const woken = await room.wake()
      expect(snapshotBytes(room) > 0).toBe(busy)
      expect(woken.saved.bytes).toBe(woken.history.bytes)
      await holdsExactly(room)
    }
  })

  it('counts the snapshot in full beside the history while the repair cannot be stored, and answers exact figures, also where replaying the history is slow', async () => {
    for (const busy of [false, true]) {
      const { room } = await lostChange({ busy })
      const restore = refuseHistory(room)
      const woken = await room.wake()
      expect(room.store.data.get('snapshot:needed')).toBe(true)
      expect(woken.saved.bytes).toBe(woken.history.bytes + snapshotBytes(room))
      await holdsExactly(room)
      restore()
    }
  })

  it('is let go by a discard where the history is shown to make the whole document', async () => {
    const { room } = await worked(4)
    const woken = await room.wake()
    const name = addField(woken.doc, { name: 'More', kind: 'text' })
    const record = addRecord(woken.doc, {})
    for (let count = 0; count <= PENDING_ROWS; count++) {
      room.pass(2 * SESSION_GAP_MS)
      setValue(woken.doc, record.id, name.id, `v${count}`)
      await woken.save()
    }
    const snapshotted = await room.wake()
    expect(room.store.data.get('snapshot:chunks')).toBeGreaterThan(0)
    await snapshotted.saved.discardHistory(snapshotted.doc, room.now(), room.now())
    expect(room.store.data.get('snapshot:chunks')).toBe(0)
    expect(room.store.data.has('snapshot:needed')).toBe(false)
  })
})

