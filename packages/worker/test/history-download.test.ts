import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { downloadHistory, DOWNLOAD_TRIES, KEPT_CHANGING } from '@mind-meld/document/collab/history-download'
import type { Download } from '@mind-meld/document/collab/history-walk'
import { setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { answerRoomCall } from '../src/agent'
import { BYTES_PARTS_PER_READ, History, readMark, STEPS_PAGE_BYTES, STEPS_PAGE_COUNT } from '../src/history'
import { memoryStorage } from './history-storage'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { AGENT_PATH, HISTORY_BYTES_PATH, Room, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import { addUser, migratedDatabase } from './d1'

const DAY = 24 * 60 * 60 * 1000

/** Text that compresses to nothing shorter, so a value takes about as many bytes as it has letters. */
function noise(length: number, seed: number): string {
  let state = seed
  let text = ''
  for (let index = 0; index < length; index++) {
    state = (state * 1103515245 + 12345) % 2147483648
    text += String.fromCharCode(97 + (state % 26))
  }
  return text
}

/**
 * A room's history, with a document its writers change, and a device
 * downloading it through the same answers the Worker passes on. `before`
 * runs a change in the room just before the download's `n`th request for a
 * page, and `midway` just after the first part of the oldest state is sent.
 */
async function room() {
  const store = memoryStorage()
  let now = Date.UTC(2026, 0, 1, 9)
  let history = new History(store)
  await history.open(null, now)
  const server = new Y.Doc()
  const watch = () => history.watch(server, (origin) => (typeof origin === 'string' ? origin : 'unknown'), () => now)
  watch()
  const edit = async (by: string, change: () => void) => {
    server.transact(change, by)
    await history.flush()
    now += 1000
  }
  const loadAgain = async () => {
    history = new History(store)
    await history.open(null, now)
    await history.foldInStages()
    watch()
  }
  const before = new Map<number, () => Promise<void>>()
  let midway: (() => Promise<void>) | null = null
  const pages: { mark: boolean; steps: { bytes: number; update?: string }[] }[] = []
  let firsts = 0

  const get = async (path: string): Promise<Response> => {
    const url = new URL(path, 'https://app.test')
    if (url.pathname.endsWith('/history/steps')) {
      await before.get(pages.length + 1)?.()
      const marked = url.searchParams.get('mark')
      if (marked === null) firsts++
      const call = marked === null ? { call: 'history_steps' as const } : { call: 'history_steps' as const, after: Number(url.searchParams.get('after')), mark: readMark(JSON.parse(marked))! }
      const page = (await answerRoomCall(server, call, history)) as { changed?: true; steps: { bytes: number; update?: string }[] }
      pages.push({ mark: marked !== null, steps: page.steps ?? [] })
      if (page.changed) return Response.json({ error: 'changed', changed: true }, { status: 409 })
      return Response.json({ ...page, names: {} })
    }
    const of = url.searchParams.get('of')!
    const parts = await history.bytesOf(of === 'oldest' ? 'oldest' : Number(of), Number(url.searchParams.get('generation')))
    if (!parts) return Response.json({ error: 'changed' }, { status: 409 })
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent++ === 1 && of === 'oldest' && midway) {
          const run = midway
          midway = null
          await run()
        }
        try {
          const next = await parts.next()
          if (next.done) controller.close()
          else controller.enqueue(next.value)
        } catch (err) {
          controller.error(err)
        }
      },
    })
    return new Response(body)
  }

  return {
    store,
    server,
    get history() {
      return history
    },
    edit,
    get,
    before,
    pages,
    firsts: () => firsts,
    midway: (run: () => Promise<void>) => (midway = run),
    pass: (ms: number) => (now += ms),
    now: () => now,
    /** Fold every step of a day ended by `before` up to `through`, carried out as the room's next load would. */
    fold: async (before: number, through: number) => {
      await history.discard(before, through, now)
      await loadAgain()
    },
    /** The room loaded again over its storage, as it is after a sleep or as it loads again in place, carrying out any fold left to it. */
    loadAgain,
    /** The room's storage wiped and a history begun afresh on the document as it stands. */
    reset: async () => {
      store.data.clear()
      history = new History(store)
      await history.open(Y.encodeStateAsUpdate(server), now)
      watch()
    },
    download: (progress?: (fraction: number) => void) => downloadHistory('document_one', get, progress),
  }
}

