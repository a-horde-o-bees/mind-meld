// The app's Room in Node, over storage held in memory, for what workerd's inspector cannot show: the heap and the
// array buffers at every storage call, the moments a room awaits inside a load, a save, a replay or a discard.
//
// Node's heap for the same document is about 1.9 times workerd's, so its figures are never set beside workerd's;
// what is read here is the buffers, and Node's own heap only against Node's.
import * as Y from 'yjs'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import * as syncProtocol from 'y-protocols/sync'
import { AGENT_PATH, ACCESS_HEADERS, COLLECTIONS_PATH, DISCARD_PATH, Room, USER_HEADERS } from '../src/room'
import { measuredEnv, newKnobs, offsetClock, readRoom, type Knobs } from './room-seams'
import { DAY, firstTable, pastPoints, type Store } from './stores'
import { mb } from './workerd'
import { syncMessage, STEP_1 } from '../test/room-harness'

export const NODE_SCENARIOS = ['wake', 'daywake', 'sync', 'all', 'middle', 'read'] as const
export type NodeScenario = (typeof NODE_SCENARIOS)[number]
/** measure: a collection forced before each reading, so it reads what is live; natural: none forced, what had gathered; plain: nothing read. */
export type NodeMode = 'measure' | 'natural' | 'plain'

export interface NodeResult {
  store: string
  scenario: NodeScenario
  mode: NodeMode
  ms: number
  /** Above the process with the store loaded and nothing else, MB. */
  restingHeapMB?: number
  wake?: { heapMB: number; buffersMB: number }
  step?: { heapMB: number; buffersMB: number }
  samples?: number
}

function bufferBytes(value: unknown): number {
  if (value instanceof ArrayBuffer) return value.byteLength
  if (ArrayBuffer.isView(value)) return value.byteLength
  const inline = (value as { inline?: unknown } | null)?.inline
  return inline instanceof ArrayBuffer ? inline.byteLength : 0
}

/**
 * A Durable Object's storage over a map, as the room calls it, with a hook at every call. The map holds in this
 * process what a Durable Object keeps on disk, so it counts the bytes of buffers it holds, for a reading to leave out.
 */
function storage(data: Map<string, unknown>, onCall: () => void) {
  let held = 0
  for (const value of data.values()) held += bufferBytes(value)
  const copy = <T>(value: T): T => structuredClone(value)
  const put = (key: string, value: unknown) => {
    held += bufferBytes(value) - bufferBytes(data.get(key))
    data.set(key, copy(value))
  }
  const remove = (key: string) => {
    held -= bufferBytes(data.get(key))
    return data.delete(key)
  }
  return {
    held: () => held,
    async get(keys: string | string[]) {
      onCall()
      const got = typeof keys === 'string' ? copy(data.get(keys)) : new Map(keys.filter((key) => data.has(key)).map((key) => [key, copy(data.get(key))]))
      onCall()
      return got
    },
    async put(entries: string | Record<string, unknown>, value?: unknown) {
      onCall()
      if (typeof entries === 'string') put(entries, value)
      else for (const [key, each] of Object.entries(entries)) put(key, each)
      onCall()
    },
    async delete(keys: string | string[]) {
      if (typeof keys === 'string') return remove(keys)
      return keys.filter(remove).length
    },
    async deleteAll() {
      for (const key of [...data.keys()]) remove(key)
    },
    async list(options: { prefix: string; start?: string; end?: string; reverse?: boolean; limit?: number }) {
      onCall()
      let keys = [...data.keys()].filter((key) => key.startsWith(options.prefix) && (!options.start || key >= options.start) && (!options.end || key < options.end)).sort()
      if (options.reverse) keys.reverse()
      if (options.limit) keys = keys.slice(0, options.limit)
      const got = new Map(keys.map((key) => [key, copy(data.get(key))]))
      onCall()
      return got
    },
  }
}

export async function runInNode(store: Store, name: string, scenario: NodeScenario, mode: NodeMode): Promise<NodeResult> {
  if (mode !== 'plain' && !(globalThis as { gc?: unknown }).gc) throw new Error('run Node with --expose-gc')
  const knobs = newKnobs()
  knobs.offset = store.info.now + 60_000 - Date.now()
  const restoreClock = offsetClock(knobs)
  try {
    return await measure(store, name, scenario, mode, knobs)
  } finally {
    restoreClock()
  }
}

