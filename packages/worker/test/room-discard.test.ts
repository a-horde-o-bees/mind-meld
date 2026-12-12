import { afterEach, describe, expect, it, vi } from 'vitest'
import v8 from 'node:v8'
import vm from 'node:vm'
import * as Y from 'yjs'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { FOLD_LIMITS, History } from '../src/history'
import { CAPS, recordDocumentBytes } from '../src/limits'
import { ACCESS_HEADERS, DISCARD_PATH, Room, SIZES_PATH, USER_HEADERS, type DiscardAnswer } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import type { HistorySizes } from '../src/saved-document'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket, readSync, STEP_1, STEP_2, syncMessage, UPDATE } from './room-harness'

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getAuth: () => ({ api: { getSession: async () => ({ user: { id: 'ana' } }) } }),
}))

/** The room of ana's second document in Household, which also holds her first, with copies of it open as a browser's provider holds them. */
async function scene() {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const collection = await createCollection(db, ana, 'Household')
  await resolveRoomAccess(db, ana, 'document_first', collection.id)
  await resolveRoomAccess(db, ana, 'document_second', collection.id)
  const storage = memoryStorage()
  await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
  const sockets: FakeSocket[] = []
  const ctx = { id: { name: 'document_second' }, storage, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => sockets, waitUntil: () => {}, abort: vi.fn() }
  const room = new Room(ctx as never, { DB: db } as never)
  await room.fetch(new Request('https://room.internal/', { method: 'GET' }))

  let opened = 0
  async function open() {
    const id = `copy-${++opened}`
    const socket = new FakeSocket()
    socket.attachment = { __pk: { id, tags: [id] }, __user: null }
    sockets.push(socket)
    const connection = [...room.getConnections()].find((each) => each.id === id)!
    const request = new Request('https://room.internal/parties/room/document_second', {
      headers: { [USER_HEADERS.id]: ana, [USER_HEADERS.email]: 'ana@example.test', [ACCESS_HEADERS.role]: 'editor' },
    })
    await room.onConnect(connection as never, { request } as never)
    const doc = new Y.Doc()
    const copy = {
      doc,
      socket,
      async answer() {
        while (socket.read < socket.received.length) {
          const sync = readSync(socket.received[socket.read++]!)
          if (!sync) continue
          if (sync.kind === STEP_1) await room.webSocketMessage(socket as never, syncMessage(STEP_2, Y.encodeStateAsUpdate(doc, sync.payload)))
          else Y.applyUpdate(doc, sync.payload, 'room')
        }
      },
      /** Type into this copy, send the change once, and let the room save it. */
      async type(text: string) {
        const before = Y.encodeStateVector(doc)
        doc.getText('t').insert(doc.getText('t').length, text)
        await room.webSocketMessage(socket as never, syncMessage(UPDATE, Y.encodeStateAsUpdate(doc, before)))
        await room.onSave()
      },
    }
    // A provider asks for what the room holds as it connects.
    await room.webSocketMessage(socket as never, syncMessage(STEP_1, Y.encodeStateVector(doc)))
    await copy.answer()
    return copy
  }

  const stored = async () => ((await room.fetch(new Request(`https://room.internal${SIZES_PATH}`))).json() as Promise<HistorySizes>)
  const recorded = async (room: string) => (await db.prepare(`select "bytes" from "document" where "room" = ?`).bind(room).first<{ bytes: number }>())!.bytes
  return {
    room,
    db,
    ctx,
    storage,
    open,
    recorded,
    text: () => room.document.getText('t').toString(),
    /** Fill the collection so that, with what this document stores now recorded, it is over its storage by one byte. */
    async fill() {
      const bytes = (await stored()).stored
      await recordDocumentBytes(db, 'document_second', bytes)
      await recordDocumentBytes(db, 'document_first', CAPS.storageBytesPerCollection - bytes + 1)
    },
    async discard(before: number): Promise<DiscardAnswer> {
      const response = await room.fetch(new Request(`https://room.internal${DISCARD_PATH}`, { method: 'POST', body: JSON.stringify({ before }) }))
      expect(response.status).toBe(200)
      return response.json()
    },
    sizes: stored,
  }
}

