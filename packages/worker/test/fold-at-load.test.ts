import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { PENDING_ROWS } from '../src/compaction'
import { FOLD_LIMITS, History, SESSION_GAP_MS, type FoldLimits } from '../src/history'
import { FOLD_WAIT_MS, SavedDocument } from '../src/saved-document'
import { memoryStorage } from './history-storage'

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
const META = 'history:meta'

const values = (doc: Y.Doc) => listRecords(doc).map((record) => record.values)
const stepsOf = async (history: History) => (await history.versions({ limit: 200 })).sessions.flatMap((session) => session.steps).reverse()

afterEach(() => {
  vi.restoreAllMocks()
})

/** One room's storage, and the room waking over it, with a clock that starts at midnight UTC. */
function world(limits: FoldLimits = FOLD_LIMITS) {
  const store = memoryStorage()
  const start = Date.UTC(2026, 10, 2)
  let now = start
  const wake = async () => {
    const doc = new Y.Doc()
    const history = new History(store, limits)
    const saved = new SavedDocument(store, history, () => 'document_a', () => {})
    await saved.load(doc, () => now)
    history.watch(doc, () => 'ana', () => now)
    return { doc, history, saved, save: () => saved.save(doc) }
  }
  const copy = () => new Map([...store.data].map(([key, value]) => [key, structuredClone(value)]))
  const restore = (kept: Map<string, unknown>) => {
    store.data.clear()
    for (const [key, value] of kept) store.data.set(key, structuredClone(value))
  }
  return { store, limits, start, wake, copy, restore, now: () => now, pass: (ms: number) => (now += ms) }
}

/**
 * A document worked on at 9 each morning for six days, a value rewritten each
 * day, with the room sleeping overnight; `busy` adds, on the last day, more
 * changes than a load replays, so a snapshot is kept for load speed.
 */
async function worked({ busy = false } = {}) {
  const room = world()
  room.pass(9 * HOUR)
  const first = await room.wake()
  const name = addField(first.doc, { name: 'Name', kind: 'text' })
  const record = addRecord(first.doc, { values: { [name.id]: 'day 0' } })
  await first.save()
  let last = first
  for (let day = 1; day < 6; day++) {
    room.pass(DAY)
    last = await room.wake()
    setValue(last.doc, record.id, name.id, `day ${day}`)
    await last.save()
  }
  for (let count = 0; busy && count <= PENDING_ROWS; count++) {
    room.pass(2 * SESSION_GAP_MS)
    setValue(last.doc, record.id, name.id, `busy ${count}`)
    await last.save()
  }
  if (busy) {
    await room.wake()
    expect(room.store.data.get('snapshot:chunks')).toBeGreaterThan(0)
  }
  return { room, name, record }
}

/** Every second document the history builds beside the one a room holds or loads, by replaying itself into it. */
function builds() {
  const spied = History.prototype as unknown as Record<'build' | 'replay' | 'apply', (...args: unknown[]) => unknown>
  const spies = [vi.spyOn(spied, 'build'), vi.spyOn(spied, 'replay'), vi.spyOn(spied, 'apply')]
  return () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0)
}

/** What a discard before each day frees, by the figures a room answers. */
async function figures(room: ReturnType<typeof world>) {
  const woken = await room.wake()
  await woken.saved.startFill()
  return woken.saved.historySizes(woken.doc, room.now())
}

describe('a discard of every change', () => {
  for (const busy of [false, true]) {
    it(`takes the oldest state from the room's own document as it stands, building nothing and leaving nothing to a load${busy ? ', with a snapshot kept for load speed' : ''}`, async () => {
      const { room, name } = await worked({ busy })
      const sizes = await figures(room)
      const woken = await room.wake()
      const head = woken.history.head
      const was = woken.saved.bytes
      const built = builds()
      expect(await woken.saved.discardHistory(woken.doc, room.now(), room.now())).toBe(false)
      expect(woken.history.oldest).toBe(head)
      expect(was - woken.saved.bytes).toBe(sizes.stored - sizes.contents)
      expect(room.store.data.get('snapshot:chunks') ?? 0).toBe(0)
      const cold = await room.wake()
      expect(built()).toBe(0)
      expect(cold.saved.bytes).toBe(woken.saved.bytes)
      expect(values(cold.doc)).toEqual(values(woken.doc))
      expect(values(cold.doc)[0]![name.id]).toMatch(busy ? /^busy / : /^day 5$/)
    })
  }
})