type World = Awaited<ReturnType<typeof room>>

const values = (doc: Y.Doc) => listRecords(doc).map((record) => record.values)

/** A table of one text field, then `count` records each holding `size` letters, each made in a step of its own. */
async function filled(world: World, count: number, size: number) {
  let field = ''
  await world.edit('ana', () => (field = addField(world.server, { name: 'Notes', kind: 'text' }).id))
  const records: string[] = []
  for (let each = 0; each < count; each++) await world.edit(each % 2 === 0 ? 'ana' : 'ben', () => records.push(addRecord(world.server, { values: { [field]: noise(size, each + 1) } }).id))
  return { field, records }
}

/** That the download is the room's history as it now stands, up to the newest step it holds: the same versions, each building the same document. */
async function holdsRoom(world: World, download: Download) {
  expect(download.oldest).toBe(world.history.oldest)
  const kept = (await world.history.versions({ limit: 200 })).sessions.flatMap((session) => session.steps).map((step) => step.version).reverse()
  const through = download.steps[download.steps.length - 1]?.version ?? download.oldest
  expect(download.steps.map((step) => step.version)).toEqual(kept.filter((version) => version <= through))
  const doc = new Y.Doc()
  if (download.base.length > 0) Y.applyUpdate(doc, download.base)
  expect(values(doc)).toEqual(values(await world.history.at(download.oldest)))
  for (const step of download.steps) {
    Y.applyUpdate(doc, step.update)
    expect(values(doc)).toEqual(values(await world.history.at(step.version)))
  }
  return doc
}

describe('a history downloaded in pages', () => {
  it('holds no more than a page of changes in one answer, sends a step larger than a page apart, and always moves on', async () => {
    const world = await room()
    await filled(world, 5, 300_000)
    let field = ''
    await world.edit('ana', () => (field = addField(world.server, { name: 'Long', kind: 'text' }).id))
    await world.edit('ana', () => addRecord(world.server, { values: { [field]: noise(STEPS_PAGE_BYTES + 1000, 99) } }))
    await world.edit('ben', () => addRecord(world.server, { values: { [field]: 'short' } }))

    const told: number[] = []
    const download = await world.download((fraction) => told.push(fraction))
    await holdsRoom(world, download)
    // How far it has got, page by page, for the screen to show.
    expect(told).toEqual([...told].sort((a, b) => a - b))
    expect(told.length).toBeGreaterThan(3)
    expect(told[told.length - 1]).toBe(1)
    expect(world.firsts()).toBe(1)
    for (const page of world.pages) {
      const sent = page.steps.filter((step) => step.update !== undefined)
      expect(sent.reduce((sum, step) => sum + step.bytes, 0)).toBeLessThanOrEqual(STEPS_PAGE_BYTES)
      expect(page.steps.length).toBeLessThanOrEqual(STEPS_PAGE_COUNT)
    }
    expect(world.pages.flatMap((page) => page.steps).filter((step) => step.update === undefined).map((step) => step.bytes)).toEqual([expect.any(Number)])
    // The first page fills with three steps of 300 kB; the second takes two, and the step too large for a page beside them.
    expect(world.pages.map((page) => page.steps.length)).toEqual([4, 5, 0])
  })

  it('holds no more than a page’s count of steps in one answer', async () => {
    const world = await room()
    await filled(world, STEPS_PAGE_COUNT + 20, 1)
    const download = await world.download()
    expect(download.steps).toHaveLength(STEPS_PAGE_COUNT + 21)
    expect(world.pages.map((page) => page.steps.length)).toEqual([STEPS_PAGE_COUNT, 21, 0])
  })

  it('starts from the oldest state kept, read a few parts at a time as it is sent', async () => {
    const world = await room()
    await filled(world, 4, 300_000)
    world.pass(3 * DAY)
    await world.fold(world.now(), 3)
    expect(world.history.oldest).toBe(3)
    const read = vi.spyOn(world.store, 'get')
    const download = await world.download()
    const reads = read.mock.calls.map(([keys]) => [keys].flat().filter((key) => key.startsWith('history:base:')).length).filter((count) => count > 0)
    read.mockRestore()
    await holdsRoom(world, download)
    expect(download.base.length).toBeGreaterThan(BYTES_PARTS_PER_READ * 48 * 1024)
    expect(reads.length).toBeGreaterThan(1)
    expect(Math.max(...reads)).toBeLessThanOrEqual(BYTES_PARTS_PER_READ)
  })

  it('answers an empty history with one page and the empty page that confirms it', async () => {
    const world = await room()
    const download = await world.download()
    expect(download).toEqual({ oldest: 0, base: new Uint8Array(), steps: [], names: {} })
    expect(world.pages.map((page) => page.mark)).toEqual([false, true])
  })
})