describe('a room asked to discard its history', () => {
  it('discards while its collection is full, records its new size at once, and takes what an open copy held back', async () => {
    const { open, text, fill, discard, recorded } = await scene()
    const writer = await open()
    for (const word of ['one ', 'two ', 'three ']) await writer.type(word)
    await fill()
    const held = await open()
    await held.answer()
    await held.type('held')
    expect(text()).toBe('one two three ')

    const answer = await discard(Date.now() + 1)

    expect(answer.reopened).toBe(true)
    expect(answer.storedAfter).toBeLessThan(answer.storedBefore)
    expect(await recorded('document_second')).toBe(answer.storedAfter)
    await held.answer()
    expect(text()).toBe('one two three held')
  })

  it('says it reopened nothing when its collection was not full', async () => {
    const { open, discard } = await scene()
    const writer = await open()
    await writer.type('one')
    expect((await discard(Date.now() + 1)).reopened).toBe(false)
  })

  it('leaves the live document as it is for every open copy', async () => {
    const { open, text, discard } = await scene()
    const writer = await open()
    await writer.type('kept')
    const watching = await open()
    await discard(Date.now() + 1)
    await writer.type(' and more')
    await watching.answer()
    expect(text()).toBe('kept and more')
    expect(watching.doc.getText('t').toString()).toBe('kept and more')
  })

  it('records what it stores as it answers its figures, so they agree with what its collection is counted as storing', async () => {
    const { open, sizes, recorded } = await scene()
    const writer = await open()
    await writer.type('one ')
    const first = await recorded('document_second')
    // A small change soon after the last is not reported to the database on its own.
    await writer.type('two ')
    expect(await recorded('document_second')).toBe(first)
    const answer = await sizes()
    expect(answer.stored).toBeGreaterThan(first)
    expect(await recorded('document_second')).toBe(answer.stored)
  })

  it('answers figures that add up to what it stores, and fall to what no discard frees', async () => {
    const { open, discard, sizes } = await scene()
    const writer = await open()
    for (const word of ['one ', 'two ']) await writer.type(word)
    const before = await sizes()
    expect(before.contents + before.days.reduce((sum, day) => sum + day.bytes!, 0)).toBe(before.stored)

    const { storedAfter } = await discard(Date.now() + 1)
    expect(storedAfter).toBe(before.contents)
    expect(await sizes()).toEqual({ stored: storedAfter, contents: storedAfter, days: [], complete: true })
  })
})

