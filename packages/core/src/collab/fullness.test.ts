import { describe, expect, it, vi } from 'vitest'

vi.mock('yjs', async (original) => {
  const actual = await original<typeof import('yjs')>()
  return { ...actual, encodeStateAsUpdate: vi.fn(actual.encodeStateAsUpdate) }
})

import * as Y from 'yjs'
import { channelOf, type Change } from './channel'
import { CHANGE_TOO_LARGE, DOCUMENT_BACKSTOP, DOCUMENT_FULL, DOCUMENT_LIMIT, removesOnly, sizeOf } from './fullness'
import { isRemoval, makeAll, NoRoom, OperationError } from './operations'
import { setValue } from './records'

const encodes = vi.mocked(Y.encodeStateAsUpdate)
const encodedHere = (doc: Y.Doc) => encodes.mock.calls.filter(([encoded]) => encoded === doc).length

const COLLECTION_FULL = 'Its collection is full.'

/** A change only an agent's list names, which the typed layer takes all the same. */
const textChange = (change: Record<string, unknown>) => change as unknown as Change

/** A document holding one of everything a removal takes away, with the ids of each. */
function everything() {
  const doc = new Y.Doc()
  const data = channelOf(doc)
  const made = data.change([
    { op: 'add_table', name: 'Tasks', as: 'tasks' },
    { op: 'add_field', table: '@tasks', name: 'Name', kind: 'text', as: 'name' },
    { op: 'add_field', table: '@tasks', name: 'Notes', kind: 'richtext', as: 'notes' },
    { op: 'add_field', table: '@tasks', name: 'Status', kind: 'choice', choices: ['Open'], as: 'status' },
    { op: 'add_field', table: '@tasks', name: 'Next', kind: 'reference', as: 'next' },
    { op: 'add_field', table: '@tasks', name: 'When', kind: 'schedule', as: 'when' },
    { op: 'add_block', block: { kind: 'text' }, id: 'words' },
  ] as Change[])
  const id = (as: string) => made.find((each) => each.as === as)!.id
  const [tasks, name, notes, status, next, when] = ['tasks', 'name', 'notes', 'status', 'next', 'when'].map(id) as [string, string, string, string, string, string]
  data.change([{ op: 'change_field', field: next, target: tasks, several: true }])
  const choice = data.structure().tables[0]!.fields.find((field) => field.id === status)!.choices![0]!.id
  const [first, second] = data.change([
    { op: 'add_record', table: tasks, values: { [name]: 'Sweep', [notes]: 'Under the **bed**', [status]: choice, [when]: { start: '2026-01-01', repeat: { kind: 'daily', every: 1 } } } },
    { op: 'add_record', table: tasks, values: { [name]: 'Mop' } },
  ]).map((each) => each.id) as [string, string]
  data.change([
    { op: 'add_link', field: next, from: first, to: second },
    { op: 'set_outcome', record: first, field: when, scheduled: '2026-01-01', state: 'done' },
    textChange({ op: 'write_text', block: 'words', markdown: 'One two.\n\nThree.' }),
  ])
  return { doc, data, tasks, name, notes, status, next, when, choice, first, second }
}

/** What each removal is, made on its own: every one the channel lets through while a document or its collection is full. */
function removals(world: ReturnType<typeof everything>): [string, Change][] {
  const { tasks, name, notes, status, next, when, choice, first, second } = world
  return [
    ['deleting a record', { op: 'delete_record', record: second }],
    ['deleting a field', { op: 'delete_field', field: notes }],
    ['deleting a table', { op: 'delete_table', table: tasks }],
    ['deleting a block', { op: 'delete_block', block: 'words' }],
    ['deleting a choice', { op: 'delete_choice', choice }],
    ['removing a link', { op: 'remove_link', field: next, from: first, to: second }],
    ['clearing an outcome', { op: 'clear_outcome', record: first, field: when, scheduled: '2026-01-01' }],
    ['clearing values', { op: 'set_values', record: first, values: { [name]: null, [notes]: null, [status]: null, [next]: [], [when]: null } }],
    ['clearing text', textChange({ op: 'write_text', block: 'words', markdown: '' })],
    ['cutting words from text', textChange({ op: 'edit_text', block: 'words', find: ' two', replace: '' })],
  ]
}