describe('a discard before a past day', () => {
  for (const busy of [false, true]) {
    it(`is left to the next load, which takes the oldest state on its way through the history into the one document it loads, building nothing, and frees what the figures said${busy ? ', with a snapshot kept for load speed' : ''}`, async () => {
      const { room, name } = await worked({ busy })
      const sizes = await figures(room)
      const woken = await room.wake()
      const was = woken.saved.bytes
      const kept = room.copy()
      const built = builds()
      expect(await woken.saved.discardHistory(woken.doc, sizes.days[3]!.start, room.now())).toBe(true)
      // Nothing but the ask is written until the load.
      const asked = room.copy()
      expect(asked.get(META)).toEqual({ ...(kept.get(META) as object), folding: expect.any(Number), foldAsked: room.now(), foldRoom: 0 })
      asked.set(META, kept.get(META))
      expect(asked).toEqual(kept)

      const loaded = await room.wake()
      expect(built()).toBe(0)
      expect(loaded.saved.foldPending).toBe(false)
      expect(was - loaded.saved.bytes).toBe(sizes.days[3]!.frees)
      expect(values(await loaded.history.at(loaded.history.oldest))).toEqual([{ [name.id]: 'day 2' }])
      expect(values(loaded.doc)).toEqual(values(woken.doc))
      expect([...room.store.data.keys()].filter((key) => key.startsWith('history:base:') && !key.startsWith(`history:base:${String(1).padStart(12, '0')}`))).toEqual([])
    })
  }

  it('keeps a change made and not yet saved as it is asked for', async () => {
    const { room, name, record } = await worked()
    const woken = await room.wake()
    setValue(woken.doc, record.id, name.id, 'unsaved')
    expect(await woken.saved.discardHistory(woken.doc, room.start + 3 * DAY, room.now())).toBe(true)
    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'unsaved' }])
  })

  it('keeps a change that only a snapshot holds, saved so as the history refused it', async () => {
    const { room, name, record } = await worked()
    const woken = await room.wake()
    const put = room.store.put
    room.store.put = async (entries) => {
      if (Object.keys(entries).some((key) => key.startsWith('history:entry:'))) throw new Error('storage refused')
      return put(entries)
    }
    setValue(woken.doc, record.id, name.id, 'only in the snapshot')
    expect(await woken.saved.discardHistory(woken.doc, room.start + 3 * DAY, room.now())).toBe(true)
    expect(room.store.data.get('snapshot:needed')).toBe(true)
    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'only in the snapshot' }])
    room.store.put = put
    const repaired = await room.wake()
    expect(values(repaired.doc)).toEqual([{ [name.id]: 'only in the snapshot' }])
    expect(repaired.history.oldest).toBeGreaterThan(0)
  })
})

describe('a thinning that folds part of the history', () => {
  it('is left to the next load, merging none of the steps it will fold, and is overdue once it has waited a day', async () => {
    const { room, name } = await worked()
    const woken = await room.wake()
    const oldest = woken.history.oldest
    const steps = (await woken.history.versions()).sessions.flatMap((session) => session.steps).length
    room.pass(HOUR)
    // Kept two days: the four days before them fold.
    const built = builds()
    await woken.saved.thinHistory(room.now(), 2, woken.doc)
    expect(woken.history.oldest).toBe(oldest)
    expect((await woken.history.versions()).sessions.flatMap((session) => session.steps)).toHaveLength(steps)
    expect(woken.saved.foldPending).toBe(true)
    expect(woken.saved.foldOverdue(room.now() + FOLD_WAIT_MS - 1)).toBe(false)
    expect(woken.saved.foldOverdue(room.now() + FOLD_WAIT_MS)).toBe(true)

    const loaded = await room.wake()
    expect(built()).toBe(0)
    expect(loaded.saved.foldPending).toBe(false)
    expect(values(await loaded.history.at(loaded.history.oldest))).toEqual([{ [name.id]: 'day 3' }])
    expect(values(loaded.doc)).toEqual([{ [name.id]: 'day 5' }])
  })
})