describe('a room folding history into its oldest state', () => {
  const DAY = 24 * 60 * 60 * 1000
  const HOUR = 60 * 60 * 1000

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  /** Every second document the history builds beside the room's own. */
  function builds() {
    const spied = History.prototype as unknown as Record<'build' | 'replay' | 'apply', (...args: unknown[]) => unknown>
    const spies = [vi.spyOn(spied, 'build'), vi.spyOn(spied, 'replay'), vi.spyOn(spied, 'apply')]
    return () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0)
  }

  /** Ana and Ben with the document open, each typing on a day of its own over three days. */
  async function threeDays() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.UTC(2026, 10, 2, 9))
    const world = await scene()
    const ana = await world.open()
    const ben = await world.open()
    for (const [copy, word] of [[ana, 'one '], [ben, 'two '], [ana, 'three ']] as const) {
      await copy.type(word)
      for (const each of [ana, ben]) await each.answer()
      vi.setSystemTime(Date.now() + DAY)
    }
    vi.setSystemTime(Date.now() - DAY + HOUR)
    return { ...world, ana, ben }
  }

  const textOf = (doc: Y.Doc) => doc.getText('t').toString()

  /** A full collection of garbage, by the flag Node takes on the command line, set from inside. */
  function collect() {
    v8.setFlagsFromString('--expose-gc')
    ;(vm.runInNewContext('gc') as () => void)()
  }

  /** Whether a fold is left to a load, which reads the entries it folds next. */
  const loading = (storage: { data: Map<string, unknown> }) => (storage.data.get('history:meta') as { folding?: number }).folding !== undefined

  it('cuts before a past day by loading its document again in place, building nothing: it frees what its figures said, its copies stay open and in step, and a change sent meanwhile is kept', async () => {
    const { room, storage, text, discard, sizes, ana, ben } = await threeDays()
    const figures = await sizes()
    expect(figures.days).toHaveLength(3)
    const held = room.document
    const built = builds()
    // Ben types while the room loads again: his change waits for the load, then is taken.
    let during: Promise<void> | null = null
    const list = storage.list
    storage.list = (async (options: { prefix: string }) => {
      if (during === null && loading(storage) && options.prefix === 'history:entry:') during = ben.type('during ')
      return list(options as never)
    }) as typeof list

    const answer = await discard(figures.days[1]!.start)

    expect(during).not.toBeNull()
    await during
    expect(built()).toBe(0)
    expect(room.document).not.toBe(held)
    expect(answer.storedBefore - answer.storedAfter).toBe(figures.days[1]!.frees)
    expect([ana.socket, ben.socket].map((socket) => socket.readyState)).toEqual([1, 1])
    for (const copy of [ana, ben]) await copy.answer()
    expect(text()).toBe('one two three during ')
    for (const copy of [ana, ben]) expect(textOf(copy.doc)).toBe(text())
    await ana.type('ana after ')
    await ben.answer()
    await ben.type('ben after')
    await ana.answer()
    for (const copy of [ana, ben]) expect(textOf(copy.doc)).toBe('one two three during ana after ben after')
  })

  it('carries out a cut longer than it may in one request a part at a time, saying so, and frees what its figures said once asked until it is done', async () => {
    const limits = { ...FOLD_LIMITS }
    Object.assign(FOLD_LIMITS, { stageRows: 1, tidyRows: 1 })
    try {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.UTC(2026, 10, 2, 9))
      const { open, discard, sizes, text } = await scene()
      const ana = await open()
      const ben = await open()
      for (let day = 0; day < 9; day++) {
        await (day % 2 === 0 ? ana : ben).type(`${day} `)
        for (const each of [ana, ben]) await each.answer()
        vi.setSystemTime(Date.now() + DAY)
      }
      const figures = await sizes()
      const cut = figures.days[7]!
      const answers: DiscardAnswer[] = []
      do answers.push(await discard(cut.start))
      while (answers.at(-1)!.underway && answers.length < 20)
      expect(answers.length).toBeGreaterThan(1)
      expect(answers.slice(0, -1).every((answer) => answer.underway)).toBe(true)
      expect(answers.at(-1)!.underway).toBeUndefined()
      expect(answers[0]!.storedBefore - answers.at(-1)!.storedAfter).toBe(cut.frees)
      for (const copy of [ana, ben]) await copy.answer()
      await ana.type('after')
      await ben.answer()
      expect(textOf(ben.doc)).toBe(text())
      expect(text()).toBe('0 1 2 3 4 5 6 7 8 after')
    } finally {
      Object.assign(FOLD_LIMITS, limits)
    }
  })

  it('keeps nothing of the document it held once it has loaded its document again: every holder points at the new one, and the old one is collected', async () => {
    const { room, discard, sizes } = await threeDays()
    const figures = await sizes()
    const old = new WeakRef(room.document)
    await discard(figures.days[1]!.start)
    const inside = room as unknown as { document: Y.Doc; writers: { doc: Y.Doc }; size: { doc?: Y.Doc } }
    expect(inside.writers.doc).toBe(inside.document)
    expect(inside.document).not.toBe(old.deref())
    // The library's save waits a moment after a change before it runs, holding the change's document until it does.
    await new Promise((resolve) => setTimeout(resolve, 20))
    collect()
    expect(old.deref()).toBeUndefined()
  })

  it('discards everything from the document it holds, loading nothing again', async () => {
    const { room, discard, sizes, ana, ben, text } = await threeDays()
    const figures = await sizes()
    const held = room.document
    const built = builds()
    const answer = await discard(Date.now() + 1)
    expect(built()).toBe(0)
    expect(room.document).toBe(held)
    expect(answer.storedBefore - answer.storedAfter).toBe(figures.stored - figures.contents)
    await ana.type('after')
    await ben.answer()
    expect(textOf(ben.doc)).toBe(text())
  })

  it('leaves a thinning’s fold to its next load, carries it out before answering its figures, and loads again in place for it once it has waited a day while being changed', async () => {
    const { room, storage, sizes, ana } = await threeDays()
    const folding = () => (storage.data.get('history:meta') as { folding?: number }).folding
    // The library saves a change on its own timer too; typing here waits until the room has nothing under way.
    const inside = room as unknown as { busy: number; reloading: unknown; unsaved: boolean; history: { pending: unknown[]; queue: Promise<unknown> } }
    const type = async (text: string) => {
      await ana.type(text)
      do await new Promise((resolve) => setTimeout(resolve, 1))
      while (inside.busy > 0 || inside.reloading || inside.unsaved || inside.history.pending.length > 0)
      await inside.history.queue
    }
    vi.setSystemTime(Date.now() + 365 * DAY)
    const held = room.document
    await type('a year on ')
    expect(folding()).toBeDefined()
    expect(room.document).toBe(held)

    const figures = await sizes()
    expect(folding()).toBeUndefined()
    expect(room.document).not.toBe(held)
    expect(figures.days.map((day) => day.frees)).not.toContain(null)

    vi.setSystemTime(Date.now() + 366 * DAY)
    const asked = room.document
    await type('two years on ')
    expect(folding()).toBeDefined()
    vi.setSystemTime(Date.now() + DAY - HOUR / 2)
    await type('still typing ')
    expect(folding()).toBeDefined()
    expect(room.document).toBe(asked)
    vi.setSystemTime(Date.now() + HOUR)
    await type('a day later')
    expect(folding()).toBeUndefined()
    expect(room.document).not.toBe(asked)
    expect(room.document.getText('t').toString()).toBe('one two three a year on two years on still typing a day later')
  })

  it('resets itself when it cannot load its document again, leaving the cut to the next wake', async () => {
    const { room, ctx, db, storage, sizes } = await threeDays()
    const figures = await sizes()
    const before = (await sizes()).stored
    const list = storage.list
    storage.list = (async (options: { prefix: string }) => {
      if (loading(storage) && options.prefix === 'history:entry:') throw new Error('storage failed')
      return list(options as never)
    }) as typeof list
    const response = await room.fetch(new Request(`https://room.internal${DISCARD_PATH}`, { method: 'POST', body: JSON.stringify({ before: figures.days[1]!.start }) }))
    expect(response.status).toBe(500)
    expect(ctx.abort).toHaveBeenCalled()
    storage.list = list

    const woken = new Room({ ...ctx, abort: vi.fn() } as never, { DB: db } as never)
    await woken.fetch(new Request('https://room.internal/', { method: 'GET' }))
    const after = (await (await woken.fetch(new Request(`https://room.internal${SIZES_PATH}`))).json()) as HistorySizes
    expect(before - after.stored).toBe(figures.days[1]!.frees)
    expect(woken.document.getText('t').toString()).toBe('one two three ')
  })
})
