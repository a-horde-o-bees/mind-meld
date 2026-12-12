import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { channelOf, type Change } from './channel'
import { slim } from './slim'

/** A change only an agent's list names, which the typed layer takes all the same. */
const asChange = (change: Record<string, unknown>) => change as unknown as Change

/** A document made through the channel holding every kind of field, rich text, blocks, and things deleted since. */
function everything(): Y.Doc {
  const doc = new Y.Doc({ gc: true })
  const data = channelOf(doc, () => ({ people: { 'person-1': 'Ana' } }))
  const made = data.change([
    { op: 'add_table', name: 'Tasks', as: 'tasks' },
    { op: 'add_table', name: 'People', as: 'people' },
    { op: 'add_field', table: '@tasks', name: 'Name', kind: 'text', as: 'name' },
    { op: 'add_field', table: '@tasks', name: 'Size', kind: 'number', as: 'size' },
    { op: 'add_field', table: '@tasks', name: 'Done', kind: 'checkbox', as: 'done' },
    { op: 'add_field', table: '@tasks', name: 'Due', kind: 'date', as: 'due' },
    { op: 'add_field', table: '@tasks', name: 'Status', kind: 'choice', choices: ['Open', 'Shut', 'Gone'], as: 'status' },
    { op: 'add_field', table: '@tasks', name: 'Notes', kind: 'richtext', as: 'notes' },
    { op: 'add_field', table: '@tasks', name: 'Site', kind: 'link', as: 'site' },
    { op: 'add_field', table: '@tasks', name: 'Doc', kind: 'document', as: 'doc' },
    { op: 'add_field', table: '@tasks', name: 'When', kind: 'schedule', as: 'when' },
    { op: 'add_field', table: '@tasks', name: 'Times', kind: 'counter', as: 'times' },
    { op: 'add_field', table: '@tasks', name: 'Who', kind: 'person', as: 'who' },
    { op: 'add_field', table: '@tasks', name: 'Next', kind: 'reference', as: 'next' },
    { op: 'add_field', table: '@tasks', name: 'Owner', kind: 'reference', as: 'owner' },
    { op: 'add_field', table: '@tasks', name: 'Old', kind: 'text', as: 'old' },
    { op: 'add_field', table: '@people', name: 'Name', kind: 'text', as: 'person' },
    { op: 'add_field', table: '@people', name: 'Tasks', kind: 'calculated', as: 'count' },
    { op: 'add_block', block: { kind: 'text', editable: true }, id: 'words' },
  ] as Change[])
  const id = (as: string) => made.find((each) => each.as === as)!.id
  const [tasks, people, status, next, owner, count] = ['tasks', 'people', 'status', 'next', 'owner', 'count'].map(id) as string[]
  data.change([
    { op: 'change_field', field: next!, target: tasks!, several: true },
    { op: 'change_field', field: owner!, target: people! },
    asChange({ op: 'change_field', field: count!, calc: { over: owner!, sum: null } }),
  ])
  const choices = data.structure().tables.find((table) => table.id === tasks)!.fields.find((field) => field.id === status)!.choices!.map((choice) => choice.id)
  const [ana] = data.change([{ op: 'add_record', table: people!, values: { [id('person')]: 'Ana' } }]).map((each) => each.id)
  const records: string[] = []
  for (let index = 0; index < 40; index++) {
    const [record] = data.change([
      {
        op: 'add_record',
        table: tasks!,
        values: {
          [id('name')]: `Task ${index}`,
          [id('size')]: index,
          [id('done')]: index % 2 === 0,
          [id('due')]: '2026-03-04',
          [id('status')]: choices[index % 3]!,
          [id('notes')]: `Under the **bed** ${index}`,
          [id('site')]: 'https://example.com/a',
          [id('when')]: { start: '2026-01-01', repeat: { kind: 'daily', every: 1 } },
          [id('who')]: 'person-1',
          [id('owner')]: ana!,
          [id('old')]: 'to go',
        },
      } as Change,
    ]).map((each) => each.id)
    records.push(record!)
  }
  data.change([
    { op: 'add_link', field: next!, from: records[0]!, to: records[1]! },
    { op: 'count', record: records[0]!, field: id('times'), by: 3 },
    { op: 'set_outcome', record: records[0]!, field: id('when'), scheduled: '2026-01-01', state: 'done' },
    asChange({ op: 'write_text', block: 'words', markdown: '# Plan\n\nOne two.\n\nThree.' }),
  ])
  for (const record of records.slice(0, 10)) data.change([{ op: 'set_values', record, values: { [id('name')]: `Renamed ${record}` } }])
  data.change([{ op: 'delete_record', record: records[5]! }], { confirm: true })
  data.change([{ op: 'delete_field', field: id('old') }], { confirm: true })
  data.change([{ op: 'delete_choice', choice: choices[2]! }], { confirm: true })
  data.change([asChange({ op: 'edit_text', block: 'words', find: 'two', replace: 'three' })])
  return doc
}