/** Stop the `at`-th storage call from here on, as a room stopped there would, and let every other through. Answers a function that puts storage back and says whether a call was stopped. */
function stopAt(room: ReturnType<typeof world>, at: number): () => boolean {
  const store = room.store
  const real = { get: store.get, put: store.put, delete: store.delete, list: store.list }
  let calls = 0
  let stopped = false
  for (const name of ['get', 'put', 'delete', 'list'] as const) {
    store[name] = (async (...args: unknown[]) => {
      if (calls++ === at) {
        stopped = true
        throw new Error('room stopped')
      }
      return (real[name] as (...args: unknown[]) => unknown)(...args)
    }) as never
  }
  return () => {
    Object.assign(store, real)
    return stopped
  }
}

describe('a fold stopped part-way', () => {
  it('is carried out whole by the next load, from wherever the load that carried it out stopped', async () => {
    const { room } = await worked({ busy: true })
    const asking = await room.wake()
    expect(await asking.saved.discardHistory(asking.doc, room.start + 3 * DAY, room.now())).toBe(true)
    const asked = room.copy()
    const whole = await room.wake()
    const done = room.copy()
    let at = 0
    for (; ; at++) {
      room.restore(asked)
      const restore = stopAt(room, at)
      await room.wake().catch(() => {})
      if (!restore()) break
      const resumed = await room.wake()
      expect(values(resumed.doc)).toEqual(values(whole.doc))
      expect(room.store.data).toEqual(done)
    }
    // Every call of the load was stopped once: reading the history, writing the new base and the totals, and deleting what it replaced.
    expect(at).toBeGreaterThan(10)
  })

  it('of every change, taken from the room’s document, ends carried out whole or as if never asked', async () => {
    const { room } = await worked({ busy: true })
    const kept = room.copy()
    await room.wake()
    const untouched = room.copy()
    const cutting = await room.wake()
    await cutting.saved.discardHistory(cutting.doc, room.now(), room.now())
    const whole = await room.wake()
    const done = room.copy()
    const ends = new Set<string>()
    let at = 0
    for (; ; at++) {
      room.restore(kept)
      const awake = await room.wake()
      const restore = stopAt(room, at)
      await awake.saved.discardHistory(awake.doc, room.now(), room.now()).catch(() => {})
      if (!restore()) break
      const resumed = await room.wake()
      expect(values(resumed.doc)).toEqual(values(whole.doc))
      // A snapshot stopped as it is let go can leave a chunk that nothing reads or counts; the history is held whole.
      const data = historyOf(room.store.data)
      const end = isEqual(data, historyOf(done)) ? 'carried out' : isEqual(data, historyOf(untouched)) ? 'never asked' : 'neither'
      ends.add(end)
      expect(end).not.toBe('neither')
    }
    expect([...ends].sort()).toEqual(['carried out', 'never asked'])
    expect(at).toBeGreaterThan(5)
  })
})

const historyOf = (data: Map<string, unknown>) => new Map([...data].filter(([key]) => key.startsWith('history:')))

function isEqual(a: Map<string, unknown>, b: Map<string, unknown>): boolean {
  try {
    expect(a).toEqual(b)
    return true
  } catch {
    return false
  }
}

describe('a load with no fold left', () => {
  it('reads no more of the history than the changes after its snapshot', async () => {
    const { room } = await worked({ busy: true })
    const through = room.store.data.get('snapshot:through') as number
    const read: string[] = []
    const { get, list } = room.store
    room.store.get = (async (keys: string | string[]) => {
      read.push(...(Array.isArray(keys) ? keys : [keys]))
      return get(keys as never)
    }) as typeof get
    room.store.list = (async (options: { prefix: string; start?: string }) => {
      read.push(`${options.prefix}…${options.start ?? ''}`)
      return list(options as never)
    }) as typeof list
    await room.wake()
    expect(read.filter((key) => key.startsWith('history:base:'))).toEqual([])
    const listed = read.filter((key) => key.startsWith('history:entry:…'))
    expect(listed.every((key) => key >= `history:entry:…history:entry:${String(through + 1).padStart(12, '0')}`)).toBe(true)
  })
})

