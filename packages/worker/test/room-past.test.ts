import { afterEach, describe, expect, it, vi } from 'vitest'
import v8 from 'node:v8'
import vm from 'node:vm'
import * as Y from 'yjs'
import { DOCUMENT_LIMIT } from '@mind-meld/document/collab/fullness'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { History } from '../src/history'
import { ACCESS_HEADERS, AGENT_PATH, Room, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import { SavedDocument, TWICE_MOST_BYTES } from '../src/saved-document'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket, readSync, STEP_1, STEP_2, syncMessage, UPDATE } from './room-harness'

vi.mock('../src/auth', async (original) => ({
  ...(await original<typeof import('../src/auth')>()),
  getAuth: () => ({ api: { getSession: async () => ({ user: { id: 'ana' } }) } }),
}))

afterEach(() => {
  vi.restoreAllMocks()
})

/** A full collection of garbage, by the flag Node takes on the command line, set from inside. */
function collect() {
  v8.setFlagsFromString('--expose-gc')
  ;(vm.runInNewContext('gc') as () => void)()
}

/** The library saves a change a moment after it, holding the change's document until it does. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

type Answer = { status: number; body: { result?: unknown; error?: string; consequences?: unknown[] } }

/** A room of ana's over `storage`, woken by `first`, which an agent then asks. */
async function roomOver(storage: ReturnType<typeof memoryStorage>, db: ReturnType<typeof migratedDatabase>, ana: string, first?: object) {
  const sockets: FakeSocket[] = []
  const ctx = { id: { name: 'document_second' }, storage, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => sockets, waitUntil: () => {}, abort: vi.fn() }
  const room = new Room(ctx as never, { DB: db } as never)
  const ask = async (call: object): Promise<Answer> => {
    const response = await room.fetch(new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', headers: { [USER_HEADERS.id]: ana }, body: JSON.stringify(call) }))
    return { status: response.status, body: response.status === 500 ? { error: await response.text() } : await response.json() }
  }
  const woke = first ? await ask(first) : (await room.fetch(new Request('https://room.internal/', { method: 'GET' })), null)

  let opened = 0
  /** A copy of the document open as a browser's provider holds it. */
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
      /** Type into this copy and send the change once. */
      async type(text: string) {
        const before = Y.encodeStateVector(doc)
        doc.getText('t').insert(doc.getText('t').length, text)
        await room.webSocketMessage(socket as never, syncMessage(UPDATE, Y.encodeStateAsUpdate(doc, before)))
      },
    }
    await room.webSocketMessage(socket as never, syncMessage(STEP_1, Y.encodeStateVector(doc)))
    await copy.answer()
    return copy
  }
  return { room, ctx, ask, woke, open, text: () => room.document.getText('t').toString() }
}

const change = (changes: object[], confirm?: boolean) => ({ call: 'change', changes, people: {}, ...(confirm ? { confirm } : {}) })

/**
 * A table of records worked on by an agent, `large` holding a record whose
 * value was rewritten until the history is too large for the document to fit
 * twice, its contents well within their limit: a record and a value as
 * they were at `then` and at the version before it, `earlier`, since changed
 * and deleted. Answers what is stored, for rooms to wake over.
 */
