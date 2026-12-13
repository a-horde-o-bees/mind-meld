// One scenario over one store, against the measured room in a workerd of its own: a wake, then the operations the
// scenario names, each a step whose time, answer and process peak are kept.
import * as Y from 'yjs'
import { DOCUMENT_LIMIT } from '@mind-meld/document/collab/fullness'
import { AGENT_PATH, COLLECTIONS_PATH, DISCARD_PATH, SIZES_PATH } from '../src/room'
import { openCopy, type Copy } from './copy'
import { DAY, firstTable, pastPoints, type Store } from './stores'
import { mb, startWorkerd, type HeapUsage, type Setup, type Workerd, type Answer } from './workerd'

/** Each scenario's steps; every one begins with a wake. */
export const SCENARIOS = {
  // Everything a room does for the people and agents using it, in one life.
  main: ['wake', 'sizes', 'sync', 'copyChange', 'whatIf', 'agentChange', 'page', 'readPast', 'restoreRecord', 'dayClose'],
  wake: ['wake'],
  sizes: ['wake', 'sizes'],
  sync: ['wake', 'sync'],
  copy: ['wake', 'copyChange'],
  agent: ['wake', 'whatIf', 'agentChange'],
  page: ['wake', 'page'],
  read: ['wake', 'readPast'],
  restore: ['wake', 'readPast', 'restoreRecord'],
  dayclose: ['wake', 'copyChange', 'dayClose'],
  version: ['wake', 'restoreVersion'],
  // An hour's quiet with changes not yet in the snapshot: the wake saves a snapshot. After midnight it closes the day too.
  quietwake: ['wake', 'agentChange', 'sleep', 'hours2', 'wakeQuiet'],
  daywake: ['wake', 'agentChange', 'sleep', 'day1', 'wakeDay'],
  // A collection that keeps 180 days: the thinning save leaves a fold to the wakes that follow.
  thin: ['wake', 'retention180', 'thin', 'sleep', 'wakeFolds'],
  // One that keeps three days: once the fold is carried out, what is left to replay is short, and the load lets the snapshot go.
  thin3: ['wake', 'retention3', 'thin', 'sleep', 'wakeFolds', 'sleep', 'wakeAgain'],
  middle: ['wake', 'discardMiddle'],
  all: ['wake', 'discardAll'],
  // The paths that still build a second copy of the document.
  mend: ['wake', 'failNextWrite', 'copyChange', 'mendingChange'],
  mendwake: ['wake', 'failNextWrite', 'copyChange', 'sleep', 'wakeMend'],
  neededsizes: ['wake', 'failAllWrites', 'copyChange', 'sizesNeeded'],
  trace: ['wake', 'lateChange'],
} as const
export type Scenario = keyof typeof SCENARIOS

/** Steps after which the room has woken, so its resting heap is read there. */
const WAKES = ['wake', 'wakeQuiet', 'wakeDay', 'wakeMend']

export interface StepResult {
  ms?: number
  status?: number
  answer?: unknown
  /** The process's highest resident memory during the step, MB. */
  peakMB?: number
  /** The heap and buffers when the step ended, no collection asked for: what had gathered. */
  heapAfter?: { usedMB: number; committedMB: number; buffersMB: number }
  /** The heap after collections, asked for and awaited once a wake ended: what the room holds at rest. */
  rest?: { usedMB: number; buffersMB: number }
  [detail: string]: unknown
}

export interface ScenarioResult {
  store: string
  scenario: Scenario
  rooms: number
  inspect: boolean
  v8Flags: string[]
  /** The isolate with the Worker's code loaded and nothing else, after collections; the process then. */
  codeOnly?: { usedMB: number; committedMB: number; buffersMB: number } | null
  codeOnlyProcessMB?: number | null
  steps: Record<string, StepResult>
  /** A second room over the same store, woken first and resting while the scenario runs in the other. */
  other?: { wake: StepResult; rest: { usedMB: number; buffersMB: number } | null }
  failed?: { at: string | null; error: string; exited: { code: number | null; signal: string | null } | null }
}

const ROOM = 'document_a'
const OTHER = 'document_b'

const heapMB = (usage: HeapUsage | null) => (usage ? { usedMB: mb(usage.usedSize), committedMB: mb(usage.totalSize), buffersMB: mb(usage.backingStorageSize) } : null)