/** A copy loaded from what `doc` encodes to, as a room loads one. */
function loaded(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc({ gc: true })
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}

/** Every map's keys in the order the map holds them, and what each top-level type reads as once it is read as what it is. */
function readable(doc: Y.Doc): string {
  const keys: string[][] = []
  for (const structs of doc.store.clients.values()) {
    for (const struct of structs) if (struct instanceof Y.Item && struct.content instanceof Y.ContentType) keys.push([...(struct.content.type as unknown as { _map: Map<string, unknown> })._map.keys()])
  }
  // By name: reading a top-level type for the first time adds it to the document's list of them.
  const shared = [...doc.share.keys()]
    .filter((name) => doc.share.get(name)!._start !== null || doc.share.get(name)!._map.size > 0)
    .sort()
    .map((name) => [name, [...doc.share.get(name)!._map.keys()], name.includes('|') ? doc.getXmlFragment(name).toJSON() : doc.getMap(name).toJSON()])
  return JSON.stringify({ keys, shared })
}

describe('slimming a loaded document', () => {
  it('leaves what it encodes to, and how it reads, exactly as they were', () => {
    const doc = loaded(everything())
    const before = { v1: Y.encodeStateAsUpdate(doc), v2: Y.encodeStateAsUpdateV2(doc), read: readable(doc), vector: Y.encodeStateVector(doc) }
    slim(doc)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before.v1)
    expect(Y.encodeStateAsUpdateV2(doc)).toEqual(before.v2)
    expect(Y.encodeStateVector(doc)).toEqual(before.vector)
    expect(readable(doc)).toBe(before.read)
  })

  it('cuts each value array to a copy of its own', () => {
    const doc = loaded(everything())
    const arrays = new Map<Y.Item, unknown[]>()
    for (const structs of doc.store.clients.values()) for (const struct of structs) if (struct instanceof Y.Item && struct.content instanceof Y.ContentAny) arrays.set(struct, (struct.content as unknown as { arr: unknown[] }).arr)
    expect(arrays.size).toBeGreaterThan(100)
    slim(doc)
    for (const [item, arr] of arrays) {
      const now = (item.content as unknown as { arr: unknown[] }).arr
      expect(now).not.toBe(arr)
      expect(now).toEqual(arr)
    }
  })

  it('takes later changes, its own and a peer’s, exactly as a document never slimmed does', () => {
    const source = everything()
    const slimmed = loaded(source)
    const plain = loaded(source)
    const peer = loaded(source)
    slim(slimmed)
    const fromSlimmed: Uint8Array[] = []
    slimmed.on('update', (update: Uint8Array) => fromSlimmed.push(update))

    const data = channelOf(slimmed)
    const tasks = data.structure().tables.find((table) => table.name === 'Tasks')!
    const name = tasks.fields.find((field) => field.name === 'Name')!.id
    const notes = tasks.fields.find((field) => field.name === 'Notes')!.id
    const [first] = data.read({ table: tasks.id }) as { id: string }[]
    data.change([
      { op: 'add_record', table: tasks.id, values: { [name]: 'Made after', [notes]: 'Some *notes*' } },
      { op: 'set_values', record: first!.id, values: { [name]: 'Changed after' } },
    ])
    data.change([{ op: 'add_field', table: tasks.id, name: 'Later', kind: 'text' }])
    data.change([asChange({ op: 'write_text', block: 'words', markdown: 'Rewritten.' })])

    const peerData = channelOf(peer)
    peerData.change([
      { op: 'add_record', table: tasks.id, values: { [name]: 'Made by a peer' } },
      { op: 'set_values', record: first!.id, values: { [name]: 'Changed by a peer' } },
    ])
    const [, second] = peerData.read({ table: tasks.id }) as { id: string }[]
    peerData.change([{ op: 'delete_record', record: second!.id }], { confirm: true })

    const fromPeer = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(source))
    for (const update of fromSlimmed) Y.applyUpdate(plain, update)
    Y.applyUpdate(slimmed, fromPeer)
    Y.applyUpdate(plain, fromPeer)
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(slimmed, Y.encodeStateVector(peer)))

    expect(Y.encodeStateAsUpdate(slimmed)).toEqual(Y.encodeStateAsUpdate(plain))
    expect(readable(slimmed)).toBe(readable(plain))
    expect(channelOf(plain).structure()).toEqual(data.structure())
    expect(channelOf(plain).read({ table: tasks.id })).toEqual(data.read({ table: tasks.id }))
    // A peer integrates the same items in another order, so its maps list their keys in another order.
    expect(Y.equalSnapshots(Y.snapshot(peer), Y.snapshot(slimmed))).toBe(true)
    expect(channelOf(peer).read({ table: tasks.id })).toEqual(data.read({ table: tasks.id }))
  })

  it('cuts the value arrays a change brings in once the change is made', () => {
    const doc = loaded(everything())
    slim(doc)
    const peer = loaded(doc)
    const data = channelOf(peer)
    const tasks = data.structure().tables.find((table) => table.name === 'Tasks')!
    const name = tasks.fields.find((field) => field.name === 'Name')!.id
    const before = Y.encodeStateVector(doc)
    data.change([{ op: 'add_record', table: tasks.id, values: { [name]: 'Arrived' } }])
    const arrived: Y.Item[] = []
    doc.once('afterTransaction', (tr: Y.Transaction) => {
      for (const [client, clock] of tr.afterState) {
        if (clock === (tr.beforeState.get(client) ?? 0)) continue
        const structs = doc.store.clients.get(client)!
        for (let index = Y.findIndexSS(structs, tr.beforeState.get(client) ?? 0); index < structs.length && structs[index]!.id.clock < clock; index++) {
          const struct = structs[index]!
          if (struct instanceof Y.Item && struct.content instanceof Y.ContentAny) arrived.push(struct)
        }
      }
    })
    const arrays = () => arrived.map((item) => (item.content as unknown as { arr: unknown[] }).arr)
    let seen: unknown[][] = []
    doc.once('afterTransaction', () => {
      seen = arrays()
    })
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, before))
    expect(arrived.length).toBeGreaterThan(2)
    arrays().forEach((arr, index) => {
      expect(arr).not.toBe(seen[index])
      expect(arr).toEqual(seen[index])
    })
  })
})

