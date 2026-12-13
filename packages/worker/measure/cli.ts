// What a room needs of memory to hold a large document, measured: `npm run measure -w @mind-meld/worker -- --help`.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DOCUMENT_BACKSTOP, DOCUMENT_LIMIT } from '@mind-meld/document/collab/fullness'
import { minHeap, type MinHeap } from './bisect'
import { NODE_SCENARIOS, runInNode, type NodeMode, type NodeResult, type NodeScenario } from './node-room'
import { runScenario, type Scenario } from './scenarios'
import { buildStore, MB, readStore, SHAPES, storeName, writeStore, type Shape, type Store } from './stores'
import { OPERATIONS, SECOND_COPIES, tables, type Result } from './tables'
import { stopWorkerdOnExit, type Setup } from './workerd'

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLI = fileURLToPath(import.meta.url)
/** Set by start.mjs, which bundled this. */
const builder = process.env.MEASURE_BUILDER ?? 'unknown'

const WHAT = ['wake', 'operations', 'second-copies', 'two-rooms', 'growth', 'buffers', 'times'] as const
type What = (typeof WHAT)[number]

const QUICK = { shapes: ['records'] as Shape[], sizes: ['2'], what: ['wake', 'operations', 'second-copies', 'two-rooms', 'times'] as What[] }
const FULL = { shapes: [...SHAPES], sizes: ['2', '5', '8', '9.85', '12.15'], what: [...WHAT] }

const HELP = `Measure what a room needs of memory and time to hold a large document, in workerd.

  npm run measure -w @mind-meld/worker -- [options]

  --shapes records,churned,text   documents of many records, of records edited and deleted, of long text
  --sizes 2,5,limit,backstop      MiB the document encodes to; limit and backstop are just under DOCUMENT_LIMIT
                                  and just past DOCUMENT_BACKSTOP as the code sets them now
  --what ${WHAT.join(',')}
  --operations daywake,mendwake   only these of operations and second-copies: ${[...OPERATIONS, ...SECOND_COPIES].map(([key]) => key).join(',')}
  --full                          every shape at 2, 5, 8, 9.85 and 12.15 MiB, everything
  --lanes N                       runs at once, other than times (default 3)
  --rebuild                       build the stores again even if built by the same code
  --plan                          say what would run and how long it may take, and stop

With no options: ${QUICK.shapes.join(',')} at ${QUICK.sizes.join(',')} MiB, ${QUICK.what.join(', ')}.
Stores and results go to packages/worker/measure/out/, which git ignores.`

function option(name: string): string | null {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? (process.argv[at + 1] ?? '') : null
}
const flag = (name: string) => process.argv.includes(`--${name}`)

/** A size as asked: MiB, or `limit` and `backstop` read from the code. */
function sizeOf(asked: string): string {
  if (asked === 'limit') return String(Math.round((DOCUMENT_LIMIT / MB - 0.15) * 100) / 100)
  if (asked === 'backstop') return String(Math.round((DOCUMENT_BACKSTOP / MB + 0.15) * 100) / 100)
  if (!(Number(asked) > 0)) throw new Error(`not a size: ${asked}`)
  return asked
}

// ---------- the parts that run in a process of their own ----------
async function buildOne(shape: Shape, size: string, file: string): Promise<void> {
  const store = await buildStore(shape, size)
  writeStore(file, store, builder)
  console.log(JSON.stringify(store.info))
}

async function nodeOne(file: string, name: string, scenario: NodeScenario, mode: NodeMode): Promise<void> {
  const store = readStore(file, builder)
  if (!store) throw new Error(`no store at ${file} built by this code`)
  console.log(JSON.stringify(await runInNode(store, name, scenario, mode)))
}

/** Run this bundle again as a process of its own; answers its last line of output, or null if it failed. */
function child(nodeFlags: string[], args: string[], timeoutMs: number): Promise<{ line: string | null; error: string }> {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [...nodeFlags, CLI, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (chunk) => (stdout += chunk))
    proc.stderr.on('data', (chunk) => (stderr += chunk))
    const timer = setTimeout(() => proc.kill('SIGKILL'), timeoutMs)
    proc.on('exit', (code) => {
      clearTimeout(timer)
      const line = stdout.trim().split('\n').pop() ?? ''
      resolve({ line: code === 0 && line.startsWith('{') ? line : null, error: stderr.slice(-600) })
    })
  })
}

