// A workerd process running the measured room (room-in-workerd.ts), and what can be read of it from outside: its
// isolate's heap over the inspector, and the process's memory from the kernel.
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { writeFrames } from './frames'
import type { Knobs } from './room-seams'

export const mb = (bytes: number) => Math.round((bytes / 1048576) * 10) / 10
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** What the inspector says of the isolate's heap, in bytes: used, committed, and array buffers' backing stores. */
export interface HeapUsage { usedSize: number; totalSize: number; backingStorageSize: number }

export interface Answer { ms: number; status: number; answer: unknown }

export interface Workerd {
  port: number
  call(pathname: string, options?: { room?: string; method?: string; body?: Uint8Array | string; json?: unknown }): Promise<Answer>
  put(room: string, data: Map<string, unknown>): Promise<void>
  knobs(values: Partial<Knobs>): Promise<unknown>
  /** The heap now, after collections asked for over the inspector and awaited; null without the inspector. */
  settled(): Promise<HeapUsage | null>
  /** The heap now, no collection asked for. */
  usage(): Promise<HeapUsage | null>
  /** The process from the kernel: resident memory, and its high-water mark since `clearPeak`. Null where /proc is not. */
  process(): { rssMB: number; peakMB: number } | null
  clearPeak(): void
  /** Set once workerd has stopped of itself, as it does when its isolate runs out of heap. */
  exited(): { code: number | null; signal: string | null } | null
  stop(): Promise<void>
}

export interface Setup {
  /** workerd's binary, its config's compatibility date and flags. */
  binary: string
  compatibilityDate: string
  compatibilityFlags: string[]
  /** The bundled room-in-workerd module. */
  module: string
  /** A folder of this run's own, for its config and the room's storage. */
  dir: string
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })
}

function config(setup: Setup, port: number, v8Flags: string[]): string {
  const quote = (text: string) => JSON.stringify(text)
  return `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "main", worker = .measured), (name = "disk", disk = (path = ${quote(path.join(setup.dir, 'storage'))}, writable = true))],
  sockets = [(name = "http", address = ${quote(`127.0.0.1:${port}`)}, http = (), service = "main")],
  v8Flags = [${v8Flags.map(quote).join(', ')}]
);
const measured :Workerd.Worker = (
  modules = [(name = "worker.mjs", esModule = embed ${quote(path.relative(setup.dir, setup.module))})],
  compatibilityDate = ${quote(setup.compatibilityDate)},
  compatibilityFlags = [${setup.compatibilityFlags.map(quote).join(', ')}],
  bindings = [(name = "Room", durableObjectNamespace = "MeasuredRoom"), (name = "APP_URL", text = "http://localhost:8787"), (name = "MAIL_FROM", text = "noreply@example.com"), (name = "ANDROID_PACKAGE", text = ""), (name = "ANDROID_FINGERPRINTS", text = "")],
  durableObjectNamespaces = [(className = "MeasuredRoom", uniqueKey = "measured-room", enableSql = true, preventEviction = true)],
  durableObjectStorage = (localDisk = "disk"),
);
`
}

type Socket = {
  binaryType: string
  onopen: (() => void) | null
  onerror: ((event: { message?: string }) => void) | null
  onclose: ((event: { code: number; reason: string }) => void) | null
  onmessage: ((event: { data: string | ArrayBuffer }) => void) | null
  send(data: string | Uint8Array): void
  close(): void
}
export const openSocket = (url: string): Socket => new (globalThis as unknown as { WebSocket: new (url: string) => Socket }).WebSocket(url)