describe('a fold that would store more than it frees', () => {
  it('is not made from the room’s document, and leaves a fold asked before it as it was', async () => {
    const store = memoryStorage()
    let now = Date.UTC(2026, 10, 2, 9)
    const history = new History(store)
    await history.open(null, now)
    const server = new Y.Doc()
    history.watch(server, (origin) => String(origin), () => now)
    // One person's text, which another's insertions, each a day apart, split: written whole, it takes more than the changes did.
    // Fixed numbers: how long a number is when written decides by a byte or two whether the whole takes more.
    const ana = new Y.Doc()
    ana.clientID = 3_000_000_000
    ana.getText('t').insert(0, 'abcdefghijklmnopqrstuvwxyz')
    Y.applyUpdate(server, Y.encodeStateAsUpdate(ana), 'ana')
    await history.flush()
    const ben = new Y.Doc()
    ben.clientID = 4_000_000_000
    Y.applyUpdate(ben, Y.encodeStateAsUpdate(server))
    for (const at of [24, 20, 16, 12, 8, 4]) {
      now += DAY
      const known = Y.encodeStateVector(ben)
      ben.getText('t').insert(at, '1')
      Y.applyUpdate(server, Y.encodeStateAsUpdate(ben, known), 'ben')
      await history.flush()
    }
    expect(await history.discard(Date.UTC(2026, 10, 4), history.head, now)).toBe('at load')
    const asked = new Map([...store.data].map(([key, value]) => [key, structuredClone(value)]))
    const built = builds()
    expect(await history.discard(Number.POSITIVE_INFINITY, history.head, now, server)).toBe('none')
    expect(built()).toBe(0)
    expect(store.data).toEqual(asked)
    expect(history.foldPending).toBe(true)
  })
})

/**
 * A document worked on at 9, 12 and 15 each day for `days` days, each change
 * a step of its own, its room's folds carried out a few steps a stage.
 */
async function daily(days: number, limits: Partial<FoldLimits> = {}) {
  const room = world({ ...FOLD_LIMITS, stageRows: 4, tidyRows: 3, ...limits })
  room.pass(9 * HOUR)
  const awake = await room.wake()
  const name = addField(awake.doc, { name: 'Name', kind: 'text' })
  const records = [0, 1, 2].map(() => addRecord(awake.doc, {}).id)
  await awake.save()
  for (let day = 0; day < days; day++) {
    for (let k = 0; k < 3; k++) {
      setValue(awake.doc, records[k]!, name.id, `day ${day} at ${9 + 3 * k}`)
      await awake.save()
      room.pass(3 * HOUR)
    }
    room.pass(DAY - 9 * HOUR)
  }
  return { room, name, records }
}

/**
 * What a cut before `before` frees from `was`, what the document stored as
 * it stands, carried out on a copy of the storage, which is then put back:
 * asked for again while part is left, as the storage screen does. The wake
 * that asks carries out a stage of any fold left already.
 */
async function freedBy(room: ReturnType<typeof world>, before: number, was: number): Promise<number> {
  const kept = room.copy()
  let woken = await room.wake()
  for (let round = 0; ; round++) {
    if (await woken.saved.discardHistory(woken.doc, before, room.now())) woken = await room.wake()
    if (!woken.saved.underway) break
    await woken.saved.tidyStep()
    woken = await room.wake()
    if (round > 100) throw new Error('the cut never ended')
  }
  const freed = was - woken.saved.bytes
  room.restore(kept)
  return freed
}