// ---------- a run ----------
interface Plan {
  stores: { shape: Shape; size: string; name: string }[]
  what: Set<What>
  operations: number
  secondCopies: number
}

/**
 * Seconds a part may take, fitted to runs of records at 2 and 5 MiB on a 4-core machine, three lanes at once: a
 * fixed start and a part for each MiB. Churned and text stores take longer to build.
 */
const COST = {
  build: (m: number, shape: Shape) => (3 + 11 * m + m * m) * (shape === 'churned' ? 2.5 : shape === 'text' ? 1.6 : 1),
  /** One workerd run of a short scenario, as a bisection makes eight to ten of. */
  run: (m: number) => 1 + 0.6 * m,
  /** One run with the inspector, which collects again and again before it reads. */
  inspected: (m: number) => 5 + m,
  /** One run of the room in Node. */
  node: (m: number) => 1 + m,
}

function estimate(plan: Plan, built: Set<string>, lanes: number): number {
  let parallel = 0
  let serial = 0
  const builds: Record<string, number> = {}
  for (const { shape, size, name } of plan.stores) {
    const m = Number(size)
    if (!built.has(name)) builds[shape] = (builds[shape] ?? 0) + COST.build(m, shape)
    const runs = (n: number) => n * COST.run(m)
    if (plan.what.has('wake')) parallel += runs(8) + COST.inspected(m)
    // An operation that needs no more than the wake is one run; one that needs a few MB more, about four.
    if (plan.what.has('operations')) parallel += runs(plan.operations * 3)
    if (plan.what.has('second-copies')) parallel += runs(plan.secondCopies * 10)
    if (plan.what.has('two-rooms')) parallel += runs(21) * 1.5 + COST.inspected(m) * 1.5
    if (plan.what.has('growth')) parallel += COST.inspected(m) * 6 * 3
    if (plan.what.has('buffers')) parallel += COST.node(m) * (10 + 3 * 9)
    if (plan.what.has('times')) serial += runs(16)
  }
  return Math.max(0, ...Object.values(builds)) + parallel / lanes + serial
}