async function worked(large: boolean) {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const collection = await createCollection(db, ana, 'Household')
  await resolveRoomAccess(db, ana, 'document_second', collection.id)
  const storage = memoryStorage()
  await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
  const { room, ask } = await roomOver(storage, db, ana)
  const made = await ask(
    change([
      { op: 'add_table', name: 'Tasks', as: 'table' },
      { op: 'add_field', table: '@table', name: 'Title', kind: 'text', as: 'title' },
      { op: 'add_field', table: '@table', name: 'Notes', kind: 'text', as: 'notes' },
      { op: 'add_field', table: '@table', name: 'Extra', kind: 'text', as: 'extra' },
    ]),
  )
  const ids = Object.fromEntries((made.body.result as { as: string; id: string }[]).map(({ as, id }) => [as, id])) as Record<'table' | 'title' | 'notes' | 'extra', string>
  const add = async (values: object) => ((await ask(change([{ op: 'add_record', table: ids.table, values }]))).body.result as { id: string }[])[0]!.id
  const one = await add({ [ids.title]: 'one', [ids.notes]: 'first notes', [ids.extra]: 'kept extra' })
  if (large) {
    const part = DOCUMENT_LIMIT / 4
    const record = await add({ [ids.title]: 'large', [ids.notes]: 'x'.repeat(part) })
    for (let written = part; written <= TWICE_MOST_BYTES; written += part) {
      const rewritten = await ask(change([{ op: 'set_values', record, values: { [ids.notes]: String.fromCharCode(97 + ((written / part) % 26)).repeat(part) } }]))
      expect(rewritten.status).toBe(200)
    }
    expect(Y.encodeStateAsUpdate(room.document).byteLength).toBeLessThan(DOCUMENT_LIMIT / 2)
    expect((room as unknown as { saved: SavedDocument }).saved.fitsTwice).toBe(false)
  }
  await ask(change([{ op: 'set_values', record: one, values: { [ids.title]: 'one, as it was' } }]))
  const two = await add({ [ids.title]: 'two', [ids.notes]: 'second notes' })
  const head = async () => ((await ask({ call: 'history_page', limit: 1 })).body.result as { sessions: { steps: { version: number }[] }[] }).sessions[0]!.steps[0]!.version
  const then = await head()
  await ask(change([{ op: 'set_values', record: one, values: { [ids.title]: 'changed' } }]))
  await ask(change([{ op: 'delete_record', record: two }, { op: 'delete_field', field: ids.extra }], true))
  await settle()
  return { db, ana, storage, ids, one, two, then, earlier: then - 1 }
}

/**
 * The same stored document, for one room each to wake over. `turns` makes
 * each read of it end the task it is made in, as a Durable Object's storage
 * does: a document a task has made a weak reference to is kept until the task
 * ends, so one task to the end of a call would keep every version it built.
 */
const copyOf = (storage: ReturnType<typeof memoryStorage>, turns = false) => {
  const copy = memoryStorage()
  for (const [key, value] of storage.data) copy.data.set(key, structuredClone(value))
  if (!turns) return copy
  const turn = () => new Promise((resolve) => setImmediate(resolve))
  const { get, list } = copy
  return Object.assign(copy, {
    get: (async (keys: string | string[]) => (await turn(), get(keys as never))) as typeof get,
    list: (async (options: Parameters<typeof list>[0]) => (await turn(), list(options))) as typeof list,
  })
}

/** Put back what `replace` replaced. */
const putBack: (() => void)[] = []

afterEach(() => {
  for (const each of putBack.splice(0)) each()
})

/** Replace a method on a prototype until the test ends. Not a spy: a spy keeps every argument and result, and with them the documents this file looks for. */
function replace<T extends object, K extends keyof T>(target: T, name: K, make: (real: T[K]) => T[K]): void {
  const real = target[name]
  target[name] = make(real)
  putBack.push(() => {
    target[name] = real
  })
}

/**
 * Watch every version the history builds and every document a room loads:
 * `overlaps` lists each moment one is held beside the other, looked at once
 * everything unreachable is collected, as each version is reached and as
 * each load begins.
 */
function watchCopies(room?: Room) {
  const versions: WeakRef<Y.Doc>[] = []
  const lives: WeakRef<Y.Doc>[] = room ? [new WeakRef(room.document)] : []
  const overlaps: string[] = []
  const built: WeakRef<Y.Doc>[] = []
  let loads = 0
  const filled = (ref: WeakRef<Y.Doc>) => (ref.deref()?.store.clients.size ?? 0) > 0
  type Keep = (past: { doc: Y.Doc }, last: boolean, version: number) => unknown
  const history = History.prototype as unknown as { replay: (this: History, versions: number[], keep: Keep) => Promise<unknown> }
  replace(history, 'replay', (replay) =>
    function (this: History, wanted: number[], keep: Keep) {
      return replay.call(this, wanted, (past, last, version) => {
        collect()
        if (lives.some(filled)) overlaps.push(`version ${version} built beside the room's document`)
        versions.push(new WeakRef(past.doc))
        if (!built.some((ref) => ref.deref() === past.doc)) built.push(new WeakRef(past.doc))
        return keep(past, last, version)
      })
    },
  )
  replace(SavedDocument.prototype, 'load', (load) =>
    function (this: SavedDocument, doc: Y.Doc, ...rest: unknown[]) {
      loads++
      collect()
      if (versions.some((ref) => ref.deref() !== undefined)) overlaps.push('document loaded beside a version')
      lives.push(new WeakRef(doc))
      return (load as (...args: unknown[]) => ReturnType<SavedDocument['load']>).call(this, doc, ...rest)
    } as SavedDocument['load'],
  )
  return {
    overlaps,
    loads: () => loads,
    /** How many documents the history built versions in since last asked. */
    documents: () => {
      const count = built.length
      built.length = 0
      return count
    },
  }
}

