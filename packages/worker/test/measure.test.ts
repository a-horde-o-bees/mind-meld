import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bundleRoom, workerdBinary } from '../measure/bundle.mjs'
import { runInNode } from '../measure/node-room'
import { runScenario } from '../measure/scenarios'
import { buildStore, type Store } from '../measure/stores'

/** Whether workerd runs on this machine: wrangler installs it, but not every platform has a binary for it. */
function workerdRuns(): boolean {
  try {
    execFileSync(workerdBinary, ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

describe('the room memory measurement (npm run measure)', () => {
  let store: Store
  let dir: string
  beforeAll(async () => {
    store = await buildStore('records', '0.02', { days: 12 })
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'measure-'))
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('builds a store as the room saves one', () => {
    expect(store.info.roomEqualsAuthor).toBe(true)
    expect(store.info.dayRecords).toBe(12)
    expect(store.info.encodedBytes).toBeGreaterThan(0.01 * 1024 * 1024)
  })

  it('wakes the room in Node, makes a change, sleeps it a day and reads the past', async () => {
    for (const scenario of ['daywake', 'read'] as const) {
      const result = await runInNode(store, 'records-0.02', scenario, 'plain')
      expect(result.scenario).toBe(scenario)
    }
  })

  it.skipIf(!workerdRuns())('runs a scenario against the room in workerd, read over the inspector', async () => {
    const module = path.join(dir, 'room-in-workerd.mjs')
    await bundleRoom(module)
    const { rawConfig } = (await import('wrangler')).experimental_readRawConfig({ config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)) })
    const setup = { binary: workerdBinary, compatibilityDate: rawConfig.compatibility_date!, compatibilityFlags: rawConfig.compatibility_flags ?? [], module, dir: path.join(dir, 'workerd') }
    const result = await runScenario(setup, store, 'records-0.02', 'dayclose', { inspect: true })
    expect(result.failed).toBeUndefined()
    expect(result.steps.wake?.rest?.usedMB).toBeGreaterThan(result.codeOnly!.usedMB)
    expect((result.steps.dayClose?.dayRecords as number[])[1]).toBeGreaterThan(store.info.dayRecords)
  }, 60_000)
})