describe('a fold longer than a stage', () => {
  it('is carried out a stage at each load, the document, its days and every cut offered exact at each, and a cut short of the fold not offered until it is done', async () => {
    const { room, name } = await daily(8)
    const steps = await stepsOf((await room.wake()).history)
    const sizes = await (await room.wake()).saved.historySizes((await room.wake()).doc, room.now())
    const asking = await room.wake()
    const expected = values(asking.doc)
    expect(await asking.saved.discardHistory(asking.doc, sizes.days[6]!.start, room.now())).toBe(true)
    const oldests: number[] = []
    for (let load = 0; ; load++) {
      const woken = await room.wake()
      expect(values(woken.doc)).toEqual(expected)
      oldests.push(woken.history.oldest)
      // Every step after the oldest state is as it was made, with the day it belongs to.
      expect(await stepsOf(woken.history)).toEqual(steps.filter((step) => step.version > woken.history.oldest))
      if (!woken.saved.foldPending) break
      const now = await woken.saved.historySizes(woken.doc, room.now())
      expect(now.complete).toBe(false)
      for (const day of now.days) {
        if (day.start <= sizes.days[6]!.start - DAY) expect(day.frees).toBeNull()
        else if (day.frees !== null) expect({ day: day.day, freed: await freedBy(room, day.start, now.stored) }).toEqual({ day: day.day, freed: day.frees })
      }
      expect(await freedBy(room, room.now(), now.stored)).toBe(now.stored - now.contents)
      expect(load).toBeLessThan(20)
    }
    expect(oldests.length).toBeGreaterThan(3)
    expect([...oldests].sort((a, b) => a - b)).toEqual(oldests)
    const done = await room.wake()
    expect(done.history.oldest).toBe(steps.filter((step) => step.from < sizes.days[6]!.start).at(-1)!.version)
    expect(values(await done.history.at(done.history.oldest))).toEqual([9, 12, 15].map((hour) => ({ [name.id]: `day 5 at ${hour}` })))
  })

  it('stopped at any storage call of any stage, ends as it does unstopped once loads carry it on', async () => {
    const { room } = await daily(6)
    const asking = await room.wake()
    expect(await asking.saved.discardHistory(asking.doc, room.start + 5 * DAY, room.now())).toBe(true)
    const asked = room.copy()
    const untilDone = async () => {
      for (let load = 0; load < 50; load++) if (!(await room.wake()).saved.underway) return
      throw new Error('the fold never ended')
    }
    await untilDone()
    const done = room.copy()
    let at = 0
    for (; ; at++) {
      room.restore(asked)
      const restore = stopAt(room, at)
      let stopped = false
      for (let load = 0; load < 50 && !stopped; load++) {
        const woken = await room.wake().catch(() => null)
        if (woken === null) stopped = true
        else if (!woken.saved.underway) break
      }
      if (!restore()) break
      await untilDone()
      expect(historyOf(room.store.data)).toEqual(historyOf(done))
    }
    expect(at).toBeGreaterThan(40)
  })

  it('folds at most a stage at a wake', async () => {
    const { room } = await daily(8)
    const asking = await room.wake()
    expect(await asking.saved.discardHistory(asking.doc, room.start + 7 * DAY, room.now())).toBe(true)
    let oldest = asking.history.oldest
    for (let load = 0; load < 30; load++) {
      const woken = await room.wake()
      expect(woken.history.oldest - oldest).toBeLessThanOrEqual(room.limits.stageRows)
      oldest = woken.history.oldest
      if (!woken.saved.foldPending) return
    }
    throw new Error('the fold never ended')
  })
})

describe('what a fold replaced', () => {
  it('is deleted a bounded part at a time, counted as stored until it is, and a discard says so until it is all gone', async () => {
    const { room } = await daily(4, { tidyRows: 2 })
    const sizes = await figures(room)
    const woken = await room.wake()
    const was = woken.saved.bytes
    expect(await woken.saved.discardHistory(woken.doc, room.now(), room.now())).toBe(false)
    expect(woken.saved.underway).toBe(true)
    expect(woken.history.strayBytes).toBeGreaterThan(0)
    expect(woken.saved.bytes).toBe(woken.history.bytes + woken.history.strayBytes)
    let steps = 0
    while (woken.saved.underway) {
      const left = woken.history.strayBytes
      await woken.saved.tidyStep()
      expect(woken.history.strayBytes).toBeLessThanOrEqual(left)
      expect(++steps).toBeLessThan(40)
    }
    expect(steps).toBeGreaterThan(3)
    expect(was - woken.saved.bytes).toBe(sizes.stored - sizes.contents)
    expect([...room.store.data.keys()].filter((key) => /^history:(entry|update|lost):/.test(key))).toEqual([])
  })
})