/** Every call that reads the document at a version, in the order an agent makes them. */
function calls({ ids, one, two, then, earlier }: Awaited<ReturnType<typeof worked>>) {
  return [
    { call: 'records', query: { table: ids.table }, version: then },
    { call: 'records', query: { record: two }, version: then },
    { call: 'structure', full: true, version: then },
    { call: 'structure', version: earlier },
    { call: 'what_if', changes: [{ op: 'restore_record', version: then, record: two }], people: {} },
    change([{ op: 'restore_record', version: then, record: two }]),
    change([{ op: 'restore_field', version: earlier, record: one, field: ids.title }, { op: 'restore_field', version: then, record: one, field: ids.notes }]),
    change([{ op: 'restore_removed_field', version: then, field: ids.extra }]),
    // Held for what removing a field takes, then accepted.
    change([{ op: 'restore_field', version: then, record: two, field: ids.title }, { op: 'delete_field', field: ids.notes }]),
    change([{ op: 'restore_field', version: then, record: two, field: ids.title }, { op: 'delete_field', field: ids.notes }], true),
    change([{ op: 'restore_version', version: then }, { op: 'restore_field', version: earlier, record: one, field: ids.title }]),
    { call: 'records', query: { table: ids.table }, version: earlier },
    { call: 'records', query: { table: ids.table }, version: 10_000 },
    { call: 'records', query: { table: ids.table } },
    { call: 'structure', full: true },
  ]
}