describe('a history that changes while it is downloaded', () => {
  /**
   * Steps of 300 kB, so a page holds three, with a short step of ana's to the
   * first record's notes, which she can add to, sent on the second page.
   */
  async function busy() {
    const world = await room()
    const { field, records } = await filled(world, 4, 300_000)
    await world.edit('ana', () => setValue(world.server, records[0]!, field, 'a'))
    for (let each = 0; each < 3; each++) await world.edit('ben', () => addRecord(world.server, { values: { [field]: noise(300_000, 50 + each) } }))
    return { world, field, records }
  }

  it('leaves out a step made after it began, and does not start again for it', async () => {
    const { world, field } = await busy()
    world.before.set(2, () => world.edit('cy', () => addRecord(world.server, { values: { [field]: 'later' } })))
    const download = await world.download()
    await holdsRoom(world, download)
    expect(download.steps.map((step) => step.version)).not.toContain(world.history.head)
    expect(world.firsts()).toBe(1)
  })

  it('takes in a step not yet sent that grows, without starting again', async () => {
    const { world, field, records } = await busy()
    world.before.set(2, () => world.edit('ana', () => setValue(world.server, records[0]!, field, 'ab')))
    const download = await world.download()
    const doc = await holdsRoom(world, download)
    expect(values(doc)[0]).toEqual({ [field]: 'ab' })
    expect(world.firsts()).toBe(1)
  })

  it('starts again when a step it was already sent grows', async () => {
    const { world, field, records } = await busy()
    world.before.set(3, () => world.edit('ana', () => setValue(world.server, records[0]!, field, 'ab')))
    const download = await world.download()
    const doc = await holdsRoom(world, download)
    expect(values(doc)[0]).toEqual({ [field]: 'ab' })
    expect(world.firsts()).toBe(2)
  })

  it('starts again when steps are merged', async () => {
    const world = await room()
    const { field, records } = await filled(world, 3, 300_000)
    for (const record of records) await world.edit('ana', () => setValue(world.server, record, field, 'x'))
    world.pass(3 * DAY)
    world.before.set(2, async () => {
      await world.history.compact(world.now(), { detailDays: 1, snapshotDays: 100 }, world.history.head)
    })
    const download = await world.download()
    await holdsRoom(world, download)
    expect(world.firsts()).toBe(2)
    expect(download.steps.length).toBeLessThan(7)
  })

  it('starts again when steps are folded into the oldest state', async () => {
    const { world } = await busy()
    world.pass(3 * DAY)
    world.before.set(2, () => world.fold(world.now(), 2))
    const download = await world.download()
    await holdsRoom(world, download)
    expect(download.oldest).toBe(2)
    expect(world.firsts()).toBe(2)
  })

  it('starts again when the oldest state it is being sent is replaced', async () => {
    const world = await room()
    await filled(world, 6, 300_000)
    world.pass(3 * DAY)
    await world.fold(world.now(), 3)
    world.midway(() => world.fold(world.now(), 5))
    const download = await world.download()
    await holdsRoom(world, download)
    expect(download.oldest).toBe(5)
    expect(world.firsts()).toBe(2)
  })

  it('starts again when a fold left to the next load is carried out as the room loads again, and not for the asking', async () => {
    for (const loads of [false, true]) {
      const { world } = await busy()
      world.pass(3 * DAY)
      world.before.set(2, async () => {
        expect(await world.history.discard(world.now(), 2, world.now())).toBe('at load')
        if (loads) await world.loadAgain()
      })
      const download = await world.download()
      await holdsRoom(world, download)
      expect(download.oldest).toBe(loads ? 2 : 0)
      expect(world.firsts()).toBe(loads ? 2 : 1)
    }
  })

  it('starts again when the room begins its history afresh', async () => {
    const { world } = await busy()
    world.pass(1000)
    world.before.set(2, () => world.reset())
    const download = await world.download()
    await holdsRoom(world, download)
    expect(download.steps).toEqual([])
    expect(world.firsts()).toBe(2)
  })

  it(`gives up, saying why, when history changes under every one of ${DOWNLOAD_TRIES} tries`, async () => {
    const { world, field, records } = await busy()
    for (let page = 1; page <= 3 * DOWNLOAD_TRIES; page++) world.before.set(page, () => world.edit('ana', () => setValue(world.server, records[0]!, field, `v${page}`)))
    await expect(world.download()).rejects.toThrow(KEPT_CHANGING)
    expect(world.firsts()).toBe(DOWNLOAD_TRIES)
  })
})

