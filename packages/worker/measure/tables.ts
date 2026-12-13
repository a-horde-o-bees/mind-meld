// The results of a run as Markdown tables, each with how its numbers are read.
import type { MinHeap } from './bisect'
import type { NodeResult } from './node-room'
import type { ScenarioResult, StepResult } from './scenarios'
import { STEP_MB } from './bisect'
import { SHAPES, MB, type StoreInfo } from './stores'

export type Result =
  | { kind: 'store'; info: StoreInfo }
  | { kind: 'minheap'; result: MinHeap }
  /** With the inspector attached: resting heap after wakes, and what the heap had grown to after each step. */
  | { kind: 'inspected'; result: ScenarioResult }
  /** No inspector and nothing else running: times. */
  | { kind: 'timed'; result: ScenarioResult }
  | { kind: 'node'; result: NodeResult }
  | { kind: 'nodeMinHeap'; store: string; scenario: string; minHeapMB: number | null }

export const OPERATIONS = [
  ['wake', 'wake, plain'],
  ['thin', 'thinning save, then wake with a fold waiting (180 days kept)'],
  ['quietwake', 'wake after a quiet hour (snapshot save)'],
  ['daywake', 'wake with a day to close'],
  ['copy', 'change from an open copy'],
  ['agent', 'agent what-if + change'],
  ['dayclose', 'save that closes a day'],
  ['all', 'discard everything'],
  ['middle', 'cut in the middle + reload'],
  ['read', 'read at a past version'],
  ['restore', 'restore_record'],
  ['version', 'restore_version'],
  ['sizes', 'storage figures'],
  ['sync', 'full sync reply'],
  ['page', 'history page'],
] as const

export const SECOND_COPIES = [
  ['mend', 'repair at the save after a failed history write'],
  ['mendwake', 'repair at the wake after a failed history write'],
  ['thin3', 'wake that folds, then lets the snapshot go (3 days kept)'],
  ['neededsizes', 'figures while the snapshot is counted'],
  ['trace', 'a value arriving for a removed record'],
] as const

const GROWTH = [
  ['main', 'wake'], ['main', 'sizes'], ['main', 'sync'], ['main', 'copyChange'], ['main', 'agentChange'], ['main', 'readPast'], ['main', 'restoreRecord'], ['main', 'dayClose'],
  ['daywake', 'wakeDay'], ['quietwake', 'wakeQuiet'], ['all', 'discardAll'], ['middle', 'discardMiddle'], ['version', 'restoreVersion'],
] as const

export const TIMES = [
  ['main', 'wake', 'wake, plain'], ['thin', 'wakeFolds', 'wake(s) with a fold waiting'], ['quietwake', 'wakeQuiet', 'wake after a quiet hour'], ['daywake', 'wakeDay', 'wake with a day to close'],
  ['main', 'copyChange', 'change from a copy, saved'], ['main', 'whatIf', 'agent what-if'], ['main', 'agentChange', 'agent change'], ['dayclose', 'dayClose', 'save that closes a day'],
  ['all', 'discardAll', 'discard everything'], ['middle', 'discardMiddle', 'cut in the middle + reload'], ['thin', 'thin', 'thinning save'], ['main', 'readPast', 'read at a past version'],
  ['main', 'restoreRecord', 'restore_record'], ['version', 'restoreVersion', 'restore_version'], ['main', 'sizes', 'storage figures'], ['main', 'sync', 'full sync reply'], ['main', 'page', 'history page'],
] as const

const NODE_COLUMNS = ['daywake', 'sync', 'all', 'middle', 'read'] as const
const NODE_MIN = ['wake', 'daywake', 'read'] as const

const cell = (value: unknown) => (value === null || value === undefined ? '–' : String(value))
const row = (cells: unknown[]) => `| ${cells.map(cell).join(' | ')} |`
const rule = (n: number) => `|${'---|'.repeat(n)}`
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)]! : null
}