/** The update a change makes, made on a copy of the document. */
function updateOf(doc: Y.Doc, change: Change): Uint8Array {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  const before = Y.encodeStateVector(copy)
  channelOf(copy).change([change], { confirm: true })
  return Y.encodeStateAsUpdate(copy, before)
}

/** A document holding a table with a text field and one record, whose value takes `bytes`, written as a document past its limit could have come to be. */
function filled(bytes: number, writer?: number) {
  const doc = new Y.Doc()
  if (writer !== undefined) doc.clientID = writer
  const data = channelOf(doc)
  const [table, field] = data.change([{ op: 'add_table', name: 'Notes', as: 't' }, { op: 'add_field', table: '@t', name: 'Text', kind: 'text' }]).map((each) => each.id) as [string, string]
  const [record] = data.change([{ op: 'add_record', table }]).map((each) => each.id) as [string]
  setValue(doc, record, field, 'a'.repeat(bytes))
  return { doc, data, table, field, record }
}

const refusal = (run: () => unknown) => {
  try {
    run()
  } catch (err) {
    return err instanceof NoRoom ? err.reason : err
  }
  return null
}

describe('which changes are removals', () => {
  it('counts deleting, removing and clearing, and nothing that adds, moves, renames, settles or restores', () => {
    const removing = ['delete_record', 'delete_field', 'delete_table', 'delete_block', 'delete_choice', 'remove_link', 'clear_outcome']
    for (const op of removing) expect(isRemoval({ op })).toBe(true)
    expect(isRemoval({ op: 'set_values', values: { a: null, b: '', c: [] } })).toBe(true)
    expect(isRemoval({ op: 'write_text', markdown: '' })).toBe(true)
    expect(isRemoval({ op: 'edit_text', find: 'x', replace: '' })).toBe(true)
    const adding = [
      'add_record', 'add_table', 'add_field', 'add_choice', 'add_link', 'add_block', 'duplicate_block', 'place_block', 'apply_template',
      'move_record', 'move_block', 'move_link', 'change_table', 'change_field', 'rename_choice', 'name_records_by', 'change_block', 'set_origin',
      'count', 'set_outcome', 'settle_conflict', 'restore_version', 'restore_record', 'restore_field', 'restore_removed_field',
    ]
    for (const op of adding) expect(isRemoval({ op })).toBe(false)
    expect(isRemoval({ op: 'set_values', values: { a: null, b: 'kept' } })).toBe(false)
    expect(isRemoval({ op: 'write_text', markdown: 'x' })).toBe(false)
    expect(isRemoval({ op: 'edit_text', find: 'x', replace: 'y' })).toBe(false)
  })

  it('makes an update of a few bytes that carries no new items for every removal a device sends, which a room tells apart for nothing', () => {
    const world = everything()
    for (const [what, change] of removals(world)) {
      const update = updateOf(world.doc, change)
      expect([what, Y.decodeUpdate(update).structs.length, removesOnly(update)]).toEqual([what, 0, true])
      expect([what, update.byteLength < 64]).toEqual([what, true])
    }
  })

  it('makes one item where a value is cleared by setting it to nothing, which a device clears with null instead', () => {
    const world = everything()
    const update = updateOf(world.doc, { op: 'set_values', record: world.first, values: { [world.name]: '' } })
    expect(Y.decodeUpdate(update).structs).toHaveLength(1)
    expect(removesOnly(update)).toBe(false)
  })

  it('makes one item where words cut from text join two paragraphs', () => {
    const world = everything()
    const update = updateOf(world.doc, textChange({ op: 'edit_text', block: 'words', find: 'o.\n\nThr', replace: '' }))
    expect(Y.decodeUpdate(update).structs).toHaveLength(1)
    expect(removesOnly(update)).toBe(false)
  })

  it('takes away at once what a removal frees', () => {
    const { doc, data, record } = filled(1024 * 1024)
    const before = Y.encodeStateAsUpdate(doc).byteLength
    data.change([{ op: 'delete_record', record }])
    expect(Y.encodeStateAsUpdate(doc).byteLength).toBeLessThan(before - 1024 * 1000)
  })
})

