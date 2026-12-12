import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { richText, setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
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
  const wake = async () => {
    const doc = new Y.Doc()
    const history = new History(store)
    const saved = new SavedDocument(store, history, () => 'doc_a', (line) => logs.push(JSON.parse(line)))
    await saved.load(doc, () => now)
    history.watch(doc, () => 'ana', () => now)
    return { doc, history, saved, save: () => saved.save(doc) }
  }
  return { store, logs, start, wake, now: () => now, pass: (ms: number) => (now += ms) }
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

    expect(room.logs.map((log) => log.rule)).toContain('history discarded')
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
    expect(woken.saved.storedBytes).toBe(woken.history.oldestBytes)
    const cold = await room.wake()
    expect(cold.saved.storedBytes).toBe(woken.saved.storedBytes)
    expect(values(cold.doc)).toEqual([{ [name.id]: 'day 3' }])

    setValue(cold.doc, record.id, name.id, 'later')
    await cold.save()
    room.pass(2 * HOUR)
    const snapshotted = await room.wake()
    expect(room.logs.map((log) => log.rule)).toContain('quiet hour')
    expect(values(snapshotted.doc)).toEqual([{ [name.id]: 'later' }])
    expect(values((await room.wake()).doc)).toEqual([{ [name.id]: 'later' }])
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
  const sizes = await woken.saved.historySizes(woken.doc, room.now())
  expect(sizes.stored).toBe(woken.saved.storedBytes)
  const kept = new Map([...room.store.data].map(([key, value]) => [key, structuredClone(value)]))
  const restore = () => {
    room.store.data.clear()
    for (const [key, value] of kept) room.store.data.set(key, structuredClone(value))
  }
  expect(sizes.complete).toBe(true)
  let added = 0
  for (const day of sizes.days) {
    expect(day.frees).toBe(added)
    added += day.bytes!
    const copy = await room.wake()
    await copy.saved.discardHistory(copy.doc, day.start, room.now())
    expect(sizes.stored - (await room.wake()).saved.storedBytes).toBe(day.frees)
    restore()
  }
  const copy = await room.wake()
  await copy.saved.discardHistory(copy.doc, room.now(), room.now())
  expect((await room.wake()).saved.storedBytes).toBe(sizes.contents)
  expect(sizes.contents + added).toBe(sizes.stored)
  restore()
  return sizes
}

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
    const woken = await room.wake()
    setValue(woken.doc, record.id, name.id, 'a new day')
    await woken.save()
    const keys = writes(room)
    await woken.saved.historySizes(woken.doc, room.now())
    // Only the discards that fold the new change, before tomorrow, are built.
    expect(keys.filter((key) => key.startsWith('history:folding:'))).toHaveLength(1)
    const after = await holdsExactly(room)
    // The last day's discard reached exactly what the snapshot held, which it
    // then frees too; the room has since saved a newer snapshot, so it no longer does.
    const settled = before.days.length - 1
    expect(after.days.slice(0, settled).map((day) => day.frees)).toEqual(before.days.slice(0, settled).map((day) => day.frees))
    expect(after.days[settled]!.frees).toBeLessThan(before.days[settled]!.frees!)
  })

  it('follows a step that grows past midnight, which changes what a discard before that midnight folds', async () => {
    const room = world()
    room.pass(DAY - SESSION_GAP_MS / 2)
    const woken = await room.wake()
    const name = addField(woken.doc, { name: 'Name', kind: 'text' })
    const record = addRecord(woken.doc, {})
    await woken.save()
    setValue(woken.doc, record.id, name.id, 'before midnight')
    await woken.save()
    room.pass(SESSION_GAP_MS)
    const earlier = await holdsExactly(room)
    const evening = await room.wake()
    setValue(evening.doc, record.id, name.id, 'after midnight')
    await evening.save()
    const later = await holdsExactly(room)
    expect(later.days[1]!.frees).not.toBe(earlier.days[1]!.frees)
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

    room.pass(2 * HOUR)
    await room.wake()
    expect(room.logs.map((log) => log.rule)).toContain('quiet hour')
    await holdsExactly(room)

    const sizes = await holdsExactly(room)
    const cutting = await room.wake()
    await cutting.saved.discardHistory(cutting.doc, sizes.days[2]!.start, room.now())
    await holdsExactly(room)
  })

  it('measures a few days a request when told to spend little, leaving the rest for the next request, and ends with the same figures', async () => {
    const { room } = await worked(8)
    const woken = await room.wake()
    const answers: HistorySizes[] = []
    for (let asked = 0; asked < 20; asked++) {
      const answer = await woken.saved.historySizes(woken.doc, room.now(), 1)
      answers.push(answer)
      if (answer.complete) break
    }
    expect(answers[0]!.complete).toBe(false)
    expect(answers[0]!.days.filter((day) => day.frees === null).length).toBeGreaterThan(0)
    // What discarding everything leaves is measured on every request, for dropping a document's whole history.
    expect(answers.every((answer) => answer.contents === answers[0]!.contents)).toBe(true)
    expect(answers.length).toBeGreaterThan(2)
    expect(answers.at(-1)).toEqual(await holdsExactly(room))
  })

  it('lists no day once every step is discarded', async () => {
    const { room } = await worked()
    const woken = await room.wake()
    await woken.saved.discardHistory(woken.doc, room.now() + 1)
    expect(await woken.saved.historySizes(woken.doc, room.now())).toEqual({ stored: woken.saved.storedBytes, contents: woken.saved.storedBytes, days: [], complete: true })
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