/** Start workerd with the measured room. `inspect` attaches the inspector; `v8Flags` go to V8 as they are. */
export async function startWorkerd(setup: Setup, { inspect, v8Flags = [] }: { inspect: boolean; v8Flags?: string[] }): Promise<Workerd> {
  fs.rmSync(setup.dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(setup.dir, 'storage'), { recursive: true })
  const port = await freePort()
  const inspectPort = await freePort()
  const file = path.join(setup.dir, 'room.capnp')
  fs.writeFileSync(file, config(setup, port, v8Flags))
  const log = fs.openSync(path.join(setup.dir, 'workerd.log'), 'w')
  const args = ['serve', file, ...(inspect ? [`--inspector-addr=127.0.0.1:${inspectPort}`] : [])]
  const child: ChildProcess = spawn(setup.binary, args, { stdio: ['ignore', log, log] })
  fs.closeSync(log)
  let exited: { code: number | null; signal: string | null } | null = null
  const gone = new Promise<void>((resolve) => child.on('exit', (code, signal) => { exited = { code, signal }; resolve() }))
  running.add(child)
  void gone.then(() => running.delete(child))
  const base = `http://127.0.0.1:${port}`

  const stop = async () => {
    try { socket?.close() } catch {}
    if (!exited) child.kill('SIGKILL')
    await gone
  }
  for (let i = 0; ; i++) {
    try {
      await fetch(`${base}/`)
      break
    } catch {
      if (i > 200 || exited) {
        await stop()
        throw new Error(`workerd did not start: ${fs.readFileSync(path.join(setup.dir, 'workerd.log'), 'utf8').slice(0, 400)}`)
      }
      await sleep(50)
    }
  }

  let socket: Socket | null = null
  let cdp: (method: string, params?: object) => Promise<{ result?: HeapUsage }> = async () => ({})
  if (inspect) {
    const opened = openSocket(`ws://127.0.0.1:${inspectPort}/main`)
    await new Promise<void>((resolve, reject) => {
      opened.onopen = resolve
      opened.onerror = (event) => reject(new Error(`inspector: ${event.message ?? 'no connection'}`))
    })
    socket = opened
    let next = 0
    const waiting = new Map<number, (message: { result?: HeapUsage }) => void>()
    opened.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: HeapUsage }
      if (message.id !== undefined) {
        waiting.get(message.id)?.(message)
        waiting.delete(message.id)
      }
    }
    cdp = (method, params = {}) =>
      new Promise((resolve) => {
        const id = ++next
        waiting.set(id, resolve)
        opened.send(JSON.stringify({ id, method, params }))
      })
    await cdp('Runtime.enable')
    await cdp('HeapProfiler.enable')
  }

  const usage = async (collect: boolean): Promise<HeapUsage | null> => {
    if (!inspect) return null
    if (collect) {
      // The inspector carries out a collection the next time the isolate is entered, which a request to the Worker
      // makes happen; its answer is awaited before the heap is read, or the heap read is the one before it.
      const done = cdp('HeapProfiler.collectGarbage')
      await fetch(`${base}/`).catch(() => {})
      await Promise.race([done, sleep(5000)])
    }
    return (await cdp('Runtime.getHeapUsage')).result ?? null
  }
  const settled = async () => {
    if (!inspect) return null
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 2; i++) {
        await usage(true)
        await sleep(100)
      }
      await fetch(`${base}/`)
      await sleep(100)
    }
    for (let i = 0; i < 2; i++) {
      await usage(true)
      await sleep(100)
    }
    return usage(true)
  }

  const call: Workerd['call'] = async (pathname, { room, method = 'GET', body, json } = {}) => {
    const url = new URL(base + pathname)
    if (room) url.searchParams.set('room', room)
    const began = performance.now()
    const res = await fetch(url, {
      method,
      body: json !== undefined ? JSON.stringify(json) : body,
      headers: json !== undefined ? { 'content-type': 'application/json' } : {},
    })
    const text = await res.text()
    let answer: unknown
    try {
      answer = text === '' ? null : JSON.parse(text)
    } catch {
      answer = text.slice(0, 300)
    }
    return { ms: Math.round(performance.now() - began), status: res.status, answer }
  }

  const statusOf = () => {
    try {
      return fs.readFileSync(`/proc/${child.pid}/status`, 'utf8')
    } catch {
      return null
    }
  }

  return {
    port,
    call,
    async put(room, data) {
      for (const body of writeFrames(data, 2 * 1048576)) {
        const answer = await call('/__put', { room, method: 'POST', body })
        if (answer.status !== 200) throw new Error(`the store was not put: ${JSON.stringify(answer).slice(0, 300)}`)
      }
    },
    async knobs(values) {
      const query = new URLSearchParams(Object.entries(values).map(([key, value]) => [key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value)]))
      return (await call(`/__knobs?${query}`)).answer
    },
    settled,
    usage: () => usage(false),
    process() {
      const text = statusOf()
      if (!text) return null
      const kb = (name: string) => Number(text.match(new RegExp(`${name}:\\s+(\\d+) kB`))?.[1] ?? 0)
      return { rssMB: mb(kb('VmRSS') * 1024), peakMB: mb(kb('VmHWM') * 1024) }
    },
    clearPeak() {
      try {
        fs.writeFileSync(`/proc/${child.pid}/clear_refs`, '5')
      } catch {
        // Where the kernel offers no reset, the peak is the process's whole life.
      }
    },
    exited: () => exited,
    stop,
  }
}

/** Every workerd this process started and has not stopped. */
const running = new Set<ChildProcess>()

/** Stop every workerd this process started when it exits or is stopped. */
export function stopWorkerdOnExit(): void {
  const stopAll = () => {
    for (const child of running) child.kill('SIGKILL')
  }
  process.on('exit', stopAll)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      stopAll()
      process.exit(signal === 'SIGINT' ? 130 : 143)
    })
  }
}