describe('a page asked for with what the room cannot read', () => {
  it('reads only a mark with every field a whole number', () => {
    expect(readMark({ generation: 0, oldest: 0, compacted: 1, head: 2, revision: 3 })).toEqual({ generation: 0, oldest: 0, compacted: 1, head: 2, revision: 3 })
    expect(readMark({ generation: 0, oldest: 0, compacted: 1, head: 2 })).toBeNull()
    expect(readMark({ generation: '0', oldest: 0, compacted: 1, head: 2, revision: 3 })).toBeNull()
    expect(readMark(null)).toBeNull()
  })
})

describe('a room sending the bytes of its history', () => {
  async function woken() {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    const collection = await createCollection(db, ana, 'Household')
    await resolveRoomAccess(db, ana, 'document_one', collection.id)
    const storage = memoryStorage()
    await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
    const ctx = { id: { name: 'document_one' }, storage, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => [], waitUntil: () => {} }
    const room = new Room(ctx as never, { DB: db } as never)
    await room.fetch(new Request('https://room.internal/', { method: 'GET' }))
    const agent = (body: unknown) => room.fetch(new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify(body), headers: { [USER_HEADERS.id]: ana } }))
    await agent({ call: 'change', people: {}, changes: [{ op: 'add_table', name: 'Tasks' }] })
    const bytes = (query: string) => room.fetch(new Request(`https://room.internal${HISTORY_BYTES_PATH}?${query}`))
    return { agent, bytes }
  }

  it('sends the oldest state of the generation asked for, and says when that generation is gone or the step is not sent apart', async () => {
    const { agent, bytes } = await woken()
    const page = (await (await agent({ call: 'history_steps' })).json()) as { result: { mark: { generation: number }; steps: { version: number }[] } }
    const oldest = await bytes(`of=oldest&generation=${page.result.mark.generation}`)
    expect(oldest.status).toBe(200)
    expect(oldest.headers.get('content-type')).toBe('application/octet-stream')
    expect((await oldest.arrayBuffer()).byteLength).toBe(0)
    expect((await bytes(`of=oldest&generation=${page.result.mark.generation + 1}`)).status).toBe(409)
    expect((await bytes(`of=${page.result.steps[0]!.version}&generation=${page.result.mark.generation}`)).status).toBe(409)
    expect((await bytes('of=nothing&generation=0')).status).toBe(400)
  })
})