async function measure(store: Store, name: string, scenario: NodeScenario, mode: NodeMode, knobs: Knobs): Promise<NodeResult> {
  const collect = (globalThis as { gc?: () => void }).gc
  const { mid, middle } = pastPoints(store)

  let peakHeap = 0, peakBuffers = 0, samples = 0
  let base = { heap: 0, buffers: 0 }
  const reading = () => {
    const memory = process.memoryUsage()
    return { heap: memory.heapUsed, buffers: memory.arrayBuffers - kept.held() }
  }
  const sample = () => {
    if (mode === 'plain') return
    if (mode === 'measure') {
      collect!()
      collect!()
    }
    const now = reading()
    samples++
    peakHeap = Math.max(peakHeap, now.heap - base.heap)
    peakBuffers = Math.max(peakBuffers, now.buffers - base.buffers)
  }
  const kept = storage(store.data, sample)
  const settle = () => {
    collect!()
    collect!()
    return reading()
  }
  if (mode !== 'plain') base = settle()

  // Seam: a Durable Object's state, as the room's own tests make one.
  const newRoom = () => new Room({ id: { name: 'document_a' }, storage: kept, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => [], waitUntil: () => {}, abort: () => {} } as never, measuredEnv({}, knobs) as never)
  const request = (room: Room, path: string, init: { method: string; json?: unknown }) =>
    room.fetch(
      new Request(`https://room.internal${path}`, {
        method: init.method,
        headers: { [USER_HEADERS.id]: 'measured', [USER_HEADERS.email]: 'measured@example.com', [ACCESS_HEADERS.role]: 'editor', 'content-type': 'application/json' },
        body: init.json === undefined ? undefined : JSON.stringify(init.json),
      }),
    )
  const ok = async (response: Promise<Response>) => {
    const answered = await response
    if (answered.status >= 400) throw new Error(`answered ${answered.status}: ${(await answered.text()).slice(0, 200)}`)
    return answered.status === 204 ? null : ((await answered.json()) as Record<string, unknown>)
  }

  const out: NodeResult = { store: name, scenario, mode, ms: 0 }
  const began = performance.now()
  let room: Room | null = newRoom()
  await ok(request(room, COLLECTIONS_PATH, { method: 'POST' }))
  if (mode !== 'plain') {
    const rest = settle()
    out.restingHeapMB = mb(rest.heap - base.heap)
    out.wake = { heapMB: mb(peakHeap), buffersMB: mb(peakBuffers) }
    peakHeap = peakBuffers = 0
  }
  const doc = readRoom(room).document
  const recordIds = [...doc.getMap('records').keys()]
  switch (scenario) {
    case 'wake':
      break
    case 'daywake': {
      const id = recordIds[0]!
      await ok(request(room, AGENT_PATH, { method: 'POST', json: { call: 'change', changes: [{ op: 'delete_record', record: id }], people: {}, confirm: true } }))
      // A sleep: the next room is a new object over the same storage.
      room = null
      knobs.offset += DAY
      room = newRoom()
      await ok(request(room, COLLECTIONS_PATH, { method: 'POST' }))
      break
    }
    case 'sync': {
      // A copy holding nothing asks for everything, and the room answers as y-partyserver has it answer.
      const decoder = decoding.createDecoder(syncMessage(STEP_1, Y.encodeStateVector(new Y.Doc())))
      decoding.readVarUint(decoder)
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      syncProtocol.readSyncMessage(decoder, encoder, readRoom(room).document, null)
      sample()
      const reply = encoding.toUint8Array(encoder)
      sample()
      if (reply.byteLength < 10) throw new Error('the sync reply is empty')
      break
    }
    case 'all':
    case 'middle': {
      const before = scenario === 'all' ? store.info.now + 10 * DAY : middle
      for (let round = 0; round < 40; round++) {
        const answer = await ok(request(room, DISCARD_PATH, { method: 'POST', json: { before } }))
        if (!answer?.underway) break
      }
      break
    }
    case 'read': {
      const table = firstTable(doc)
      await ok(request(room, AGENT_PATH, { method: 'POST', json: { call: 'records', query: { table, limit: 50 }, version: mid } }))
      break
    }
  }
  out.ms = Math.round(performance.now() - began)
  if (mode !== 'plain') {
    out.step = { heapMB: mb(peakHeap), buffersMB: mb(peakBuffers) }
    out.samples = samples
  }
  return out
}
