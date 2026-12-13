import { describe, expect, it, vi } from 'vitest'

const counted = vi.hoisted(() => ({ docs: 0, encodes: 0, loads: 0 }))

vi.mock('yjs', async (original) => {
  const actual = await original<typeof import('yjs')>()
  class Doc extends actual.Doc {
    constructor(...args: ConstructorParameters<typeof actual.Doc>) {
      super(...args)
      counted.docs++
    }
  }
  const counting =
    <F extends (...args: never[]) => unknown>(f: F, key: 'encodes' | 'loads') =>
    (...args: Parameters<F>) => {
      counted[key]++
      return f(...args)
    }
  return {
    ...actual,
    Doc,
    encodeStateAsUpdate: counting(actual.encodeStateAsUpdate, 'encodes'),
    encodeStateAsUpdateV2: counting(actual.encodeStateAsUpdateV2, 'encodes'),
    applyUpdate: counting(actual.applyUpdate, 'loads'),
    applyUpdateV2: counting(actual.applyUpdateV2, 'loads'),
  }
})

import * as Y from 'yjs'
import { channelOf, type Change } from './channel'
import { sizeOf } from './fullness'

/** A document of some size, made through the channel from empty, as a device or a room keeps one. */
function document() {
  const doc = new Y.Doc()
  sizeOf(doc)
  const data = channelOf(doc, () => ({ past: () => undefined }))
  const [table, name, done] = data.change([{ op: 'add_table', name: 'Tasks', as: 't' }, { op: 'add_field', table: '@t', name: 'Name', kind: 'text' }, { op: 'add_field', table: '@t', name: 'Done', kind: 'checkbox' }]).map((each) => each.id) as [string, string, string]
  for (let at = 0; at < 50; at++) data.change([{ op: 'add_record', table, values: { [name]: `Task ${at}`, [done]: at % 2 === 0 } }])
  data.change([{ op: 'add_block', block: { kind: 'list', of: table, fields: 'all' }, id: 'tasks' }])
  const [first, second] = data.read({ table }).map((record) => record.id) as [string, string]
  return { doc, data, table, name, first, second }
}

function counting(run: () => void) {
  counted.docs = 0
  counted.encodes = 0
  counted.loads = 0
  run()
  return { ...counted }
}

const NONE = { docs: 0, encodes: 0, loads: 0 }

describe('a change to a document well under its limit', () => {
  it('builds no second document and encodes nothing whole, made, refused, held for its consequences or asked about', () => {
    const { data, table, name, first, second } = document()
    const lists: Change[][] = [
      [{ op: 'add_record', table, values: { [name]: 'One more' } }],
      [{ op: 'set_values', record: first, values: { [name]: 'Renamed' } }],
      [{ op: 'set_values', record: 'nobody', values: {} }],
      [{ op: 'delete_table', table }],
      [{ op: 'duplicate_block', block: 'tasks' }],
      [{ op: 'delete_record', record: second }],
    ]
    for (const list of lists) {
      expect([list, counting(() => data.whatIf(list))]).toEqual([list, NONE])
      expect([list, counting(() => {
        try {
          data.change(list)
        } catch {}
      })]).toEqual([list, NONE])
    }
  })
})