describe('how full a document is', () => {
  it('encodes nothing while a bound answers, from an empty document on', () => {
    const doc = new Y.Doc()
    const size = sizeOf(doc)
    encodes.mockClear()
    for (let at = 0; at < 20; at++) {
      doc.getText('t').insert(0, 'x'.repeat(100))
      expect(size.reaches(DOCUMENT_LIMIT)).toBe(false)
      expect(size.wouldPass(1000, DOCUMENT_LIMIT)).toBe(false)
    }
    expect(encodedHere(doc)).toBe(0)
    expect(size.bound()).toBeGreaterThanOrEqual(Y.encodeStateAsUpdate(doc).byteLength)
  })

  it('measures once a document it was not there to see from empty, and bounds what follows by that', () => {
    const doc = new Y.Doc()
    doc.getText('t').insert(0, 'x'.repeat(1000))
    encodes.mockClear()
    const size = sizeOf(doc)
    expect(size.reaches(DOCUMENT_LIMIT)).toBe(false)
    expect(size.reaches(DOCUMENT_LIMIT)).toBe(false)
    doc.getText('t').insert(0, 'y')
    expect(size.reaches(DOCUMENT_LIMIT)).toBe(false)
    expect(encodedHere(doc)).toBe(1)
  })

  it('bounds a document loaded before it was asked for by what it was loaded from, encoding nothing until a bound cannot answer', () => {
    const source = new Y.Doc()
    source.getText('t').insert(0, 'x'.repeat(1000))
    const update = Y.encodeStateAsUpdate(source)
    const doc = new Y.Doc()
    Y.applyUpdate(doc, update)
    encodes.mockClear()
    const size = sizeOf(doc)
    size.loadedFrom(update.byteLength)
    expect(size.bound()).toBe(update.byteLength)
    doc.getText('t').insert(0, 'y')
    expect(size.reaches(DOCUMENT_LIMIT)).toBe(false)
    expect(size.wouldPass(1000, DOCUMENT_LIMIT)).toBe(false)
    expect(encodedHere(doc)).toBe(0)
    expect(size.reaches(update.byteLength)).toBe(true)
    expect(encodedHere(doc)).toBe(1)
  })

  it('never calls a document full on a bound: one rewritten many times is measured, and is not', () => {
    const doc = new Y.Doc()
    const size = sizeOf(doc)
    const text = doc.getText('t')
    for (let at = 0; at < 7; at++) {
      doc.transact(() => {
        text.delete(0, text.length)
        text.insert(0, String(at).repeat(2 * 1024 * 1024))
      })
    }
    expect(size.bound()).toBeGreaterThan(DOCUMENT_LIMIT)
    expect(size.reaches(DOCUMENT_LIMIT)).toBe(false)
    expect(size.fullness()).toEqual({ bytes: Y.encodeStateAsUpdate(doc).byteLength, limit: DOCUMENT_LIMIT, full: false })
  })

  it('is full at its limit', () => {
    const { doc } = filled(DOCUMENT_LIMIT)
    expect(sizeOf(doc).fullness()).toMatchObject({ limit: DOCUMENT_LIMIT, full: true })
  })
})