describe('a room asked for its document as it was at a past version', () => {
  it('answers every call that reads a version the same whether its document fits twice or not', async () => {
    const scene = await worked(true)
    const asked = calls(scene)
    const answers = async (fitsTwice: boolean) => {
      if (fitsTwice) vi.spyOn(SavedDocument.prototype, 'fitsTwice', 'get').mockReturnValue(true)
      const { ask } = await roomOver(copyOf(scene.storage), scene.db, scene.ana)
      const got: Answer[] = []
      for (const call of asked) got.push(await ask(call))
      vi.restoreAllMocks()
      return got
    }
    // What the document as it is takes is a bound, measured anew whenever it is loaded, as letting it go does.
    const unmeasured = (answer: Answer) => {
      const { size: _size, ...rest } = (answer.body.result ?? {}) as { size?: unknown }
      return { ...answer, body: { ...answer.body, ...(answer.body.result === undefined ? {} : { result: rest }) } }
    }
    const apart = (await answers(false)).map(unmeasured)
    const beside = (await answers(true)).map(unmeasured)
    expect(apart).toEqual(beside)
    expect(apart.map((answer) => answer.status)).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 400, 200, 200, 200, 400, 200, 200])
    expect(apart[8]!.body.consequences).toHaveLength(1)
    expect(apart[12]!.body.error).toMatch(/^There is no version 10000/)
    const now = apart[13]!.body.result as { records: { values: Record<string, unknown> }[] }
    expect(now.records.map((record) => record.values[scene.ids.title])).toEqual(['one, as it was', 'large', 'two'])
    expect(now.records[0]!.values[scene.ids.extra]).toBe('kept extra')
  })

  it('never holds its document and a version at once where the document does not fit twice, building the versions of one call in one document, one after another', async () => {
    const scene = await worked(true)
    const { room, ask } = await roomOver(copyOf(scene.storage, true), scene.db, scene.ana)
    const watched = watchCopies(room)
    for (const call of calls(scene)) {
      const held = new WeakRef(room.document)
      await ask(call)
      await settle()
      const reads = 'version' in call || ('changes' in call && call.changes.some((each) => 'version' in each))
      expect(room.document !== held.deref(), JSON.stringify(call)).toBe(reads)
      expect(watched.documents(), JSON.stringify(call)).toBe(reads && !JSON.stringify(call).includes('10000') ? 1 : 0)
    }
    expect(watched.overlaps).toEqual([])
  })

  it('builds a version beside its document, as before, where the document fits twice', async () => {
    const scene = await worked(false)
    const { room, ask } = await roomOver(copyOf(scene.storage, true), scene.db, scene.ana)
    const watched = watchCopies(room)
    const held = room.document
    expect((await ask({ call: 'records', query: { table: scene.ids.table }, version: scene.then })).status).toBe(200)
    expect(room.document).toBe(held)
    expect(watched.overlaps).toEqual([`version ${scene.then} built beside the room's document`])
  })

  it('reads the version before it loads its document when the call wakes it, loading its document once', async () => {
    const scene = await worked(true)
    const read = { call: 'records', query: { table: scene.ids.table }, version: scene.then }
    const restore = change([{ op: 'restore_record', version: scene.then, record: scene.two }])
    for (const call of [read, restore]) {
      const { ask: beside } = await roomOver(copyOf(scene.storage), scene.db, scene.ana)
      const expected = await beside(call)
      const watched = watchCopies()
      const { room, woke } = await roomOver(copyOf(scene.storage, true), scene.db, scene.ana, call)
      expect(woke, call.call).toEqual(expected)
      expect(watched.loads(), call.call).toBe(1)
      expect(watched.documents(), call.call).toBe(1)
      expect(watched.overlaps, call.call).toEqual([])
      expect(room.document.getMap('records').has(scene.two), call.call).toBe(call === restore)
      for (const each of putBack.splice(0)) each()
    }
  })

  it('keeps a change an open copy sends while the version is read, and applies it once the document is loaded again', async () => {
    const scene = await worked(true)
    const { room, ask, open, text } = await roomOver(copyOf(scene.storage), scene.db, scene.ana)
    const ana = await open()
    const ben = await open()
    await ana.type('before ')
    await ben.answer()
    let during: Promise<void> | null = null
    const history = History.prototype as unknown as { replay: (...args: unknown[]) => Promise<unknown> }
    const replay = history.replay
    vi.spyOn(history, 'replay').mockImplementation(function (this: History, ...args: unknown[]) {
      during ??= ben.type('during ')
      return replay.apply(this, args)
    })
    const held = room.document
    const answer = await ask(change([{ op: 'restore_record', version: scene.then, record: scene.two }]))
    expect(answer.status).toBe(200)
    expect(room.document).not.toBe(held)
    await during
    for (const copy of [ana, ben]) await copy.answer()
    expect(text()).toBe('before during ')
    expect(room.document.getMap('records').has(scene.two)).toBe(true)
    for (const copy of [ana, ben]) expect(copy.doc.getText('t').toString()).toBe('before during ')
    expect(ana.doc.getMap('records').has(scene.two)).toBe(true)
    await ana.type('after')
    await ben.answer()
    expect(ben.doc.getText('t').toString()).toBe('before during after')
  })

  it('loads its document again when the version cannot be built, and resets itself when its document cannot be loaded again', async () => {
    const scene = await worked(true)
    const { room, ctx, ask } = await roomOver(copyOf(scene.storage), scene.db, scene.ana)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const taken = vi.spyOn(History.prototype, 'taken').mockRejectedValueOnce(new Error('storage failed'))
    expect((await ask(change([{ op: 'restore_record', version: scene.then, record: scene.two }]))).status).toBe(500)
    expect(taken).toHaveBeenCalled()
    expect(ctx.abort).not.toHaveBeenCalled()
    expect(room.document.getMap('records').size).toBe(2)
    expect((await ask(change([{ op: 'restore_record', version: scene.then, record: scene.two }]))).status).toBe(200)

    vi.spyOn(SavedDocument.prototype, 'load').mockRejectedValueOnce(new Error('storage failed'))
    expect((await ask({ call: 'records', query: { table: scene.ids.table }, version: scene.then })).status).toBe(500)
    expect(ctx.abort).toHaveBeenCalled()
  })

  it('answers the version as it was when asked, though the load after it folds that version away, and a later call as a load leaves it', async () => {
    const scene = await worked(true)
    const storage = copyOf(scene.storage)
    const { room, ask } = await roomOver(storage, scene.db, scene.ana)
    const call = { call: 'records', query: { table: scene.ids.table }, version: scene.then }
    const expected = await ask(call)
    // A fold through the version after it, left to the next load, as a thinning leaves one.
    const history = (room as unknown as { history: { meta: Record<string, unknown>; oldest: number } }).history
    history.meta = { ...history.meta, folding: scene.then + 1, foldAsked: Date.now(), foldRoom: history.meta.baseBytes }
    await storage.put({ 'history:meta': history.meta })
    expect(await ask(call)).toEqual(expected)
    expect(history.oldest).toBe(scene.then + 1)
    expect((await ask(call)).body.error).toMatch(/^There is no version/)
  })
})