export function tables(results: Result[], context: { commit: string; date: string; workerd: string }): string {
  const stores = new Map<string, StoreInfo>()
  const minheap = new Map<string, MinHeap>()
  const inspected = new Map<string, ScenarioResult>()
  const timed = new Map<string, ScenarioResult[]>()
  const node = new Map<string, NodeResult>()
  const nodeMin = new Map<string, number | null>()
  for (const each of results) {
    if (each.kind === 'store') stores.set(`${each.info.shape}-${each.info.size}`, each.info)
    else if (each.kind === 'minheap') minheap.set(`${each.result.store}|${each.result.scenario}|${each.result.rooms}`, each.result)
    else if (each.kind === 'inspected' && !each.result.failed) inspected.set(`${each.result.store}|${each.result.scenario}|${each.result.rooms}`, each.result)
    else if (each.kind === 'timed' && !each.result.failed) timed.set(`${each.result.store}|${each.result.scenario}`, [...(timed.get(`${each.result.store}|${each.result.scenario}`) ?? []), each.result])
    else if (each.kind === 'node') node.set(`${each.result.store}|${each.result.scenario}|${each.result.mode}`, each.result)
    else if (each.kind === 'nodeMinHeap') nodeMin.set(`${each.store}|${each.scenario}`, each.minHeapMB)
  }
  const names = [...stores.keys()].sort((a, b) => {
    const [sa, za] = [a.split('-')[0] as (typeof SHAPES)[number], Number(a.split('-')[1])]
    const [sb, zb] = [b.split('-')[0] as (typeof SHAPES)[number], Number(b.split('-')[1])]
    return SHAPES.indexOf(sa) - SHAPES.indexOf(sb) || za - zb
  })
  const ofShape = (shape: string) => names.filter((name) => name.startsWith(`${shape}-`))
  const mib = (bytes: number) => (bytes / MB).toFixed(2)
  const heap = (name: string, scenario: string, rooms = 1) => {
    const found = minheap.get(`${name}|${scenario}|${rooms}`)
    if (!found) return null
    if (found.error) return 'failed'
    return found.minHeapMB ?? `>${found.over}`
  }
  const resting = (name: string, rooms = 1) => inspected.get(`${name}|wake|${rooms}`)?.steps.wake?.rest?.usedMB ?? null
  const code = [...inspected.values()].map((each) => each.codeOnly?.usedMB).find((each) => each !== undefined) ?? null

  const out: string[] = []
  const w = (line = '') => out.push(line)
  w(`Measured at commit ${context.commit} on ${context.date}, in ${context.workerd}. A dash is a figure this run did not take.`)

  w('\n## Stores\n')
  w('Each store is a document built over a year of days through the history and saved document a room saves with, and the room storage that leaves. MiB is the document encoded whole, as a copy opening it receives it.\n')
  w(row(['store', 'encoded bytes', 'MiB', 'records (pages, for text)', 'Yjs items (live / deleted / GC)', 'history stored MiB', 'history entries', 'day records', 'snapshot chunks', 'built in s']))
  w(rule(10))
  for (const name of names) {
    const i = stores.get(name)!
    w(row([name, i.encodedBytes, mib(i.encodedBytes), i.records, `${i.structs.items} / ${i.structs.deletedItems} / ${i.structs.gcStructs}`, mib(i.historyBytes), i.entries, i.dayRecords, i.snapshotChunks, i.buildSeconds]))
  }

  const hasHeap = (name: string, keys: readonly (readonly [string, string])[], rooms = 1) => keys.some(([key]) => heap(name, key, rooms) !== null)
  for (const shape of SHAPES) {
    const shown = ofShape(shape).filter((name) => resting(name) !== null || hasHeap(name, OPERATIONS))
    if (shown.length === 0) continue
    w(`\n## ${shape}: heap in workerd, MB, the Worker's code included\n`)
    w(`Resting: the isolate's used heap read over the inspector once a wake has ended, after collections asked for and awaited${code !== null ? `; the code alone takes ${code} MB` : ''}. Every other column: the smallest \`--max-old-space-size\` (to ${STEP_MB} MB, young generation held to a 1 MB semi-space) at which workerd completes a wake followed by the operation. A figure equal to the plain wake's means the operation needs no more than the wake. \`>N\`: did not complete even at N.\n`)
    w(row(['store', 'MiB', 'items', 'resting', ...OPERATIONS.map(([, label]) => label)]))
    w(rule(4 + OPERATIONS.length))
    for (const name of shown) {
      const i = stores.get(name)!
      w(row([name, mib(i.encodedBytes), i.structs.items + i.structs.deletedItems + i.structs.gcStructs, resting(name), ...OPERATIONS.map(([key]) => heap(name, key))]))
    }
    w(`\n### ${shape}: the whole workerd process at its peak, MB above what it held with the code alone, in the run at that smallest heap\n`)
    w("From the kernel (VmHWM, reset before each step). It holds the heap above the code, every buffer not yet freed, and what the runtime itself took for the request: an upper bound on heap and buffers above the code.\n")
    w(row(['store', ...OPERATIONS.map(([, label]) => label)]))
    w(rule(1 + OPERATIONS.length))
    for (const name of shown) w(row([name, ...OPERATIONS.map(([key]) => minheap.get(`${name}|${key}|1`)?.processPeakAboveCodeMB)]))
  }

  const second = names.filter((name) => hasHeap(name, SECOND_COPIES))
  if (second.length) {
    w('\n## Paths that build a second copy of the document: smallest heap in workerd, MB, code included\n')
    w('Read as the operations above. A failed history write is made by refusing the storage write of the next history entry.\n')
    w(row(['store', 'plain wake', ...SECOND_COPIES.map(([, label]) => label)]))
    w(rule(2 + SECOND_COPIES.length))
    for (const name of second) w(row([name, heap(name, 'wake'), ...SECOND_COPIES.map(([key]) => heap(name, key))]))
  }

  const two = names.filter((name) => resting(name, 2) !== null || hasHeap(name, [['wake', ''], ['daywake', ''], ['mendwake', '']], 2))
  if (two.length) {
    w('\n## Two rooms of the same size in one isolate: heap in workerd, MB, code included\n')
    w('A second room over the same store wakes first and rests while the first runs. Resting and smallest heap read as above.\n')
    w(row(['store', 'one room resting', 'two rooms resting', 'smallest heap: one rests, the other wakes', 'one rests, the other wakes with a day to close', 'one rests, the other repairs its history as it wakes']))
    w(rule(6))
    for (const name of two) w(row([name, resting(name), resting(name, 2), heap(name, 'wake', 2), heap(name, 'daywake', 2), heap(name, 'mendwake', 2)]))
  }

  const grown = names.filter((name) => GROWTH.some(([scenario]) => inspected.has(`${name}|${scenario}|1`)))
  if (grown.length) {
    w('\n## workerd, no heap limit: what the heap had grown to by the end of each step, MB\n')
    w('used / committed heap, code included, + array buffers, read over the inspector as each step ended with no collection asked for: what had gathered, not what was live. The inspector cannot read while a step runs.\n')
    w(row(['store', ...GROWTH.map(([, step]) => step)]))
    w(rule(1 + GROWTH.length))
    for (const name of grown) {
      w(row([name, ...GROWTH.map(([scenario, step]) => {
        const after = inspected.get(`${name}|${scenario}|1`)?.steps[step]?.heapAfter
        return after ? `${after.usedMB} / ${after.committedMB} + ${after.buffersMB}` : null
      })]))
    }
  }

  const buffered = names.filter((name) => NODE_COLUMNS.some((scenario) => node.has(`${name}|${scenario}|measure`) || node.has(`${name}|${scenario}|natural`)))
  if (buffered.length) {
    w('\n## Array buffers, MB: the app\'s Room in Node, read at every storage call\n')
    w("Above the process with the store loaded, leaving out the buffers the in-memory storage itself holds. live: two collections forced before each reading. gathered: none forced. The wake columns are the wake that begins each run. Not taken live for churned stores, which make a storage call for each of a hundred thousand steps.\n")
    w(row(['store', 'MiB', 'wake live', 'wake gathered', ...NODE_COLUMNS.flatMap((scenario) => [`${scenario} live`, `${scenario} gathered`])]))
    w(rule(4 + NODE_COLUMNS.length * 2))
    for (const name of buffered) {
      const first = (mode: string) => NODE_COLUMNS.map((scenario) => node.get(`${name}|${scenario}|${mode}`)).find(Boolean)
      w(row([name, mib(stores.get(name)!.encodedBytes), first('measure')?.wake?.buffersMB, first('natural')?.wake?.buffersMB, ...NODE_COLUMNS.flatMap((scenario) => [node.get(`${name}|${scenario}|measure`)?.step?.buffersMB, node.get(`${name}|${scenario}|natural`)?.step?.buffersMB])]))
    }
  }

  const nodeHeap = names.filter((name) => NODE_MIN.some((scenario) => nodeMin.has(`${name}|${scenario}`)) || NODE_COLUMNS.some((scenario) => node.has(`${name}|${scenario}|measure`)))
  if (nodeHeap.length) {
    w("\n## Node's heap, MB: for comparison with Node alone, never with workerd\n")
    w("Node's heap for the same document is about 1.9 times workerd's. Resting: above the process with the store loaded, after collections. Live at storage calls: the most read with collections forced. Smallest heap: the smallest `--max-old-space-size` (to 2 MB, 1 MB semi-space) a run completes in.\n")
    w(row(['store', 'resting', 'wake, live at storage calls', ...NODE_MIN.map((scenario) => `${scenario}: smallest heap`)]))
    w(rule(3 + NODE_MIN.length))
    for (const name of nodeHeap) {
      const live = NODE_COLUMNS.map((scenario) => node.get(`${name}|${scenario}|measure`)).find(Boolean)
      w(row([name, live?.restingHeapMB, live?.wake?.heapMB, ...NODE_MIN.map((scenario) => nodeMin.get(`${name}|${scenario}`))]))
    }
  }

  const times = names.filter((name) => TIMES.some(([scenario]) => timed.has(`${name}|${scenario}`)))
  if (times.length) {
    w('\n## Times in workerd, ms\n')
    w('From the driver, request sent to answer received, with no inspector attached and nothing else running: a collection forced over the inspector, or a second workerd on the same cores, inflates them. The median of the runs taken.\n')
    w(row(['store', ...TIMES.map(([, , label]) => label)]))
    w(rule(1 + TIMES.length))
    for (const name of times) {
      w(row([name, ...TIMES.map(([scenario, step]) => median((timed.get(`${name}|${scenario}`) ?? []).map((each) => (each.steps[step] as StepResult | undefined)?.ms).filter((ms): ms is number => typeof ms === 'number')))]))
    }
  }

  const refused = results.flatMap((each) => (each.kind === 'inspected' || each.kind === 'timed' ? Object.entries(each.result.steps).filter(([, step]) => step.refused).map(([step]) => `${each.result.store} ${each.result.scenario} ${step}`) : []))
  const failed = results.flatMap((each) => (each.kind === 'inspected' || each.kind === 'timed') && each.result.failed ? [`${each.result.store} ${each.result.scenario} (${each.kind}) at ${each.result.failed.at}: ${each.result.failed.error}`] : each.kind === 'minheap' && (each.result.retried.length || each.result.error) ? [...each.result.retried, ...(each.result.error ? [`not measured: ${each.result.error}`] : [])].map((line) => `${each.result.store} ${each.result.scenario}, ${each.result.rooms} room(s), ${line}`) : [])
  if (refused.length || failed.length) {
    w('\n## Not as asked\n')
    for (const line of refused) w(`- refused by the room (answered 4xx), so measured as a refusal: ${line}`)
    for (const line of failed) w(`- ${line}`)
  }
  return `${out.join('\n')}\n`
}