/** A record and a text field of its table, the `skip`th the document holds. */
function pickRecord(doc: Y.Doc, skip: number) {
  const records = doc.getMap('records') as Y.Map<Y.Map<unknown>>
  const id = [...records.keys()][skip]!
  const table = records.get(id)!.get('$field') as string
  let field: string | null = null
  for (const [fieldId, entry] of doc.getMap('fields') as Y.Map<Y.Map<unknown>>) {
    if (entry.get('parent') === table && entry.get('kind') === 'text') {
      field = fieldId
      break
    }
  }
  if (!field) throw new Error(`no text field in the table of ${id}`)
  return { id, table, field }
}

/** Keep an answer short: what it was, not all it said. */
function brief(answer: unknown): unknown {
  if (!answer || typeof answer !== 'object') return answer
  const a = answer as { days?: unknown[]; stored?: number; contents?: number; complete?: boolean; result?: { steps?: { bytes?: number }[]; records?: unknown[]; total?: number } }
  if (Array.isArray(a.days)) return { stored: a.stored, contents: a.contents, days: a.days.length, complete: a.complete }
  if (a.result && Array.isArray(a.result.steps)) return { steps: a.result.steps.length, bytes: a.result.steps.reduce((sum, each) => sum + (each.bytes ?? 0), 0) }
  if (a.result && Array.isArray(a.result.records)) return { records: a.result.records.length, total: a.result.total }
  const text = JSON.stringify(answer, (_key, value: unknown) => (typeof value === 'string' && value.length > 140 ? value.slice(0, 140) : value))
  return text.length > 600 ? text.slice(0, 600) : JSON.parse(text)
}