describe('the parts of Yjs that slimming relies on', () => {
  // Checked against yjs 13.6.32. If one of these fails, read `slim.ts` against the new Yjs before changing either.
  it('still holds them as slimming reads them', () => {
    const doc = new Y.Doc({ gc: true })
    const source = new Y.Doc()
    source.getMap('records').set('r1', 'value')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(source))

    expect(doc.store.clients).toBeInstanceOf(Map)
    const structs = doc.store.clients.get(source.clientID)!
    expect(Array.isArray(structs)).toBe(true)
    const item = structs[0]
    expect(item).toBeInstanceOf(Y.Item)
    expect((item as Y.Item).content).toBeInstanceOf(Y.ContentAny)
    expect(((item as Y.Item).content as unknown as { arr: unknown }).arr).toEqual(['value'])

    let cleaned: Y.Transaction | null = null
    doc.on('afterTransactionCleanup', (tr: Y.Transaction) => {
      cleaned = tr
    })
    doc.getMap('records').set('r2', 'x')
    expect(cleaned!.beforeState).toBeInstanceOf(Map)
    expect(cleaned!.afterState.get(doc.clientID)).toBeGreaterThan(cleaned!.beforeState.get(doc.clientID) ?? 0)
    expect(Y.findIndexSS(doc.store.clients.get(doc.clientID)!, 0)).toBe(0)
  })
})
