import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { normalize } from '@mind-meld/document/collab/normalize'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { ENTRIES_PER_PAGE, History, newFillRun } from '../src/history'
import { memoryStorage } from './history-storage'

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
const ENTRY = 'history:entry:'

const values = (doc: Y.Doc) => listRecords(doc).map((record) => record.values)

/**
 * A history of `days` days, each with `perDay` steps: every step adds a
 * record, so none joins the one before. Answers the room's document as it
 * stands and the version that ends each day.
 */
async function long(days: number, perDay: number) {
  const store = memoryStorage()
  let now = Date.UTC(2026, 0, 1) + 9 * HOUR
  const history = new History(store)
  await history.open(null, now)
  const server = new Y.Doc()
  history.watch(server, () => 'ana', () => now)
  const name = addField(server, { name: 'Name', kind: 'text' })
  await history.flush()
  const ends: number[] = []
  for (let day = 0; day < days; day++) {
    for (let step = 0; step < perDay; step++) {
      addRecord(server, { values: { [name.id]: `${day}.${step}` } })
      await history.flush()
      now += 60 * 1000
    }
    ends.push(history.head)
    now += DAY
  }
  return { store, history, server, name, ends, now: () => now }
}

/** The entries each call to `list` gave, for every call made since the spy was set. */
async function entriesListed(listed: ReturnType<typeof vi.spyOn>): Promise<number[]> {
  const counts: number[] = []
  for (const [index, [options]] of listed.mock.calls.entries()) {
    if (!(options as { prefix: string }).prefix.startsWith(ENTRY)) continue
    counts.push(((await listed.mock.results[index]!.value) as Map<string, unknown>).size)
  }
  return counts
}

describe('what the history holds between its turns', () => {
  it('keeps nothing a finished turn answered', async () => {
    const { history, ends } = await long(1, 3)
    const past = await history.past(ends[0]!)
    expect(past.doc).toBeInstanceOf(Y.Doc)
    // The queue is what the next turn waits on: it must settle to nothing of the last one.
    expect(await (history as unknown as { queue: Promise<unknown> }).queue).toBeUndefined()
  })

  it('keeps nothing of a turn that failed', async () => {
    const { history } = await long(1, 1)
    await expect(history.past(999)).rejects.toThrow()
    expect(await (history as unknown as { queue: Promise<unknown> }).queue).toBeUndefined()
  })
})

describe('reading a long history', () => {
  // A document of many small records takes more memory per encoded byte than plain text, and each of these builds
  // the document from its history beside the room's own copy, which holds a document's limit and backstop to where
  // the two fit the 128 MB an isolate may hold.
  it.todo('repairs a history that failed to store a change without a second copy of a record-heavy document')
  it.todo('answers the figures of a record-heavy document whose snapshot holds what its history lacks without a second copy of it')
  it.todo('finds where a change that arrived for something deleted was written without a second copy of a record-heavy document')
  it.todo('lets go a snapshot its history has become short enough to replay without a second copy of a record-heavy document')

  const pages = Math.ceil((3 * ENTRIES_PER_PAGE + 10) / 3)

  it('brings a document up to date a page of entries at a time, applying each as it is read', async () => {
    const { store, history, server } = await long(3, pages)
    const listed = vi.spyOn(store, 'list')
    const doc = new Y.Doc()
    const pending = await history.changesSince(0, (update) => Y.applyUpdate(doc, update))
    expect(pending.updates).toEqual([])
    expect(pending.rows).toBe(history.head)
    expect(values(doc)).toEqual(values(server))
    const counts = await entriesListed(listed)
    expect(counts.length).toBeGreaterThan(3)
    expect(Math.max(...counts)).toBeLessThanOrEqual(ENTRIES_PER_PAGE)
  })

  it('builds a past version, fills the days’ records, merges and folds, never listing more than a page of entries at once', async () => {
    const { store, history, ends, now, name } = await long(3, pages)
    const listed = vi.spyOn(store, 'list')

    const past = await history.past(ends[1]!)
    expect(listed.mock.calls.length).toBeGreaterThan(1)
    expect(values(past.doc).map((each) => each[name.id])).toHaveLength(2 * pages)

    // Measured as each day closed; dropped here so the fill measures them again.
    await store.delete([...(await store.list({ prefix: 'history:day:' })).keys()])
    const run = newFillRun()
    while (await history.recordNextDay(run));
    const records = [...(await store.list<{ reach: number; base: number }>({ prefix: 'history:day:' })).values()]
    // The last day has not closed: no step began after it.
    expect(records.map((record) => record.reach)).toEqual(ends.slice(0, -1))
    for (const record of records) {
      const past = (await history.past(record.reach)).doc
      normalize(past)
      expect(record.base).toBe(Y.encodeStateAsUpdate(past).byteLength)
    }

    await history.lost()
    // Days past the detailed period merge into one entry each, apart from the change of structure that made the field.
    await history.compact(now(), { detailDays: 0, snapshotDays: 365 }, history.head)
    const merged = (await history.versions()).sessions.flatMap((session) => session.steps)
    expect(merged).toHaveLength(4)
    expect(values(await history.at(ends[2]!)).map((each) => each[name.id])).toHaveLength(3 * pages)
    expect(await history.discard(now() - DAY / 2, history.head, now())).toBe('at load')
    await history.foldInStages()
    expect(history.oldest).toBe(ends[2])

    const counts = await entriesListed(listed)
    expect(Math.max(...counts)).toBeLessThanOrEqual(ENTRIES_PER_PAGE)
  })
})