export async function runScenario(setup: Setup, store: Store, name: string, scenario: Scenario, options: { rooms?: number; inspect: boolean; v8Flags?: string[] }): Promise<ScenarioResult> {
  const rooms = options.rooms ?? 1
  const v8Flags = options.v8Flags ?? []
  const out: ScenarioResult = { store: name, scenario, rooms, inspect: options.inspect, v8Flags, steps: {} }
  const { info, encoded } = store
  const { mid, middle } = pastPoints(store)
  // Past its limit a document takes only removals, so the change made there removes a record.
  const full = info.encodedBytes >= DOCUMENT_LIMIT
  let wd: Workerd | null = null
  let copy: Copy | null = null
  let failedAt: string | null = null
  try {
    wd = await startWorkerd(setup, { inspect: options.inspect, v8Flags })
    const w = wd
    // Makes the room object, loading nothing, so the base is the Worker's code alone.
    await w.call('/__state', { room: ROOM })
    out.codeOnly = heapMB(await w.settled())
    out.codeOnlyProcessMB = w.process()?.rssMB ?? null
    await w.put(ROOM, store.data)
    if (rooms === 2) await w.put(OTHER, store.data)
    let offset = info.now + 60_000 - Date.now()
    await w.knobs({ offset })

    /** Run `work` as a step: its time from the driver, and the process's peak while it ran. */
    const step = async (work: () => Promise<Answer | Record<string, unknown>>): Promise<StepResult> => {
      w.clearPeak()
      const began = performance.now()
      const done = await work()
      const ms = Math.round(performance.now() - began)
      const peakMB = w.process()?.peakMB
      if ('status' in done && 'answer' in done && typeof done.status === 'number') {
        // A room that fails a request has not done what the step measures.
        if (done.status >= 500) throw new Error(`answered ${done.status}: ${JSON.stringify(done.answer).slice(0, 200)}`)
        return { ms, status: done.status, answer: brief(done.answer), peakMB, ...(done.status >= 400 ? { refused: true } : {}) }
      }
      return { ...(done as Record<string, unknown>), ms, peakMB }
    }
    const state = async () => (await w.call('/__state', { room: ROOM })).answer as Record<string, unknown> & { loaded: boolean; revision: number; head: number; oldest: number; bytes: number; foldPending: boolean; underway: boolean; stored: { chunks: number | null; through: number | null; dayRecords: number } }
    const agent = (call: unknown) => w.call(AGENT_PATH, { room: ROOM, method: 'POST', json: call })
    const wake = (room = ROOM) => step(() => w.call(COLLECTIONS_PATH, { room, method: 'POST' }))
    let picks = 0
    let reference: Y.Doc | null = null
    const referenceDoc = () => {
      if (!reference) {
        reference = new Y.Doc()
        Y.applyUpdate(reference, encoded)
      }
      return reference
    }
    const pick = () => pickRecord(copy?.doc ?? referenceDoc(), picks++)
    const ensureCopy = async () => {
      if (!copy || copy.closed()) copy = await openCopy(w.port, ROOM, encoded)
      return copy
    }
    const change = (at: { id: string; field: string }) => (full ? [{ op: 'delete_record', record: at.id }] : [{ op: 'set_values', record: at.id, values: { [at.field]: `changed by an agent ${picks}` } }])
    let failing = false
    const settle = async (past: number) => {
      const settled = await w.call(`/__settle?rev=${past}`, { room: ROOM })
      if (settled.status !== 200) throw new Error(`the room did not settle: ${JSON.stringify(settled.answer).slice(0, 300)}`)
      return settled.answer as Record<string, unknown>
    }
    const copyChange = async () => {
      const open = await ensureCopy()
      // While writes fail the history's revision does not move, so the room is given time to take the change.
      const past = failing ? -1 : (await state()).revision
      const at = pick()
      return step(async () => {
        const sent = open.change(() => {
          const records = open.doc.getMap('records') as Y.Map<Y.Map<unknown>>
          if (full) records.delete(at.id)
          else records.get(at.id)!.set(at.field, `changed on a copy ${picks}`)
        })
        if (failing) await new Promise((resolve) => setTimeout(resolve, 1500))
        return { sent, ...(await settle(past)), was: past }
      })
    }
    const discardUntilDone = async (before: number) => {
      const rounds: StepResult[] = []
      for (let i = 0; i < 40; i++) {
        const round = await step(() => w.call(DISCARD_PATH, { room: ROOM, method: 'POST', json: { before } }))
        rounds.push(round)
        if (round.status !== 200 || !(round.answer as { underway?: boolean } | null)?.underway) break
      }
      return { rounds, ms: rounds.reduce((sum, each) => sum + (each.ms ?? 0), 0), peakMB: Math.max(...rounds.map((each) => each.peakMB ?? 0)) }
    }
    const setKnobs = async (values: { offset?: number; days?: number }) => {
      await w.knobs(values)
      return values
    }
    const afterWake = async (result: StepResult) => {
      const after = await state()
      return { ...result, head: after.head, oldest: after.oldest, foldPending: after.foldPending, chunks: after.stored.chunks, through: after.stored.through, dayRecords: after.stored.dayRecords }
    }
    let pastPage: string[] = []

    const steps: Record<string, () => Promise<StepResult>> = {
      wake: () => wake(),
      sizes: () => step(() => w.call(SIZES_PATH, { room: ROOM })),
      sync: async () => {
        const open = await ensureCopy()
        return step(async () => ({ replyBytes: await open.sync() }))
      },
      copyChange,
      whatIf: () => {
        const at = pick()
        return step(() => agent({ call: 'what_if', changes: change(at), people: {} }))
      },
      agentChange: () => {
        const at = pick()
        return step(() => agent({ call: 'change', changes: change(at), people: {}, confirm: true }))
      },
      page: () => step(() => agent({ call: 'history_steps' })),
      readPast: async () => {
        const table = firstTable(referenceDoc())
        const answered: { got?: { result?: { records?: { id: string }[] } } } = {}
        const read = await step(async () => {
          const got = await agent({ call: 'records', query: { table, limit: 50 }, version: mid })
          answered.got = got.answer as typeof answered.got
          return got
        })
        pastPage = answered.got?.result?.records?.map((each) => each.id) ?? []
        return read
      },
      restoreRecord: async () => {
        const live = referenceDoc().getMap('records')
        const going = pastPage.filter((id) => live.has(id))
        if (going.length === 0) return { skipped: 'no record of that version is still in the document' }
        // Room is made first: the others of the page go, then one is brought back from the version.
        const made = await agent({ call: 'change', changes: going.map((record) => ({ op: 'delete_record', record })), people: {}, confirm: true })
        const result = await step(() => agent({ call: 'change', changes: [{ op: 'restore_record', version: mid, record: going[0] }], people: {}, confirm: true }))
        return { ...result, madeRoom: { deleted: going.length, status: made.status } }
      },
      restoreVersion: () => step(() => agent({ call: 'change', changes: [{ op: 'restore_version', version: mid }], people: {}, confirm: true })),
      dayClose: async () => {
        offset += DAY
        await w.knobs({ offset })
        const before = (await state()).stored.dayRecords
        const result = await copyChange()
        return { ...result, dayRecords: [before, (await state()).stored.dayRecords] }
      },
      sleep: async () => {
        copy?.close()
        copy = null
        await w.call('/__sleep', { room: ROOM }).catch(() => {})
        const after = await state()
        if (after.loaded) throw new Error('the room did not sleep')
        await w.settled()
        return { chunks: after.stored.chunks, through: after.stored.through }
      },
      hours2: () => setKnobs({ offset: (offset += 2 * 3_600_000) }),
      day1: () => setKnobs({ offset: (offset += DAY) }),
      retention3: () => setKnobs({ offset: (offset += 2 * 3_600_000), days: 3 }),
      retention180: () => setKnobs({ offset: (offset += 2 * 3_600_000), days: 180 }),
      wakeQuiet: async () => afterWake(await wake()),
      wakeDay: async () => {
        const before = (await state()).stored.dayRecords
        const result = await afterWake(await wake())
        return { ...result, dayRecordsBefore: before }
      },
      wakeAgain: async () => afterWake(await wake()),
      thin: async () => afterWake(await steps.agentChange!()),
      wakeFolds: async () => {
        const wakes: StepResult[] = []
        for (let i = 0; i < 12; i++) {
          if (i > 0) await steps.sleep!()
          const result = await afterWake(await wake())
          wakes.push(result)
          if (!result.foldPending) break
        }
        return { wakes, ms: wakes.reduce((sum, each) => sum + (each.ms ?? 0), 0), peakMB: Math.max(...wakes.map((each) => each.peakMB ?? 0)) }
      },
      discardMiddle: () => discardUntilDone(middle),
      discardAll: () => discardUntilDone(info.now + 10 * DAY),
      failNextWrite: async () => {
        failing = true
        return { answer: (await w.call('/__fail-history-writes?count=1', { room: ROOM })).answer }
      },
      failAllWrites: async () => {
        failing = true
        return { answer: (await w.call('/__fail-history-writes?count=1000000', { room: ROOM })).answer }
      },
      mendingChange: async () => {
        failing = false
        return afterWake(await copyChange())
      },
      wakeMend: async () => afterWake(await wake()),
      sizesNeeded: () => steps.sizes!(),
      lateChange: async () => {
        // A copy sets a value in a record another copy has removed meanwhile: the room's document has forgotten the
        // record, and the room traces where the value was written.
        const open = await ensureCopy()
        const at = pick()
        let past = (await state()).revision
        open.change(() => open.doc.getMap('records').delete(at.id))
        await settle(past)
        // Connected only now, holding the document as it was before the removal, and never asking for what it lacks.
        const away = await openCopy(w.port, ROOM, encoded)
        past = (await state()).revision
        const result = await step(async () => {
          const sent = away.change(() => (away.doc.getMap('records') as Y.Map<Y.Map<unknown>>).get(at.id)!.set(at.field, 'written while away'))
          return { sent, ...(await settle(past)) }
        })
        away.close()
        return result
      },
    }

    if (rooms === 2) {
      const otherWake = await wake(OTHER)
      out.other = { wake: otherWake, rest: heapMB(await w.settled()) }
    }
    for (const name of SCENARIOS[scenario]) {
      failedAt = name
      const result = await steps[name]!()
      if (options.inspect) {
        result.heapAfter = heapMB(await w.usage()) ?? undefined
        if (WAKES.includes(name)) {
          const rest = await w.settled()
          if (rest) result.rest = { usedMB: mb(rest.usedSize), buffersMB: mb(rest.backingStorageSize) }
        }
      }
      out.steps[name] = result
    }
    failedAt = null
  } catch (err) {
    // A workerd that runs out of heap stops of itself; given a moment, that shows.
    await new Promise((resolve) => setTimeout(resolve, 500))
    out.failed = { at: failedAt, error: String((err as Error)?.message ?? err).slice(0, 300), exited: wd?.exited() ?? null }
  } finally {
    ;(copy as Copy | null)?.close()
    await wd?.stop()
  }
  return out
}
