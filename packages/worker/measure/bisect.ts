// The smallest heap at which workerd completes a scenario, found by bisection.
//
// The inspector cannot read while the isolate runs a synchronous call, and a load, an encode or a replay is one long
// synchronous call, so no reading taken from outside sees the peak inside it. What can be seen is whether the
// scenario completes: V8's old space is capped with --max-old-space-size, the young generation held to a 1 MB
// semi-space so that old space is nearly the whole heap, and the cap is narrowed to the smallest at which workerd
// does not stop for want of heap.
import { runScenario, type Scenario, type ScenarioResult } from './scenarios'
import type { Store } from './stores'
import type { Setup } from './workerd'

/** The bisection's step, MB: a figure is the smallest passing cap, at most this much above the true one. */
export const STEP_MB = 2

export interface MinHeap {
  store: string
  scenario: Scenario
  rooms: number
  /** The smallest cap, MB, that passed; null when even `over` failed. */
  minHeapMB: number | null
  over?: number
  /** The step a run just under the cap stopped at. */
  failsFirstAt?: string | null
  /** In the run at the smallest cap: the process's highest resident memory above what it held with the code alone, MB. */
  processPeakAboveCodeMB?: number | null
  /** Runs that failed for some reason other than heap, and were run again. */
  retried: string[]
  /** Set when a cap failed three times for some reason other than heap: no figure is said. */
  error?: string
  runs: number
}

type Outcome = 'pass' | 'heap' | 'other'
const outcome = (result: ScenarioResult): Outcome => (!result.failed ? 'pass' : result.failed.exited ? 'heap' : 'other')

function peakAboveCode(result: ScenarioResult): number | null {
  if (result.codeOnlyProcessMB == null) return null
  const peaks: number[] = []
  const each = (step: Record<string, unknown>) => {
    if (typeof step.peakMB === 'number') peaks.push(step.peakMB)
    for (const nested of [...((step.wakes as Record<string, unknown>[]) ?? []), ...((step.rounds as Record<string, unknown>[]) ?? [])]) each(nested)
  }
  for (const step of Object.values(result.steps)) each(step)
  return peaks.length ? Math.round((Math.max(...peaks) - result.codeOnlyProcessMB) * 10) / 10 : null
}

/**
 * Bisect between `lo` and `hi` MB. Every scenario begins with a wake, so none completes in less than the wake does:
 * where the wake's figure is known (`floor`) it is tried first, and a scenario that passes there needs no more.
 */
export async function minHeap(setup: Setup, store: Store, name: string, scenario: Scenario, options: { rooms?: number; lo?: number; hi?: number; floor?: number | null }): Promise<MinHeap> {
  const rooms = options.rooms ?? 1
  let lo = options.lo ?? 16
  let hi = options.hi ?? (rooms === 2 ? 420 : 272)
  const retried: string[] = []
  let runs = 0
  let passed: ScenarioResult | null = null
  let failsFirstAt: string | null | undefined
  let error: string | undefined
  // Only a workerd that stopped of itself counts as out of heap; a slow start or a lost connection is tried again.
  const tryAt = async (cap: number): Promise<boolean> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      runs++
      const result = await runScenario(setup, store, name, scenario, { rooms, inspect: false, v8Flags: [`--max-old-space-size=${cap}`, '--max-semi-space-size=1'] })
      const kind = outcome(result)
      if (kind === 'pass') {
        passed = result
        return true
      }
      if (kind === 'heap') {
        failsFirstAt = result.failed?.at
        return false
      }
      retried.push(`at ${cap} MB, ${result.failed?.at ?? 'starting'}: ${result.failed?.error}`)
    }
    error = retried[retried.length - 1]
    throw new Error(error)
  }
  try {
    const floor = options.floor
    if (floor != null && scenario !== 'wake') {
      if (await tryAt(floor)) {
        hi = floor
        lo = floor
      } else {
        lo = floor
        // Most operations need a few MB more than the wake if they need more at all.
        if (await tryAt(floor + 4 * STEP_MB)) hi = floor + 4 * STEP_MB
        else lo = floor + 4 * STEP_MB
      }
    }
    if (lo !== hi && !(await tryAt(hi))) return { store: name, scenario, rooms, minHeapMB: null, over: hi, retried, runs }
    while (hi - lo > STEP_MB) {
      const mid = Math.floor((lo + hi) / 2)
      if (await tryAt(mid)) hi = mid
      else lo = mid
    }
  } catch {
    return { store: name, scenario, rooms, minHeapMB: null, retried, runs, error }
  }
  const last = passed as ScenarioResult | null
  return { store: name, scenario, rooms, minHeapMB: hi, failsFirstAt: failsFirstAt ?? null, processPeakAboveCodeMB: last ? peakAboveCode(last) : null, retried, runs }
}