describe('the channel onto a full document', () => {
  it('refuses anything but removals at its limit, saying removing makes room, and makes them', () => {
    const { doc, data, table, record } = filled(DOCUMENT_LIMIT)
    const adding: Change[] = [{ op: 'add_record', table }]
    expect(refusal(() => data.change(adding))).toBe(DOCUMENT_FULL)
    expect(data.whatIf(adding)).toEqual({ would: 'refuse', message: DOCUMENT_FULL, reason: DOCUMENT_FULL })
    expect(DOCUMENT_FULL).toMatch(/Remove something/)
    data.change([{ op: 'delete_record', record }])
    expect(sizeOf(doc).fullness().full).toBe(false)
    expect(data.change(adding)).toHaveLength(1)
  })

  it('refuses a list that is not all removals whole, and makes none of it', () => {
    const { data, table, record } = filled(DOCUMENT_LIMIT)
    expect(refusal(() => data.change([{ op: 'delete_record', record }, { op: 'add_record', table }]))).toBe(DOCUMENT_FULL)
    expect(data.read({ table })).toHaveLength(1)
  })

  it('refuses a change that would itself take the document past its limit, whole', () => {
    const { data, table, field } = filled(1000)
    const big: Change[] = [{ op: 'add_record', table, values: { [field]: 'b'.repeat(DOCUMENT_LIMIT / 2) } }, { op: 'add_record', table, values: { [field]: 'c'.repeat(DOCUMENT_LIMIT / 2) } }]
    expect(refusal(() => data.change(big))).toBe(CHANGE_TOO_LARGE)
    expect(data.whatIf(big)).toMatchObject({ would: 'refuse', reason: CHANGE_TOO_LARGE })
    expect(data.read({ table })).toHaveLength(1)
  })

  it('never lets what it makes take a document past its limit', () => {
    const { doc, data, table, field } = filled(DOCUMENT_LIMIT - 20_000)
    let refused: unknown = null
    while (refused === null) refused = refusal(() => data.change([{ op: 'add_record', table, values: { [field]: 'd'.repeat(900) } }]))
    expect(refused).toBe(CHANGE_TOO_LARGE)
    expect(Y.encodeStateAsUpdate(doc).byteLength).toBeLessThanOrEqual(DOCUMENT_LIMIT)
    expect(Y.encodeStateAsUpdate(doc).byteLength).toBeGreaterThan(DOCUMENT_LIMIT - 2000)
  })
})

describe('what a list adds, measured without a copy of the document', () => {
  const WRITER = 77

  /** A document whose contents and the update `list` sends together take the limit and `past` bytes more, and that list. */
  function atTheLimit(past: number) {
    const listFor = (world: ReturnType<typeof filled>): Change[] => [{ op: 'add_record', table: world.table, values: { [world.field]: 'e'.repeat(500) } }]
    const sends = (world: ReturnType<typeof filled>) => {
      const copy = new Y.Doc()
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(world.doc))
      copy.clientID = WRITER
      const sent: Uint8Array[] = []
      copy.on('update', (update: Uint8Array) => sent.push(update))
      // Made past the channel, which would refuse it on the copy as on the document.
      copy.transact(() => makeAll(copy, listFor(world), {}))
      return Y.encodeStateAsUpdate(world.doc).byteLength + sent[0]!.byteLength
    }
    const probe = filled(DOCUMENT_LIMIT - 5000, WRITER)
    const world = filled(DOCUMENT_LIMIT - 5000 + DOCUMENT_LIMIT + past - sends(probe), WRITER)
    expect(sends(world)).toBe(DOCUMENT_LIMIT + past)
    return { ...world, list: listFor(world) }
  }

  it.each([
    ['as it was last measured', true],
    ['changed since it was last measured', false],
  ])('makes a list that takes a document %s exactly to its limit, and refuses one that takes it a byte past', (_, measured) => {
    for (const past of [0, 1]) {
      const { doc, data, table, list } = atTheLimit(past)
      if (measured) sizeOf(doc).exact()
      else expect(sizeOf(doc).known()).toBeNull()
      expect(data.whatIf(list)).toMatchObject({ would: past > 0 ? 'refuse' : 'go_through' })
      expect(refusal(() => data.change(list))).toBe(past > 0 ? CHANGE_TOO_LARGE : null)
      expect(data.read({ table })).toHaveLength(past > 0 ? 1 : 2)
      expect(Y.encodeStateAsUpdate(doc).byteLength).toBeLessThanOrEqual(DOCUMENT_LIMIT)
    }
  })
})

