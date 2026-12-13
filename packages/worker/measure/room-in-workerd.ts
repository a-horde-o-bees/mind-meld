// The Worker module workerd runs for a measurement: the app's own Room as a Durable Object with SQLite-backed storage
// on disk, with the Worker's entry module bundled beside it so the isolate holds the code it holds in production.
// Paths under /__ are the measurement's own; every other request reaches the room as the Worker sends it one.
import { Room, ACCESS_HEADERS, USER_HEADERS } from '../src/room'
import worker from '../src/index'
import { SNAPSHOT_COUNT_KEY, SNAPSHOT_THROUGH_KEY } from '../src/snapshot'
import { measuredEnv, newKnobs, offsetClock, readRoom, settled, type Knobs } from './room-seams'
import { readFrames } from './frames'

const knobs: Knobs = newKnobs()
offsetClock(knobs)

export class MeasuredRoom extends Room {
  constructor(ctx: DurableObjectState, env: object) {
    super(ctx, measuredEnv(env, knobs) as never)
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    switch (url.pathname) {
      case '/__put': {
        const entries = readFrames(new Uint8Array(await request.arrayBuffer()))
        for (let start = 0; start < entries.length; start += 100) await this.ctx.storage.put(Object.fromEntries(entries.slice(start, start + 100)))
        return Response.json({ keys: entries.length })
      }
      case '/__sleep':
        // As a room is evicted: the object stops, everything it held in memory goes, and the next request wakes a new one from storage.
        this.ctx.abort('the measurement puts the room to sleep')
        return new Response(null, { status: 204 })
      case '/__fail-history-writes': {
        // Seam: storage that refuses writes. The next `count` writes that include a history entry fail, as a storage
        // that refuses a write fails them; the room's history and saved document hold this storage object, so its
        // method is replaced on the object itself.
        let left = Number(url.searchParams.get('count'))
        const storage = this.ctx.storage as unknown as { put: (...args: unknown[]) => Promise<void> }
        const put = storage.put.bind(storage)
        const failing = (...args: unknown[]) => {
          const keys = typeof args[0] === 'string' ? [args[0]] : Object.keys(args[0] as object)
          if (left > 0 && keys.some((key) => key.startsWith('history:entry:'))) {
            left--
            return Promise.reject(new Error('the measurement refused this write'))
          }
          return put(...args)
        }
        Object.defineProperty(this.ctx.storage, 'put', { value: failing, configurable: true })
        return Response.json({ ok: true })
      }
      case '/__state': {
        // Read without loading the document.
        const stored = {
          chunks: (await this.ctx.storage.get<number>(SNAPSHOT_COUNT_KEY)) ?? null,
          through: (await this.ctx.storage.get<number>(SNAPSHOT_THROUGH_KEY)) ?? null,
          dayRecords: (await this.ctx.storage.list({ prefix: 'history:day:' })).size,
        }
        const state = readRoom(this)
        if (!state.loaded) return Response.json({ loaded: false, stored })
        const { document, ...rest } = state
        return Response.json({ ...rest, stored, records: document.getMap('records').size })
      }
      case '/__settle': {
        // Answers once the room has stored a change past revision `rev` and has nothing left to do for it.
        const past = Number(url.searchParams.get('rev') ?? -1)
        const until = Date.now() + 120_000
        while (!settled(readRoom(this), past)) {
          if (Date.now() > until) return Response.json({ settled: false, ...readRoom(this), document: undefined }, { status: 504 })
          await new Promise((resolve) => setTimeout(resolve, 1))
        }
        const state = readRoom(this)
        return Response.json({ head: state.head, bytes: state.bytes, revision: state.revision })
      }
    }
    return super.fetch(request)
  }
}

export default {
  async fetch(request: Request, env: { Room: DurableObjectNamespace }): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/__knobs') {
      if (url.searchParams.has('offset')) knobs.offset = Number(url.searchParams.get('offset'))
      if (url.searchParams.has('days')) knobs.days = Number(url.searchParams.get('days'))
      if (url.searchParams.has('over')) knobs.over = url.searchParams.get('over') === '1'
      return Response.json({ ...knobs, now: Date.now(), worker: typeof worker.fetch })
    }
    const room = url.searchParams.get('room')
    if (!room) return new Response(null, { status: 204 })
    // As the Worker sends a request on once it has decided who is asking: the room is told the user and their role.
    const headers = new Headers(request.headers)
    headers.set('x-partykit-room', room)
    headers.set(USER_HEADERS.id, 'measured')
    headers.set(USER_HEADERS.email, 'measured@example.com')
    headers.set(USER_HEADERS.name, 'Measured')
    headers.set(ACCESS_HEADERS.role, 'editor')
    url.searchParams.delete('room')
    const stub = env.Room.get(env.Room.idFromName(room))
    return stub.fetch(new Request(`https://room.internal${url.pathname}${url.search}`, { method: request.method, headers, body: request.body }))
  },
}