async function orchestrate(): Promise<void> {
  if (flag('help')) {
    console.log(HELP)
    return
  }
  const full = flag('full')
  const shapes = (option('shapes')?.split(',') ?? (full ? FULL.shapes : QUICK.shapes)) as Shape[]
  for (const shape of shapes) if (!SHAPES.includes(shape)) throw new Error(`no shape ${shape}: ${SHAPES.join(', ')}`)
  const sizes = (option('sizes')?.split(',') ?? (full ? FULL.sizes : QUICK.sizes)).map(sizeOf)
  const what = new Set((option('what')?.split(',') ?? (full ? FULL.what : QUICK.what)) as What[])
  for (const each of what) if (!WHAT.includes(each)) throw new Error(`nothing called ${each} to measure: ${WHAT.join(', ')}`)
  const only = option('operations')?.split(',') ?? null
  for (const each of only ?? []) if (![...OPERATIONS, ...SECOND_COPIES].some(([key]) => key === each)) throw new Error(`no operation ${each}`)
  const operations = OPERATIONS.map(([key]) => key).filter((key) => key !== 'wake' && (!only || only.includes(key)))
  const secondCopies = SECOND_COPIES.map(([key]) => key).filter((key) => !only || only.includes(key))
  const lanes = Math.max(1, Number(option('lanes') ?? 3))
  const plan: Plan = { stores: shapes.flatMap((shape) => sizes.map((size) => ({ shape, size, name: storeName(shape, size) }))), what, operations: operations.length, secondCopies: secondCopies.length }

  const storeFile = (name: string) => path.join(OUT, 'stores', `${name}.bin`)
  const built = new Set(flag('rebuild') ? [] : plan.stores.filter(({ name }) => readStore(storeFile(name), builder) !== null).map(({ name }) => name))
  const seconds = estimate(plan, built, lanes)
  console.error(`Measuring ${plan.stores.map(({ name }) => name).join(', ')}: ${[...what].join(', ')}, ${lanes} at once.`)
  console.error(`Stores already built by this code: ${built.size ? [...built].join(', ') : 'none'}. This may take about ${Math.ceil(seconds / 60)} min.`)
  if (flag('plan')) return

  const repo = path.resolve(OUT, '../../../..')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  let commit = 'unknown (not a git checkout)'
  try {
    commit = `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '--', 'packages').length ? ' with uncommitted changes' : ''}`
  } catch {
    // A copy of the tree without its history measures the same; it only cannot say which commit it is.
  }
  const binary = process.env.MEASURE_WORKERD!
  // Wrangler warns of the proxy environment as it loads; only its config reader is used.
  process.env.WRANGLER_LOG ??= 'error'
  const wrangler = (await import('wrangler')) as unknown as { experimental_readRawConfig(args: { config: string }): { rawConfig: { compatibility_date?: string; compatibility_flags?: string[] } } }
  const { rawConfig } = wrangler.experimental_readRawConfig({ config: path.join(repo, 'packages/worker/wrangler.jsonc') })
  const workerdVersion = execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim()
  const setupFor = (lane: string): Setup => ({
    binary,
    compatibilityDate: rawConfig.compatibility_date!,
    compatibilityFlags: rawConfig.compatibility_flags ?? [],
    module: path.join(OUT, 'dist', 'room-in-workerd.mjs'),
    dir: path.join(OUT, 'workerd', lane),
  })

  const runDir = path.join(OUT, 'runs', new Date().toISOString().replace(/[:.]/g, '-'))
  fs.mkdirSync(runDir, { recursive: true })
  const resultsFile = path.join(runDir, 'results.jsonl')
  const results: Result[] = []
  const keep = (result: Result) => {
    results.push(result)
    fs.appendFileSync(resultsFile, `${JSON.stringify(result)}\n`)
  }
  const began = Date.now()
  const say = (line: string) => console.error(`[${Math.round((Date.now() - began) / 1000)} s] ${line}`)

  // Stores: one lane a shape, each in a process of its own with room to build in.
  await Promise.all(
    shapes.map(async (shape) => {
      for (const { size, name } of plan.stores.filter((each) => each.shape === shape)) {
        if (built.has(name)) continue
        say(`building ${name}`)
        const done = await child(['--max-old-space-size=4096'], ['build', shape, size, storeFile(name)], 3 * 3_600_000)
        if (!done.line) throw new Error(`${name} was not built: ${done.error}`)
      }
    }),
  )
  const cache = new Map<string, Store>()
  const load = (name: string): Store => {
    let store = cache.get(name)
    if (!store) {
      store = readStore(storeFile(name), builder)!
      if (cache.size >= 4) cache.delete(cache.keys().next().value!)
      cache.set(name, store)
    }
    return store
  }
  for (const { name } of plan.stores) keep({ kind: 'store', info: load(name).info })

  // Everything but the times, `lanes` at once, each lane with a workerd folder of its own.
  type Job = (setup: Setup) => Promise<void>
  const inLanes = async (jobs: Job[]) => {
    let next = 0
    await Promise.all(Array.from({ length: lanes }, async (_, lane) => {
      while (next < jobs.length) await jobs[next++]!(setupFor(`lane-${lane + 1}`))
    }))
  }
  const bisected = new Map<string, MinHeap>()
  const bisect = (name: string, scenario: Scenario, rooms = 1) =>
    async (setup: Setup) => {
      const floor = scenario === 'wake' ? null : (bisected.get(`${name}|wake|${rooms}`)?.minHeapMB ?? null)
      const result = await minHeap(setup, load(name), name, scenario, { rooms, floor })
      bisected.set(`${name}|${scenario}|${rooms}`, result)
      keep({ kind: 'minheap', result })
      say(`${name} ${scenario}${rooms === 2 ? ' (two rooms)' : ''}: ${result.error ? `not measured: ${result.error}` : `smallest heap ${result.minHeapMB ?? `over ${result.over}`} MB`} in ${result.runs} runs`)
    }
  const inspect = (name: string, scenario: Scenario, rooms = 1) =>
    async (setup: Setup) => {
      const result = await runScenario(setup, load(name), name, scenario, { rooms, inspect: true })
      keep({ kind: 'inspected', result })
      say(`${name} ${scenario}${rooms === 2 ? ' (two rooms)' : ''} with the inspector${result.failed ? `: failed at ${result.failed.at}: ${result.failed.error}` : ''}`)
    }
  const inNode = (name: string, scenario: NodeScenario, mode: NodeMode) =>
    async () => {
      const done = await child(mode === 'plain' ? [] : ['--expose-gc', '--max-old-space-size=4096'], ['node-room', storeFile(name), name, scenario, mode], 3_600_000)
      if (!done.line) say(`${name} ${scenario} in Node (${mode}) failed: ${done.error}`)
      else keep({ kind: 'node', result: JSON.parse(done.line) as NodeResult })
    }
  const nodeMinHeap = (name: string, scenario: NodeScenario) =>
    async () => {
      const passes = async (cap: number) => (await child([`--max-old-space-size=${cap}`, '--max-semi-space-size=1'], ['node-room', storeFile(name), name, scenario, 'plain'], 3_600_000)).line !== null
      let lo = 16
      let hi = 400
      // Any failure counts as one for want of heap here, so the top of the range must pass or nothing is said.
      const found = await passes(hi)
      while (found && hi - lo > 2) {
        const mid = Math.floor((lo + hi) / 2)
        if (await passes(mid)) hi = mid
        else lo = mid
      }
      keep({ kind: 'nodeMinHeap', store: name, scenario, minHeapMB: found ? hi : null })
      say(`${name} ${scenario} in Node: ${found ? `smallest heap ${hi} MB` : `did not complete at ${hi} MB`}`)
    }

  const first: Job[] = []
  const then: Job[] = []
  for (const { shape, name } of plan.stores) {
    if (what.has('wake')) first.push(bisect(name, 'wake'), inspect(name, 'wake'))
    if (what.has('two-rooms')) first.push(bisect(name, 'wake', 2), inspect(name, 'wake', 2))
    if (what.has('operations')) for (const scenario of operations) then.push(bisect(name, scenario))
    if (what.has('second-copies')) for (const scenario of secondCopies) then.push(bisect(name, scenario))
    if (what.has('two-rooms')) then.push(bisect(name, 'daywake', 2), bisect(name, 'mendwake', 2))
    if (what.has('growth')) for (const scenario of ['main', 'daywake', 'quietwake', 'all', 'middle', 'version'] as const) first.push(inspect(name, scenario))
    if (what.has('buffers')) {
      for (const scenario of NODE_SCENARIOS.filter((each) => each !== 'wake')) {
        first.push(inNode(name, scenario, 'natural'))
        // A churned store makes a storage call for each of its hundred thousand steps, too many to force collections at.
        if (shape !== 'churned') first.push(inNode(name, scenario, 'measure'))
      }
      for (const scenario of ['wake', 'daywake', 'read'] as const) first.push(nodeMinHeap(name, scenario))
    }
  }
  // The wakes' figures first: every other bisection starts from its store's.
  await inLanes(first)
  await inLanes(then)

  if (what.has('times')) {
    // One at a time with no inspector: a collection asked for over the inspector, or another workerd on the same
    // cores, inflates a time. So times are never read from the runs above.
    for (const { name } of plan.stores) {
      for (const scenario of ['main', 'dayclose', 'daywake', 'quietwake', 'all', 'middle', 'thin', 'version'] as const) {
        for (let round = 0; round < 2; round++) {
          const result = await runScenario(setupFor('times'), load(name), name, scenario, { inspect: false })
          keep({ kind: 'timed', result })
        }
        say(`${name} ${scenario} timed`)
      }
    }
  }

  const markdown = tables(results, { commit, date: new Date().toISOString().slice(0, 10), workerd: workerdVersion })
  fs.writeFileSync(path.join(runDir, 'tables.md'), markdown)
  console.log(markdown)
  say(`done: ${path.relative(process.cwd(), resultsFile)} and tables.md beside it`)
}

const [command, ...args] = process.argv.slice(2)
const main = command === 'build' ? () => buildOne(args[0] as Shape, args[1]!, args[2]!) : command === 'node-room' ? () => nodeOne(args[0]!, args[1]!, args[2] as NodeScenario, args[3] as NodeMode) : () => (stopWorkerdOnExit(), orchestrate())
main().then(
  () => process.exit(0),
  (err: unknown) => {
    console.error(err)
    process.exit(1)
  },
)