describe('the channel onto a document in a full collection', () => {
  it('refuses anything but removals with the reason its caller gives, and makes them', () => {
    const world = everything()
    const data = channelOf(world.doc, () => ({ collectionFull: COLLECTION_FULL }))
    const adding: Change[] = [{ op: 'add_record', table: world.tasks }]
    expect(refusal(() => data.change(adding))).toBe(COLLECTION_FULL)
    expect(data.whatIf(adding)).toEqual({ would: 'refuse', message: COLLECTION_FULL, reason: COLLECTION_FULL })
    expect(refusal(() => data.change([{ op: 'move_record', record: world.second, index: 0 }]))).toBe(COLLECTION_FULL)
    expect(refusal(() => data.change([{ op: 'change_table', table: world.tasks, name: 'Chores' }]))).toBe(COLLECTION_FULL)
    data.change([{ op: 'delete_record', record: world.second }], { confirm: true })
    expect(data.read({ table: world.tasks }).map((record) => record.id)).toEqual([world.first])
  })

  it('makes every kind of removal', () => {
    for (const [what] of removals(everything())) {
      const world = everything()
      const change = removals(world).find(([each]) => each === what)![1]
      const data = channelOf(world.doc, () => ({ collectionFull: COLLECTION_FULL }))
      expect([what, refusal(() => data.change([change], { confirm: true }))]).toEqual([what, null])
    }
  })

  it('answers any other refusal of a list of removals as it would anyway', () => {
    const data = channelOf(everything().doc, () => ({ collectionFull: COLLECTION_FULL }))
    expect(() => data.change([{ op: 'delete_record', record: 'nobody' }])).toThrow(OperationError)
  })
})

describe('a removal a room taking only removals would drop', () => {
  const carrying = (world: ReturnType<typeof everything>): Change[] => [
    { op: 'set_values', record: world.first, values: { [world.name]: '' } },
    textChange({ op: 'edit_text', block: 'words', find: 'o.\n\nThr', replace: '' }),
  ]

  it('is refused while the collection is full, in its words, and the same removal written without an item is made', () => {
    const world = everything()
    const data = channelOf(world.doc, () => ({ collectionFull: COLLECTION_FULL }))
    for (const change of carrying(world)) {
      expect(refusal(() => data.change([change]))).toBe(COLLECTION_FULL)
      expect(data.whatIf([change])).toMatchObject({ would: 'refuse', reason: COLLECTION_FULL })
    }
    expect(data.read({ record: world.first })[0]!.values[world.name]).toBe('Sweep')
    data.change([{ op: 'set_values', record: world.first, values: { [world.name]: null } }])
    expect(data.read({ record: world.first })[0]!.values[world.name]).toBeUndefined()
  })

  it('is refused at the backstop, and made short of it, where a room takes every change', () => {
    const world = everything()
    const [change] = carrying(world)
    setValue(world.doc, world.second, world.name, 'a'.repeat(DOCUMENT_LIMIT))
    expect(refusal(() => world.data.whatIf([change!]))).toBeNull()
    expect(world.data.whatIf([change!])).toMatchObject({ would: 'go_through' })
    setValue(world.doc, world.second, world.name, 'a'.repeat(DOCUMENT_BACKSTOP))
    expect(refusal(() => world.data.change([change!]))).toBe(DOCUMENT_FULL)
    world.data.change([{ op: 'set_values', record: world.first, values: { [world.name]: null } }])
    expect(world.data.read({ record: world.first })[0]!.values[world.name]).toBeUndefined()
  })
})
