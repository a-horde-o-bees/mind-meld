import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { nest } from '../lib/nest'
import {
  addTable,
  deleteTable,
  inTable,
  levelRecords,
  listTables,
  referrers,
  referringFields,
  setFieldListed,
  getField,
  setFieldOwned,
  renameTable,
  setFieldTarget,
  tableOf,
  RefusedChange,
  addChoice,
  addLink,
  clearOutcome,
  countBy,
  duplicates,
  setCalculation,
  setFieldUnique,
  setFieldKind,
  setFieldRules,
  addConflict,
  deleteChoice,
  deleteField,
  deleteRecord,
  getRecord,
  nameField,
  setNameField,
  valuesOf,
  listChoices,
  listLinks,
  listOutcomes,
  lossOf,
  moveField,
  moveLink,
  moveRecord,
  moveInOutline,
  moveShown,
  nests,
  rememberedName,
  removeLink,
  renameField,
  richText,
  setFieldHidden,
  setFieldSeveral,
  holds,
  setOutcome,
  setPerson,
  setValue,
} from './records'
import * as stored from './records'
import { UNSETTLED } from '../lib/unsettled'
import { addField, addRecord, listFields, listRecords, THINGS } from './things'

/** Two devices that start from the same state and then work offline. */
function pair(seed: (doc: Y.Doc) => void = () => {}): [Y.Doc, Y.Doc] {
  const a = new Y.Doc()
  seed(a)
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  return [a, b]
}

function sync(a: Y.Doc, b: Y.Doc): void {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
}

const names = (doc: Y.Doc, parent: string = THINGS) => listFields(doc, parent).map((field) => field.name)

describe('fields', () => {
  it('lists fields in the order they were added', () => {
    const doc = new Y.Doc()
    addField(doc, { name: 'Title', kind: 'text' })
    addField(doc, { name: 'Done', kind: 'checkbox' })
    addField(doc, { name: 'Due', kind: 'date' })
    expect(names(doc)).toEqual(['Title', 'Done', 'Due'])
  })

  it('keeps both fields when two devices add one offline', () => {
    const [a, b] = pair((doc) => addField(doc, { name: 'Title', kind: 'text' }))
    addField(a, { name: 'Cost', kind: 'number' })
    addField(b, { name: 'Due', kind: 'date' })
    sync(a, b)
    expect(names(a)).toEqual(names(b))
    expect(new Set(names(a))).toEqual(new Set(['Title', 'Cost', 'Due']))
  })

  it('lands an offline edit in the right field after a rename and a move', () => {
    let title = ''
    let record = ''
    const [a, b] = pair((doc) => {
      title = addField(doc, { name: 'Title', kind: 'text' }).id
      addField(doc, { name: 'Notes', kind: 'text' })
      record = addRecord(doc).id
    })
    renameField(a, title, 'Name')
    moveField(a, title, 1)
    setValue(b, record, title, 'written offline')
    sync(a, b)
    expect(names(a)).toEqual(['Notes', 'Name'])
    expect(getRecord(a, record)!.values[title]).toBe('written offline')
  })

  it('keeps the values of a hidden field', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Cost', kind: 'number' })
    const record = addRecord(doc, { values: { [field.id]: 4 } })
    setFieldHidden(doc, field.id, true)
    expect(listFields(doc)).toEqual([])
    expect(listFields(doc, THINGS, { includeHidden: true })).toHaveLength(1)
    setFieldHidden(doc, field.id, false)
    expect(getRecord(doc, record.id)!.values[field.id]).toBe(4)
  })

  it('deletes a field with its values and its choices', () => {
    const doc = new Y.Doc()
    const status = addField(doc, { name: 'Status', kind: 'choice' })
    const open = addChoice(doc, status.id, 'Open')
    const record = addRecord(doc, { values: { [status.id]: open.id } })

    deleteField(doc, status.id)

    expect(listFields(doc, THINGS, { includeHidden: true })).toEqual([])
    expect(listChoices(doc, status.id)).toEqual([])
    expect(getRecord(doc, record.id)!.values).toEqual({})
  })

  it('reads a list field an older document still stores as no field, and lists none of its items', () => {
    const doc = new Y.Doc()
    const title = addField(doc, { name: 'Title', kind: 'text' })
    const record = addRecord(doc, { values: { [title.id]: 'kept' } })
    const list = new Y.Map<unknown>([['name', 'Steps'], ['kind', 'list'], ['order', 'a1']])
    const item = new Y.Map<unknown>([['$order', 'a0'], ['$parent', record.id], ['$field', 'steps']])
    doc.getMap('fields').set('steps', list)
    doc.getMap('records').set('item', item)

    expect(names(doc)).toEqual(['Title'])
    expect(listRecords(doc).map((each) => each.values)).toEqual([{ [title.id]: 'kept' }])
    expect(() => addField(doc, { name: 'Step', kind: 'text', parent: 'steps' })).toThrow(RefusedChange)
    expect(() => addRecord(doc, { parent: { record: record.id, field: 'steps' } })).toThrow(RefusedChange)
  })

  it('refuses fields under anything but a table', () => {
    const doc = new Y.Doc()
    const title = addField(doc, { name: 'Title', kind: 'text' })
    expect(() => addField(doc, { name: 'Inner', kind: 'text', parent: title.id })).toThrow(RefusedChange)
  })
})

describe('values', () => {
  it('refuses a value that does not fit the field', () => {
    const doc = new Y.Doc()
    const cost = addField(doc, { name: 'Cost', kind: 'number' })
    const due = addField(doc, { name: 'Due', kind: 'date' })
    const status = addField(doc, { name: 'Status', kind: 'choice' })
    const record = addRecord(doc)
    expect(() => setValue(doc, record.id, cost.id, 'four')).toThrow(RefusedChange)
    expect(() => setValue(doc, record.id, cost.id, Number.NaN)).toThrow(RefusedChange)
    expect(() => setValue(doc, record.id, due.id, '2026-13-40')).toThrow(RefusedChange)
    expect(() => setValue(doc, record.id, due.id, '2026-02-30')).toThrow(RefusedChange)
    expect(() => setValue(doc, record.id, due.id, 'tomorrow')).toThrow(RefusedChange)
    expect(() => setValue(doc, record.id, status.id, 'not-a-choice')).toThrow(RefusedChange)
    expect(() => setValue(doc, record.id, 'missing', 'x')).toThrow(RefusedChange)
    const linked = addField(doc, { name: 'See also', kind: 'document' })
    expect(() => setValue(doc, record.id, linked.id, 'https://example.com/#/c/document/abc')).toThrow(RefusedChange)
    expect(() => setValue(doc, record.id, linked.id, 'collection_abc')).toThrow(RefusedChange)
    setValue(doc, record.id, linked.id, 'document_abc')
    setValue(doc, record.id, linked.id, null)
    const site = addField(doc, { name: 'Site', kind: 'link' })
    expect(() => setValue(doc, record.id, site.id, 'javascript:alert(1)')).toThrow(RefusedChange)
    expect(() => setValue(doc, record.id, site.id, 'not a link')).toThrow(RefusedChange)
    setValue(doc, record.id, site.id, 'https://example.com/page')
    setValue(doc, record.id, due.id, '2026-12-05')
    expect(getRecord(doc, record.id)!.values).toEqual({
      [due.id]: '2026-12-05',
      [site.id]: 'https://example.com/page',
    })
  })

  it('reads a value another client wrote in the wrong shape as empty', () => {
    const doc = new Y.Doc()
    const cost = addField(doc, { name: 'Cost', kind: 'number' })
    const record = addRecord(doc)
    doc.getMap<Y.Map<unknown>>('records').get(record.id)!.set(cost.id, 'four')
    expect(getRecord(doc, record.id)!.values).toEqual({})
  })

  it('stores nothing on a record for a field it has no value in', () => {
    const doc = new Y.Doc()
    const title = addField(doc, { name: 'Title', kind: 'text' })
    const record = addRecord(doc, { values: { [title.id]: 'x' } })
    const stored = () => [...doc.getMap<Y.Map<unknown>>('records').get(record.id)!.keys()].filter((key) => !key.startsWith('$'))

    const done = addField(doc, { name: 'Done', kind: 'checkbox' })
    addField(doc, { name: 'Cost', kind: 'number' })
    expect(stored()).toEqual([title.id])

    setValue(doc, record.id, done.id, true)
    setValue(doc, record.id, done.id, null)
    setValue(doc, record.id, title.id, null)
    expect(stored()).toEqual([])
    expect(addRecord(doc, { values: { [title.id]: null } }).values).toEqual({ [title.id]: null })
    expect([...doc.getMap<Y.Map<unknown>>('records').values()].every((entry) => !entry.has(title.id))).toBe(true)
  })

  it('clears a value set to null', () => {
    const doc = new Y.Doc()
    const title = addField(doc, { name: 'Title', kind: 'text' })
    const record = addRecord(doc, { values: { [title.id]: 'x' } })
    setValue(doc, record.id, title.id, null)
    expect(getRecord(doc, record.id)!.values).toEqual({})
  })

  it('reads a deleted choice as empty, even when it was picked offline', () => {
    let status = ''
    let open = ''
    let record = ''
    const [a, b] = pair((doc) => {
      status = addField(doc, { name: 'Status', kind: 'choice' }).id
      open = addChoice(doc, status, 'Open').id
      record = addRecord(doc).id
    })
    deleteChoice(a, open)
    setValue(b, record, status, open)
    sync(a, b)
    expect(getRecord(a, record)!.values).toEqual({})
    expect(getRecord(b, record)!.values).toEqual({})
  })
})

describe('records', () => {
  it('keeps every record when two devices reorder offline', () => {
    const ids: string[] = []
    const [a, b] = pair((doc) => {
      for (let i = 0; i < 4; i += 1) ids.push(addRecord(doc).id)
    })
    moveRecord(a, ids[0]!, 3)
    moveRecord(b, ids[3]!, 0)
    sync(a, b)
    const merged = listRecords(a).map((record) => record.id)
    expect(merged).toEqual(listRecords(b).map((record) => record.id))
    expect(merged).toEqual([ids[3], ids[1], ids[2], ids[0]])
  })

  it('keeps both first records of a table added offline', () => {
    let steps = ''
    let step = ''
    const [a, b] = pair((doc) => {
      steps = addTable(doc, 'Steps').id
      step = addField(doc, { name: 'Step', kind: 'text', parent: steps }).id
    })
    addRecord(a, { parent: inTable(steps), values: { [step]: 'from a' } })
    addRecord(b, { parent: inTable(steps), values: { [step]: 'from b' } })
    sync(a, b)
    const merged = listRecords(a, inTable(steps)).map((record) => record.values[step])
    expect(new Set(merged)).toEqual(new Set(['from a', 'from b']))
    expect(listRecords(a)).toEqual([])
  })

  it("refuses a field of one table on another table's record", () => {
    const doc = new Y.Doc()
    const title = addField(doc, { name: 'Title', kind: 'text' })
    const steps = addTable(doc, 'Steps')
    const step = addField(doc, { name: 'Step', kind: 'text', parent: steps.id })
    const task = addRecord(doc)
    const item = addRecord(doc, { parent: inTable(steps.id) })
    expect(() => setValue(doc, item.id, title.id, 'x')).toThrow(RefusedChange)
    expect(() => setValue(doc, task.id, step.id, 'x')).toThrow(RefusedChange)
  })

  it('keeps order keys short as records are added at the end', () => {
    const doc = new Y.Doc()
    const orders: string[] = []
    for (let i = 0; i < 1000; i += 1) orders.push(addRecord(doc).order)
    expect(Math.max(...orders.map((order) => order.length))).toBeLessThanOrEqual(3)
    expect(listRecords(doc).map((record) => record.order)).toEqual(orders)
  })

  it('keeps order keys short as records are moved to the start', () => {
    const doc = new Y.Doc()
    const ids: string[] = []
    for (let i = 0; i < 1000; i += 1) {
      const id = addRecord(doc).id
      moveRecord(doc, id, 0)
      ids.unshift(id)
    }
    const listed = listRecords(doc)
    expect(listed.map((record) => record.id)).toEqual(ids)
    expect(Math.max(...listed.map((record) => record.order.length))).toBeLessThanOrEqual(3)
  })
})

describe('nesting by a reference to the same table', () => {
  const items = (doc: Y.Doc) => {
    const table = addTable(doc, 'Items').id
    const under = addField(doc, { name: 'Under', kind: 'reference', parent: table }).id
    setFieldTarget(doc, under, table)
    const add = (above: string | null = null) => addRecord(doc, { parent: inTable(table), values: above === null ? {} : { [under]: above } }).id
    return { table, under, add }
  }
  // Where each record is drawn: under another, at the top, or at the top of a circle that closes under another.
  const drawn = (doc: Y.Doc, table: string, under: string) =>
    Object.fromEntries(nest(listRecords(doc, inTable(table)), under).map((record) => [record.id, record.closes === null ? record.under : `closes under ${record.closes}`]))

  it('nests to any depth by what each record points at, and stores nothing else about it', () => {
    const doc = new Y.Doc()
    const { table, under, add } = items(doc)
    const a = add()
    const b = add(a)
    const c = add(b)
    const d = add()
    setValue(doc, d, under, c)
    expect(drawn(doc, table, under)).toEqual({ [a]: null, [b]: a, [c]: b, [d]: c })
    expect(nest(listRecords(doc, inTable(table)), null).every((record) => record.under === null)).toBe(true)
  })

  it('says which fields a block can nest by', () => {
    const doc = new Y.Doc()
    const { table, under } = items(doc)
    const other = addTable(doc, 'Other').id
    const away = addField(doc, { name: 'Away', kind: 'reference', parent: table }).id
    setFieldTarget(doc, away, other)
    const many = addField(doc, { name: 'Many', kind: 'reference', parent: table }).id
    setFieldTarget(doc, many, table)
    setFieldSeveral(doc, many, true)
    const unset = addField(doc, { name: 'Unset', kind: 'reference', parent: table }).id
    const title = addField(doc, { name: 'Title', kind: 'text', parent: table }).id
    expect([under, away, many, unset, title].map((id) => nests(getField(doc, id)!))).toEqual([true, false, false, false, false])
  })

  it('accepts a record under itself or under what is under it, since a loop is drawn and never refused', () => {
    const doc = new Y.Doc()
    const { table, under, add } = items(doc)
    const a = add()
    const b = add(a)
    const c = add(b)
    setValue(doc, a, under, c)
    expect(drawn(doc, table, under)).toEqual({ [a]: `closes under ${c}`, [b]: a, [c]: b })
    setValue(doc, a, under, a)
    expect(drawn(doc, table, under)).toEqual({ [a]: `closes under ${a}`, [b]: a, [c]: b })
  })

  it('refuses to put a record under one from another table', () => {
    const doc = new Y.Doc()
    const { under, add } = items(doc)
    const step = addRecord(doc, { parent: inTable(addTable(doc, 'Steps').id) })
    expect(() => setValue(doc, add(), under, step.id)).toThrow(RefusedChange)
  })

  it('keeps a loop made by two offline moves, and draws it the same on both devices', () => {
    let ids = { table: '', under: '', x: '', y: '', child: '' }
    const [a, b] = pair((doc) => {
      const { table, under, add } = items(doc)
      const x = add()
      const y = add()
      ids = { table, under, x, y, child: add(x) }
    })
    setValue(a, ids.x, ids.under, ids.y)
    setValue(b, ids.y, ids.under, ids.x)
    sync(a, b)
    expect(drawn(a, ids.table, ids.under)).toEqual(drawn(b, ids.table, ids.under))
    expect(drawn(a, ids.table, ids.under)).toEqual({ [ids.x]: `closes under ${ids.y}`, [ids.y]: ids.x, [ids.child]: ids.x })
    // Nothing is flagged or lifted in storage: both moves are still what the records hold.
    expect(getRecord(a, ids.x)!.values[ids.under]).toBe(ids.y)
    expect(getRecord(a, ids.y)!.values[ids.under]).toBe(ids.x)
  })

  it('stands a record at the top when the one it was moved under offline was deleted meanwhile', () => {
    let ids = { table: '', under: '', target: '', moved: '' }
    const [a, b] = pair((doc) => {
      const { table, under, add } = items(doc)
      ids = { table, under, target: add(), moved: add() }
    })
    deleteRecord(a, ids.target)
    setValue(b, ids.moved, ids.under, ids.target)
    sync(a, b)
    expect(drawn(a, ids.table, ids.under)).toEqual({ [ids.moved]: null })
    expect(drawn(b, ids.table, ids.under)).toEqual(drawn(a, ids.table, ids.under))
  })

  it('deletes what is nested under a record only where the field says its record belongs', () => {
    const doc = new Y.Doc()
    const { table, under, add } = items(doc)
    const a = add()
    const b = add(a)
    const c = add(b)
    const kept = add()
    deleteRecord(doc, c)
    expect(listRecords(doc, inTable(table)).map((record) => record.id)).toEqual([a, b, kept])
    deleteRecord(doc, b)
    expect(listRecords(doc, inTable(table)).map((record) => record.id)).toEqual([a, kept])

    setFieldOwned(doc, under, true)
    const b2 = add(a)
    add(b2)
    deleteRecord(doc, a)
    expect(listRecords(doc, inTable(table)).map((record) => record.id)).toEqual([kept])
  })

  it('orders a record among all the records of its table', () => {
    const doc = new Y.Doc()
    const { table, add } = items(doc)
    const a = add()
    const first = add(a)
    const between = add()
    const second = add(a)
    moveRecord(doc, second, 1)
    expect(listRecords(doc, inTable(table)).map((record) => record.id)).toEqual([a, second, first, between])
  })
})

describe('references that hold several', () => {
  const edges = (doc: Y.Doc, field: string) => listLinks(doc, field).map((link) => `${link.from}>${link.to}`).sort()

  /** A reference field that holds several records: of a table's records pointing at another's, or of the test table's pointing back at themselves. */
  const severalField = (doc: Y.Doc, name: string, parent?: string, target: string = THINGS) => {
    const field = addField(doc, { name, kind: 'reference', ...(parent ? { parent } : {}) }).id
    setFieldTarget(doc, field, target)
    setFieldSeveral(doc, field, true)
    return field
  }

  function graph() {
    const ids = { field: '', a: '', b: '', c: '' }
    const docs = pair((doc) => {
      ids.field = severalField(doc, 'Depends on')
      ids.a = addRecord(doc).id
      ids.b = addRecord(doc).id
      ids.c = addRecord(doc).id
    })
    return { ids, docs }
  }

  it('allows loops and several links into one record', () => {
    const { ids, docs: [doc] } = graph()
    addLink(doc, ids.field, ids.a, ids.c)
    addLink(doc, ids.field, ids.b, ids.c)
    addLink(doc, ids.field, ids.c, ids.a)
    addLink(doc, ids.field, ids.a, ids.a)
    expect(listLinks(doc, ids.field)).toHaveLength(4)
  })

  it('reads on the record as the records it points at, in order, and is no single value', () => {
    const { ids, docs: [doc] } = graph()
    addLink(doc, ids.field, ids.a, ids.c)
    addLink(doc, ids.field, ids.a, ids.b)
    const a = getRecord(doc, ids.a)!
    expect(a.links).toEqual({ [ids.field]: [ids.c, ids.b] })
    expect(ids.field in a.values).toBe(false)
    expect([holds(a, ids.field, ids.b), holds(a, ids.field, ids.a)]).toEqual([true, false])
    expect(getRecord(doc, ids.b)!.links).toBeUndefined()
    expect(() => setValue(doc, ids.a, ids.field, ids.b)).toThrow(RefusedChange)
  })

  it('starts a new record with a link where one is given as its value', () => {
    const { ids, docs: [doc] } = graph()
    const made = addRecord(doc, { values: { [ids.field]: ids.a } })
    expect(made.links).toEqual({ [ids.field]: [ids.a] })
    expect(getRecord(doc, made.id)!.links).toEqual({ [ids.field]: [ids.a] })
    expect(() => addRecord(doc, { values: { [ids.field]: 'nowhere' } })).toThrow(RefusedChange)
  })

  it('keeps links added offline on two devices, and combines the same link into one', () => {
    const { ids, docs: [a, b] } = graph()
    addLink(a, ids.field, ids.a, ids.b)
    addLink(b, ids.field, ids.a, ids.c)
    addLink(b, ids.field, ids.a, ids.b)
    sync(a, b)
    expect(edges(a, ids.field)).toEqual([`${ids.a}>${ids.b}`, `${ids.a}>${ids.c}`].sort())
    removeLink(a, ids.field, ids.a, ids.b)
    sync(a, b)
    expect(edges(b, ids.field)).toEqual([`${ids.a}>${ids.c}`])
  })

  it('drops the links of a deleted record, and hides one linked offline to a record deleted meanwhile', () => {
    const { ids, docs: [a, b] } = graph()
    addLink(a, ids.field, ids.a, ids.b)
    sync(a, b)
    deleteRecord(a, ids.b)
    addLink(b, ids.field, ids.c, ids.b)
    sync(a, b)
    expect(a.getMap('links').size).toBe(1)
    expect(listLinks(a, ids.field)).toEqual([])
    expect(getRecord(a, ids.c)!.links).toBeUndefined()
  })

  it('orders the links from one record, and keeps the order through a concurrent add', () => {
    const { ids, docs: [a, b] } = graph()
    const extra = addRecord(a).id
    sync(a, b)
    addLink(a, ids.field, ids.a, ids.b)
    addLink(a, ids.field, ids.a, ids.c)
    sync(a, b)
    moveLink(a, ids.field, ids.a, ids.c, 0)
    addLink(b, ids.field, ids.a, extra)
    sync(a, b)
    const targets = (doc: Y.Doc) => listLinks(doc, ids.field).map((link) => link.to)
    expect(targets(a)).toEqual([ids.c, ids.b, extra])
    expect(targets(b)).toEqual(targets(a))
  })

  it.todo('orders the links arriving at one record, with a second key owned by the target')
  it.todo('groups, filters and sorts records by a reference that holds several')

  it('links a record of its own table to records of the table it points at, and nothing else', () => {
    const doc = new Y.Doc()
    const steps = addTable(doc, 'Steps').id
    const tools = addTable(doc, 'Tools').id
    const uses = severalField(doc, 'Uses', steps, tools)
    const one = addField(doc, { name: 'Main tool', kind: 'reference', parent: steps }).id
    setFieldTarget(doc, one, tools)
    const step = addRecord(doc, { parent: inTable(steps) }).id
    const tool = addRecord(doc, { parent: inTable(tools) }).id
    addLink(doc, uses, step, tool)
    expect(edges(doc, uses)).toEqual([`${step}>${tool}`])
    expect(() => addLink(doc, uses, step, step)).toThrow(RefusedChange)
    expect(() => addLink(doc, uses, tool, tool)).toThrow(RefusedChange)
    expect(() => addLink(doc, one, step, tool)).toThrow(RefusedChange)
  })

  it('lists who points at a record, and counts and adds them up, once for each link', () => {
    const doc = new Y.Doc()
    const people = addTable(doc, 'People').id
    const tasks = addTable(doc, 'Tasks').id
    const who = severalField(doc, 'Assigned to', tasks, people)
    const hours = addField(doc, { name: 'Hours', kind: 'number', parent: tasks }).id
    const count = addField(doc, { name: 'Tasks', kind: 'calculated', parent: people }).id
    const total = addField(doc, { name: 'Hours', kind: 'calculated', parent: people }).id
    setCalculation(doc, count, { over: who, sum: null })
    setCalculation(doc, total, { over: who, sum: hours })
    const [ada, bo] = [addRecord(doc, { parent: inTable(people) }).id, addRecord(doc, { parent: inTable(people) }).id]
    const both = addRecord(doc, { parent: inTable(tasks), values: { [hours]: 3 } }).id
    const hers = addRecord(doc, { parent: inTable(tasks), values: { [hours]: 2 } }).id
    addLink(doc, who, both, ada)
    addLink(doc, who, both, bo)
    addLink(doc, who, hers, ada)

    expect(referrers(doc, who, ada).placed.map((record) => record.id)).toEqual([both, hers])
    expect(referrers(doc, who, bo).placed.map((record) => record.id)).toEqual([both])
    expect(getRecord(doc, ada)!.values).toMatchObject({ [count]: 2, [total]: 5 })
    expect(getRecord(doc, bo)!.values).toMatchObject({ [count]: 1, [total]: 3 })
  })

  it('deletes a record that belongs to several only once the last of them is deleted', () => {
    const doc = new Y.Doc()
    const people = addTable(doc, 'People').id
    const tasks = addTable(doc, 'Tasks').id
    const who = severalField(doc, 'Assigned to', tasks, people)
    setFieldOwned(doc, who, true)
    const title = addField(doc, { name: 'Title', kind: 'text', parent: tasks }).id
    const [ada, bo] = [addRecord(doc, { parent: inTable(people) }).id, addRecord(doc, { parent: inTable(people) }).id]
    const both = addRecord(doc, { parent: inTable(tasks), values: { [title]: 'Both' } }).id
    const hers = addRecord(doc, { parent: inTable(tasks), values: { [title]: 'Hers' } }).id
    addLink(doc, who, both, ada)
    addLink(doc, who, both, bo)
    addLink(doc, who, hers, ada)

    // Hers goes with Ada, and the one they share stays and loses its link to her.
    expect(lossOf(doc, { record: ada })).toEqual({ records: 1, belonging: 1, values: 1, stopped: [] })
    deleteRecord(doc, ada)
    expect(listRecords(doc, inTable(tasks)).map((record) => [record.id, record.links?.[who]])).toEqual([[both, [bo]]])
    expect(lossOf(doc, { record: bo })).toEqual({ records: 1, belonging: 1, values: 0, stopped: [] })
    deleteRecord(doc, bo)
    expect(listRecords(doc, inTable(tasks))).toEqual([])
  })

  it('turns the one record each held into its only link when the field starts holding several', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Depends on', kind: 'reference' }).id
    setFieldTarget(doc, field, THINGS)
    const a = addRecord(doc).id
    const b = addRecord(doc, { values: { [field]: a } }).id
    setFieldSeveral(doc, field, true)
    expect(getField(doc, field)!.several).toBe(true)
    expect(getRecord(doc, b)).toMatchObject({ values: {}, links: { [field]: [a] } })
    expect(getRecord(doc, a)!.links).toBeUndefined()
  })

  it('keeps the first each pointed at and removes the rest when the field goes back to holding one', () => {
    const { ids, docs: [doc] } = graph()
    addLink(doc, ids.field, ids.a, ids.c)
    addLink(doc, ids.field, ids.a, ids.b)
    addLink(doc, ids.field, ids.b, ids.a)
    expect(lossOf(doc, { trim: ids.field }).values).toBe(1)

    setFieldSeveral(doc, ids.field, false)
    expect(getRecord(doc, ids.a)).toMatchObject({ values: { [ids.field]: ids.c } })
    expect(getRecord(doc, ids.b)).toMatchObject({ values: { [ids.field]: ids.a } })
    expect(getRecord(doc, ids.c)!.values).toEqual({})
    expect(getRecord(doc, ids.a)!.links).toBeUndefined()

    // What was removed does not come back when several is turned on again.
    setFieldSeveral(doc, ids.field, true)
    expect(edges(doc, ids.field)).toEqual([`${ids.a}>${ids.c}`, `${ids.b}>${ids.a}`].sort())
    expect(lossOf(doc, { trim: ids.field }).values).toBe(0)
  })

  it('is part of the configuration of reference fields only', () => {
    const doc = new Y.Doc()
    const title = addField(doc, { name: 'Title', kind: 'text' }).id
    expect(() => setFieldSeveral(doc, title, true)).toThrow(RefusedChange)
  })

  it('reads a relation field an older document still stores as no field', () => {
    const doc = new Y.Doc()
    doc.getMap('fields').set('related', new Y.Map<unknown>([['name', 'Related'], ['kind', 'relation'], ['order', 'a1']]))
    const a = addRecord(doc).id
    doc.getMap('links').set(`related|${a}|${a}`, 'a0')
    expect(names(doc)).toEqual([])
    expect(listLinks(doc, 'related')).toEqual([])
    expect(getRecord(doc, a)!.links).toBeUndefined()
  })
})

describe('schedules', () => {
  const pattern = '{"start":"2026-01-01","repeat":{"kind":"daily","every":1}}'

  function scheduled() {
    const ids = { field: '', record: '' }
    const docs = pair((doc) => {
      ids.field = addField(doc, { name: 'When', kind: 'schedule' }).id
      ids.record = addRecord(doc, { values: { [ids.field]: pattern } }).id
    })
    return { ids, docs }
  }

  it('stores a schedule and refuses what is not one', () => {
    const { ids, docs: [doc] } = scheduled()
    expect(getRecord(doc, ids.record)!.values[ids.field]).toBe(pattern)
    expect(() => setValue(doc, ids.record, ids.field, '{"start":"someday"}')).toThrow(RefusedChange)
  })

  it('combines the same occurrence completed on two offline devices into one', () => {
    const { ids, docs: [a, b] } = scheduled()
    setOutcome(a, ids.field, ids.record, { scheduled: '2026-01-01', state: 'done', on: '2026-01-01' })
    setOutcome(b, ids.field, ids.record, { scheduled: '2026-01-01', state: 'done', on: '2026-01-02' })
    sync(a, b)
    expect(listOutcomes(a, ids.field, ids.record)).toHaveLength(1)
    expect(listOutcomes(a, ids.field, ids.record)).toEqual(listOutcomes(b, ids.field, ids.record))
  })

  it('keeps different occurrences completed on two offline devices', () => {
    const { ids, docs: [a, b] } = scheduled()
    setOutcome(a, ids.field, ids.record, { scheduled: '2026-01-01', state: 'done' })
    setOutcome(b, ids.field, ids.record, { scheduled: '2026-01-02', state: 'skipped' })
    sync(a, b)
    expect(listOutcomes(a, ids.field, ids.record).map((outcome) => outcome.state)).toEqual(['done', 'skipped'])
  })

  it('makes an occurrence due again when its outcome is cleared', () => {
    const { ids, docs: [doc] } = scheduled()
    setOutcome(doc, ids.field, ids.record, { scheduled: '2026-01-01', state: 'done' })
    clearOutcome(doc, ids.field, ids.record, '2026-01-01')
    expect(listOutcomes(doc, ids.field, ids.record)).toEqual([])
  })

  it('drops outcomes with their record or field', () => {
    const { ids, docs: [doc] } = scheduled()
    const other = addRecord(doc, { values: { [ids.field]: pattern } })
    setOutcome(doc, ids.field, ids.record, { scheduled: '2026-01-01', state: 'done' })
    setOutcome(doc, ids.field, other.id, { scheduled: '2026-01-01', state: 'done' })
    deleteRecord(doc, ids.record)
    expect(doc.getMap('outcomes').size).toBe(1)
    deleteField(doc, ids.field)
    expect(doc.getMap('outcomes').size).toBe(0)
  })

  it('records outcomes only against a schedule field', () => {
    const doc = new Y.Doc()
    const title = addField(doc, { name: 'Title', kind: 'text' })
    const record = addRecord(doc)
    expect(() => setOutcome(doc, title.id, record.id, { scheduled: '2026-01-01', state: 'done' })).toThrow(RefusedChange)
  })
})

describe('rich text', () => {
  const write = (fragment: Y.XmlFragment, text: string) => {
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText(text)])
    fragment.insert(fragment.length, [paragraph])
  }

  it('keeps what two devices each typed first while offline', () => {
    let field = ''
    let record = ''
    const [a, b] = pair((doc) => {
      field = addField(doc, { name: 'Notes', kind: 'richtext' }).id
      record = addRecord(doc).id
    })
    write(richText(a, record, field), 'from a')
    write(richText(b, record, field), 'from b')
    sync(a, b)
    const text = richText(a, record, field).toString()
    expect(text).toContain('from a')
    expect(text).toContain('from b')
    expect(richText(b, record, field).toString()).toBe(text)
  })

  it('empties the text with its record or its field', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Notes', kind: 'richtext' })
    const gone = addRecord(doc)
    const kept = addRecord(doc)
    write(richText(doc, gone.id, field.id), 'gone')
    write(richText(doc, kept.id, field.id), 'kept')
    deleteRecord(doc, gone.id)
    expect(doc.getXmlFragment(`rt|${field.id}|${gone.id}`).length).toBe(0)
    expect(richText(doc, kept.id, field.id).length).toBe(1)
    deleteField(doc, field.id)
    expect(doc.getXmlFragment(`rt|${field.id}|${kept.id}`).length).toBe(0)
  })

  it('is not a stored value and belongs to rich text fields only', () => {
    const doc = new Y.Doc()
    const notes = addField(doc, { name: 'Notes', kind: 'richtext' })
    const title = addField(doc, { name: 'Title', kind: 'text' })
    const record = addRecord(doc)
    expect(() => setValue(doc, record.id, notes.id, 'plain')).toThrow(RefusedChange)
    expect(() => richText(doc, record.id, title.id)).toThrow(RefusedChange)
  })
})

describe('counters', () => {
  it('has no value until someone counts', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Votes', kind: 'counter' })
    const record = addRecord(doc)
    expect(field.id in listRecords(doc)[0]!.values).toBe(false)
    countBy(doc, record.id, field.id, 2)
    countBy(doc, record.id, field.id, -1)
    expect(listRecords(doc)[0]!.values[field.id]).toBe(1)
  })

  it('adds up counts made on two devices that could not see each other', () => {
    let field = ''
    let record = ''
    const [a, b] = pair((doc) => {
      field = addField(doc, { name: 'Votes', kind: 'counter' }).id
      record = addRecord(doc).id
      countBy(doc, record, field, 1)
    })
    countBy(a, record, field, 2)
    countBy(b, record, field, 3)
    countBy(b, record, field, -1)
    sync(a, b)
    expect(listRecords(a)[0]!.values[field]).toBe(5)
    expect(listRecords(b)[0]!.values[field]).toBe(5)
  })

  it('cannot be set like a stored value, and counts only by a number', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Votes', kind: 'counter' })
    const text = addField(doc, { name: 'Name', kind: 'text' })
    const record = addRecord(doc)
    expect(() => setValue(doc, record.id, field.id, 4)).toThrow(RefusedChange)
    expect(() => countBy(doc, record.id, field.id, Number.NaN)).toThrow(RefusedChange)
    expect(() => countBy(doc, record.id, text.id, 1)).toThrow(RefusedChange)
  })

  it('forgets the counts of a deleted record or field', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Votes', kind: 'counter' })
    const other = addField(doc, { name: 'Likes', kind: 'counter' })
    const record = addRecord(doc)
    const kept = addRecord(doc)
    countBy(doc, record.id, field.id, 1)
    countBy(doc, kept.id, field.id, 1)
    countBy(doc, kept.id, other.id, 1)
    deleteRecord(doc, record.id)
    expect(doc.getMap('counts').size).toBe(2)
    deleteField(doc, field.id)
    expect(doc.getMap('counts').size).toBe(1)
  })
})

describe("changing a field's kind", () => {
  const held = (doc: Y.Doc, field: string) => listRecords(doc).map((record) => record.values[field] ?? null)

  it('converts the values that read as the new kind', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Count', kind: 'text' })
    for (const value of ['12', ' 1,250.5 ', 'yes']) addRecord(doc, { values: { [field.id]: value } })
    setFieldKind(doc, field.id, 'number')
    expect(listFields(doc)[0]!.kind).toBe('number')
    expect(held(doc, field.id)).toEqual([12, 1250.5, null])
  })

  it('keeps a value that does not fit as unfit, no value of the record, until the field is changed back', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Count', kind: 'text' })
    addRecord(doc, { values: { [field.id]: 'about a dozen' } })
    addRecord(doc, { values: { [field.id]: '4' } })
    setFieldKind(doc, field.id, 'number')
    expect(held(doc, field.id)).toEqual([null, 4])
    expect(listRecords(doc).map((record) => record.unfit)).toEqual([{ [field.id]: 'about a dozen' }, undefined])
    setFieldKind(doc, field.id, 'text')
    expect(held(doc, field.id)).toEqual(['about a dozen', '4'])
  })

  it('stops flagging an unfit value once the field is written or cleared', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Count', kind: 'text' })
    const one = addRecord(doc, { values: { [field.id]: 'many' } })
    const two = addRecord(doc, { values: { [field.id]: 'few' } })
    setFieldKind(doc, field.id, 'number')
    setValue(doc, one.id, field.id, 12)
    setValue(doc, two.id, field.id, null)
    expect(held(doc, field.id)).toEqual([12, null])
    expect(listRecords(doc).map((record) => record.unfit)).toEqual([undefined, undefined])
  })

  it('holds every value of a field in conflict and none as the record’s, until one is written', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Count', kind: 'number' })
    const record = addRecord(doc, { values: { [field.id]: 4 } })
    expect(addConflict(doc, record.id, field.id, [{ value: 7, by: 'Ana' }, { value: 4, by: 'Ben' }])).toBe(true)
    expect(listRecords(doc)[0]).toMatchObject({ values: {}, conflicts: { [field.id]: [{ value: 7, by: 'Ana' }, { value: 4, by: 'Ben' }] } })
    setValue(doc, record.id, field.id, 7)
    expect(listRecords(doc)[0]!.values).toEqual({ [field.id]: 7 })
    expect(listRecords(doc)[0]!.conflicts).toBeUndefined()
  })

  it('counts a clearing as a candidate, and what was written without seeing the conflict as another', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Name', kind: 'text' })
    const record = addRecord(doc, { values: { [field.id]: 'later' } })
    addConflict(doc, record.id, field.id, [{ value: 'ana', by: 'Ana' }, { value: null, by: 'Ben' }])
    expect(listRecords(doc)[0]!.conflicts![field.id]).toEqual([{ value: 'ana', by: 'Ana' }, { value: null, by: 'Ben' }, { value: 'later', by: 'unknown' }])
  })

  it('puts nothing in conflict on a field that holds no value of its own, or that is gone', () => {
    const doc = new Y.Doc()
    const list = addField(doc, { name: 'Body', kind: 'richtext' })
    const gone = addField(doc, { name: 'Name', kind: 'text' })
    const record = addRecord(doc, {})
    addConflict(doc, record.id, gone.id, [{ value: 'a', by: 'unknown' }, { value: 'b', by: 'unknown' }])
    deleteField(doc, gone.id)
    expect(doc.getMap('conflicts').size).toBe(0)
    expect(addConflict(doc, record.id, list.id, [{ value: 'a', by: 'unknown' }])).toBe(false)
    expect(addConflict(doc, record.id, gone.id, [{ value: 'a', by: 'unknown' }])).toBe(false)
  })

  it('does not call the id of a deleted choice unfit', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Size', kind: 'choice' })
    const choice = addChoice(doc, field.id, 'Large')
    addRecord(doc, { values: { [field.id]: choice.id } })
    deleteChoice(doc, choice.id)
    expect(listRecords(doc)[0]!.unfit).toBeUndefined()
  })

  it('turns text into choices by name and choices back into their names', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Size', kind: 'text' })
    for (const value of ['Large', 'Small', 'large ']) addRecord(doc, { values: { [field.id]: value } })
    setFieldKind(doc, field.id, 'choice')
    expect(listChoices(doc, field.id).map((choice) => choice.name)).toEqual(['Large', 'Small'])
    const [large, small] = listChoices(doc, field.id)
    expect(held(doc, field.id)).toEqual([large!.id, small!.id, large!.id])
    setFieldKind(doc, field.id, 'text')
    expect(held(doc, field.id)).toEqual(['Large', 'Small', 'Large'])
  })

  it('reads ticks as yes and no, and as words that mean them', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Done', kind: 'checkbox' })
    addRecord(doc, { values: { [field.id]: true } })
    addRecord(doc, { values: { [field.id]: false } })
    setFieldKind(doc, field.id, 'text')
    expect(held(doc, field.id)).toEqual(['Yes', 'No'])
    setFieldKind(doc, field.id, 'checkbox')
    expect(held(doc, field.id)).toEqual([true, false])
  })

  it('is refused for a kind whose values are not stored on the record', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Body', kind: 'richtext' })
    const plain = addField(doc, { name: 'Name', kind: 'text' })
    expect(() => setFieldKind(doc, field.id, 'text')).toThrow(RefusedChange)
    expect(() => setFieldKind(doc, plain.id, 'richtext')).toThrow(RefusedChange)
  })
})

describe("a field's rules", () => {
  it('are read back as set, limits only as far as the kind can be held to them', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Code', kind: 'text' })
    setFieldRules(doc, field.id, { required: true, description: 'Stock code', limits: { maxLength: 6, min: 1 } })
    expect(listFields(doc)[0]).toMatchObject({ required: true, description: 'Stock code', limits: { maxLength: 6 }, defaultValue: null })
    setFieldRules(doc, field.id, { limits: null })
    expect(listFields(doc)[0]).toMatchObject({ required: true, limits: null })
  })

  it('refuse a rule the kind cannot carry', () => {
    const doc = new Y.Doc()
    const tick = addField(doc, { name: 'Done', kind: 'checkbox' })
    const count = addField(doc, { name: 'Count', kind: 'number' })
    expect(() => setFieldRules(doc, tick.id, { required: true })).toThrow(RefusedChange)
    expect(() => setFieldRules(doc, count.id, { defaultValue: 'three' })).toThrow(RefusedChange)
  })

  it('start a new record with the default, unless a value or an explicit blank is given', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Count', kind: 'number' })
    const before = addRecord(doc)
    setFieldRules(doc, field.id, { defaultValue: 1 })
    addRecord(doc)
    addRecord(doc, { values: { [field.id]: 5 } })
    addRecord(doc, { values: { [field.id]: null } })
    expect(listRecords(doc).map((record) => record.values[field.id] ?? null)).toEqual([null, 1, 5, null])
    expect(before.values).toEqual({})
  })

  it('never refuse a value that breaks them', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Count', kind: 'number' })
    setFieldRules(doc, field.id, { limits: { max: 10 } })
    expect(addRecord(doc, { values: { [field.id]: 11 } }).values[field.id]).toBe(11)
  })
})

describe('unique fields', () => {
  it('flags the records that share a value instead of refusing the write', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Code', kind: 'text' })
    setFieldUnique(doc, field.id, true)
    expect(listFields(doc)[0]!.unique).toBe(true)
    const one = addRecord(doc, { values: { [field.id]: 'A1' } })
    const two = addRecord(doc, { values: { [field.id]: ' a1 ' } })
    addRecord(doc, { values: { [field.id]: 'B2' } })
    addRecord(doc)
    expect(duplicates(listRecords(doc), field.id)).toEqual(new Set([one.id, two.id]))
  })

  it('flags the same value written on two devices at once', () => {
    let field = ''
    const [a, b] = pair((doc) => {
      field = addField(doc, { name: 'Code', kind: 'number' }).id
      setFieldUnique(doc, field, true)
    })
    addRecord(a, { values: { [field]: 7 } })
    addRecord(b, { values: { [field]: 7 } })
    sync(a, b)
    expect(duplicates(listRecords(a), field).size).toBe(2)
  })

  it('applies only to kinds that hold one comparable value', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Done', kind: 'checkbox' })
    expect(() => setFieldUnique(doc, field.id, true)).toThrow(RefusedChange)
  })
})

describe('calculated fields', () => {
  const billed = (doc: Y.Doc) => {
    const customers = addTable(doc, 'Customers')
    const invoices = addTable(doc, 'Invoices')
    const to = addField(doc, { name: 'Customer', kind: 'reference', parent: invoices.id })
    setFieldTarget(doc, to.id, customers.id)
    const amount = addField(doc, { name: 'Amount', kind: 'number', parent: invoices.id })
    const count = addField(doc, { name: 'Invoices', kind: 'calculated', parent: customers.id })
    const total = addField(doc, { name: 'Billed', kind: 'calculated', parent: customers.id })
    setCalculation(doc, count.id, { over: to.id, sum: null })
    setCalculation(doc, total.id, { over: to.id, sum: amount.id })
    return { customers, invoices, to, amount, count, total }
  }

  it('counts and adds up the records that point at a record through a reference field', () => {
    const doc = new Y.Doc()
    const { customers, invoices, to, amount, count, total } = billed(doc)
    const ada = addRecord(doc, { parent: inTable(customers.id) })
    const bo = addRecord(doc, { parent: inTable(customers.id) })
    addRecord(doc, { parent: inTable(invoices.id), values: { [to.id]: ada.id, [amount.id]: 20 } })
    const second = addRecord(doc, { parent: inTable(invoices.id), values: { [to.id]: ada.id, [amount.id]: 5.5 } })
    addRecord(doc, { parent: inTable(invoices.id), values: { [amount.id]: 99 } })

    const read = () => Object.fromEntries(listRecords(doc, inTable(customers.id)).map((record) => [record.id, [record.values[count.id], record.values[total.id]]]))
    expect(read()).toEqual({ [ada.id]: [2, 25.5], [bo.id]: [0, 0] })

    setValue(doc, second.id, to.id, bo.id)
    expect(read()).toEqual({ [ada.id]: [1, 20], [bo.id]: [1, 5.5] })
  })

  it('is worked out when read: nothing is stored, and it cannot be set', () => {
    const doc = new Y.Doc()
    const { customers, total } = billed(doc)
    const ada = addRecord(doc, { parent: inTable(customers.id) })
    expect(doc.getMap<Y.Map<unknown>>('records').get(ada.id)!.has(total.id)).toBe(false)
    expect(() => setValue(doc, ada.id, total.id, 9)).toThrow(RefusedChange)
  })

  it('adds up a counter, and includes records added on another device', () => {
    let ids!: ReturnType<typeof billed>
    let ada = ''
    const [a, b] = pair((doc) => {
      ids = billed(doc)
      ada = addRecord(doc, { parent: inTable(ids.customers.id) }).id
    })
    const votes = addField(a, { name: 'Votes', kind: 'counter', parent: ids.invoices.id })
    const allVotes = addField(a, { name: 'All votes', kind: 'calculated', parent: ids.customers.id })
    setCalculation(a, allVotes.id, { over: ids.to.id, sum: votes.id })
    const invoice = addRecord(a, { parent: inTable(ids.invoices.id), values: { [ids.to.id]: ada, [ids.amount.id]: 1 } })
    countBy(a, invoice.id, votes.id, 2)
    addRecord(b, { parent: inTable(ids.invoices.id), values: { [ids.to.id]: ada, [ids.amount.id]: 10 } })
    sync(a, b)
    expect(getRecord(b, ada)!.values).toMatchObject({ [ids.count.id]: 2, [ids.total.id]: 11, [allVotes.id]: 2 })
  })

  it('counts what sits under a record when the reference points at its own table', () => {
    const doc = new Y.Doc()
    const tasks = addTable(doc, 'Tasks')
    const part = addField(doc, { name: 'Subtask of', kind: 'reference', parent: tasks.id })
    setFieldTarget(doc, part.id, tasks.id)
    const parts = addField(doc, { name: 'Subtasks', kind: 'calculated', parent: tasks.id })
    setCalculation(doc, parts.id, { over: part.id, sum: null })
    const top = addRecord(doc, { parent: inTable(tasks.id) })
    addRecord(doc, { parent: inTable(tasks.id), values: { [part.id]: top.id } })
    addRecord(doc, { parent: inTable(tasks.id), values: { [part.id]: top.id } })
    expect(listRecords(doc, inTable(tasks.id)).map((record) => record.values[parts.id])).toEqual([2, 0, 0])
  })

  it('accepts only a reference that points at its own records, and a number of the records that point there', () => {
    const doc = new Y.Doc()
    const { customers, invoices, to, count } = billed(doc)
    const elsewhere = addField(doc, { name: 'Invoice', kind: 'reference', parent: customers.id })
    setFieldTarget(doc, elsewhere.id, invoices.id)
    const name = addField(doc, { name: 'Name', kind: 'number', parent: customers.id })
    const label = addField(doc, { name: 'Label', kind: 'text', parent: invoices.id })
    expect(() => setCalculation(doc, count.id, { over: elsewhere.id, sum: null })).toThrow(RefusedChange)
    expect(() => setCalculation(doc, count.id, { over: label.id, sum: null })).toThrow(RefusedChange)
    expect(() => setCalculation(doc, count.id, { over: to.id, sum: name.id })).toThrow(RefusedChange)
    expect(() => setCalculation(doc, count.id, { over: to.id, sum: label.id })).toThrow(RefusedChange)
    expect(() => setCalculation(doc, name.id, { over: to.id, sum: null })).toThrow(RefusedChange)
  })

  it('has no value once the reference it reads is pointed elsewhere', () => {
    const doc = new Y.Doc()
    const { customers, invoices, to, count } = billed(doc)
    const ada = addRecord(doc, { parent: inTable(customers.id) })
    setFieldTarget(doc, to.id, invoices.id)
    expect(count.id in getRecord(doc, ada.id)!.values).toBe(false)
  })

  it('has no value once the reference it reads is deleted', () => {
    const doc = new Y.Doc()
    const { customers, to, count } = billed(doc)
    const ada = addRecord(doc, { parent: inTable(customers.id) })
    deleteField(doc, to.id)
    expect(count.id in getRecord(doc, ada.id)!.values).toBe(false)
  })
})

describe('person fields', () => {
  it('stores the account id and remembers the name the person had', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Owner', kind: 'person' })
    const record = addRecord(doc)
    setPerson(doc, record.id, field.id, { id: 'user-1', name: 'Ada' })
    expect(listRecords(doc)[0]!.values[field.id]).toBe('user-1')
    expect(rememberedName(doc, 'user-1')).toBe('Ada')
    setPerson(doc, record.id, field.id, null)
    expect(field.id in listRecords(doc)[0]!.values).toBe(false)
    // The name outlives the value: another record may still name the person.
    expect(rememberedName(doc, 'user-1')).toBe('Ada')
    expect(rememberedName(doc, 'user-2')).toBeNull()
  })

  it('refuses anything that is not an id, and any other kind of field', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Owner', kind: 'person' })
    const text = addField(doc, { name: 'Name', kind: 'text' })
    const record = addRecord(doc)
    expect(() => setValue(doc, record.id, field.id, '')).toThrow(RefusedChange)
    expect(() => setValue(doc, record.id, field.id, 3)).toThrow(RefusedChange)
    expect(() => setPerson(doc, record.id, text.id, { id: 'user-1', name: 'Ada' })).toThrow(RefusedChange)
  })

  it('keeps one of two people picked for the same record at once', () => {
    let field = ''
    let record = ''
    const [a, b] = pair((doc) => {
      field = addField(doc, { name: 'Owner', kind: 'person' }).id
      record = addRecord(doc).id
    })
    setPerson(a, record, field, { id: 'user-1', name: 'Ada' })
    setPerson(b, record, field, { id: 'user-2', name: 'Bo' })
    sync(a, b)
    const kept = listRecords(a)[0]!.values[field]
    expect(['user-1', 'user-2']).toContain(kept)
    expect(listRecords(b)[0]!.values[field]).toBe(kept)
    expect(rememberedName(a, 'user-2')).toBe('Bo')
  })
})

describe('what records are named by', () => {
  const restaurants = () => {
    const doc = new Y.Doc()
    const name = addField(doc, { name: 'Restaurant', kind: 'text' }).id
    const orders = addTable(doc, 'Orders').id
    const who = addField(doc, { name: 'Who', kind: 'text', parent: orders }).id
    return { doc, name, orders, who }
  }

  it('is the first text field of the table until one is chosen', () => {
    const { doc, name, orders, who } = restaurants()
    const phone = addField(doc, { name: 'Phone', kind: 'text' })
    expect(nameField(doc, THINGS)).toMatchObject({ id: name })
    setNameField(doc, THINGS, phone.id)
    expect(nameField(doc, THINGS)).toMatchObject({ id: phone.id })
    expect(nameField(doc, orders)).toMatchObject({ id: who })
    expect(() => setNameField(doc, THINGS, who)).toThrow(RefusedChange)
    expect(() => setNameField(doc, orders, phone.id)).toThrow(RefusedChange)
    expect(() => setNameField(doc, name, name)).toThrow(RefusedChange)

    addField(doc, { name: 'Nickname', kind: 'text', parent: orders })
    const age = addField(doc, { name: 'Age', kind: 'number', parent: orders })
    expect(() => setNameField(doc, orders, age.id)).toThrow(RefusedChange)
    deleteField(doc, who)
    expect(nameField(doc, orders)).toMatchObject({ name: 'Nickname' })
  })

  it('lists the names already typed in a text field across every record of its table', () => {
    const { doc, orders, who } = restaurants()
    addRecord(doc, { parent: inTable(orders), values: { [who]: 'Zach' } })
    addRecord(doc, { parent: inTable(orders), values: { [who]: 'Andrell' } })
    addRecord(doc, { parent: inTable(orders), values: { [who]: 'Zach ' } })
    expect(valuesOf(doc, who)).toEqual(['Andrell', 'Zach'])
    expect(valuesOf(doc, orders)).toEqual([])
  })
})

describe('tables and references', () => {
  it('stores no field and no record without a table, and points no reference at none', () => {
    const doc = new Y.Doc()
    expect(() => stored.addField(doc, { name: 'Title', kind: 'text' } as never)).toThrow(RefusedChange)
    expect(() => stored.addRecord(doc, {} as never)).toThrow(RefusedChange)
    expect(doc.getMap('fields').size + doc.getMap('records').size).toBe(0)
    const about = addField(doc, { name: 'About', kind: 'reference' })
    expect(() => setFieldTarget(doc, about.id, null as never)).toThrow(RefusedChange)
    expect(() => setNameField(doc, null as never, about.id)).toThrow(RefusedChange)
  })

  const places = (doc: Y.Doc) => {
    const restaurants = addTable(doc, 'Restaurants')
    const orders = addTable(doc, 'Orders')
    const name = addField(doc, { name: 'Name', kind: 'text', parent: restaurants.id })
    const what = addField(doc, { name: 'What', kind: 'text', parent: orders.id })
    const at = addField(doc, { name: 'Restaurant', kind: 'reference', parent: orders.id })
    setFieldTarget(doc, at.id, restaurants.id)
    return { restaurants, orders, name, what, at }
  }

  it('keeps each table\'s fields and records apart from each other\'s', () => {
    const doc = new Y.Doc()
    const { restaurants, orders, name } = places(doc)
    addField(doc, { name: 'Title', kind: 'text' })
    const own = addRecord(doc)
    const diner = addRecord(doc, { parent: inTable(restaurants.id) })
    setValue(doc, diner.id, name.id, 'Diner')

    expect(listTables(doc).map((table) => table.name)).toEqual(['Restaurants', 'Orders', 'Things'])
    expect(names(doc)).toEqual(['Title'])
    expect(names(doc, restaurants.id)).toEqual(['Name'])
    expect(listRecords(doc).map((record) => record.id)).toEqual([own.id])
    expect(listRecords(doc, inTable(restaurants.id)).map((record) => record.values[name.id])).toEqual(['Diner'])
    expect(listRecords(doc, inTable(orders.id))).toEqual([])
    expect(tableOf(getRecord(doc, diner.id)!)).toBe(restaurants.id)
    expect(tableOf(own)).toBe(THINGS)
  })

  it('deletes the records a record owns with it, and only empties the field of the ones related to it', () => {
    const doc = new Y.Doc()
    const { restaurants, orders, what, at } = places(doc)
    const fans = addTable(doc, 'Fans')
    const favourite = addField(doc, { name: 'Favourite', kind: 'reference', parent: fans.id })
    setFieldTarget(doc, favourite.id, restaurants.id)
    setFieldOwned(doc, at.id, true)
    const diner = addRecord(doc, { parent: inTable(restaurants.id) })
    const cafe = addRecord(doc, { parent: inTable(restaurants.id) })
    const soup = addRecord(doc, { parent: inTable(orders.id) })
    const tea = addRecord(doc, { parent: inTable(orders.id) })
    const fan = addRecord(doc, { parent: inTable(fans.id) })
    setValue(doc, soup.id, at.id, diner.id)
    setValue(doc, soup.id, what.id, 'Soup')
    setValue(doc, tea.id, at.id, cafe.id)
    setValue(doc, fan.id, favourite.id, diner.id)

    expect(getField(doc, at.id)).toMatchObject({ owned: true })
    expect(getField(doc, favourite.id)).toMatchObject({ owned: false })
    // The order goes with the diner, and the fan stays without a favourite.
    expect(lossOf(doc, { record: diner.id })).toEqual({ records: 1, belonging: 1, values: 1, stopped: [] })

    deleteRecord(doc, diner.id)
    expect(listRecords(doc, inTable(orders.id)).map((record) => record.id)).toEqual([tea.id])
    expect(listRecords(doc, inTable(fans.id)).map((record) => record.values)).toEqual([{}])
  })

  it('carries a delete down through every record owned in turn, and counts those that hold something at every depth', () => {
    const doc = new Y.Doc()
    const { restaurants, orders, what, at } = places(doc)
    const extras = addTable(doc, 'Extras')
    const on = addField(doc, { name: 'Order', kind: 'reference', parent: extras.id })
    const note = addField(doc, { name: 'Note', kind: 'text', parent: extras.id })
    setFieldTarget(doc, on.id, orders.id)
    setFieldOwned(doc, at.id, true)
    setFieldOwned(doc, on.id, true)
    const diner = addRecord(doc, { parent: inTable(restaurants.id) })
    const soup = addRecord(doc, { parent: inTable(orders.id) })
    const salad = addRecord(doc, { parent: inTable(orders.id) })
    const bread = addRecord(doc, { parent: inTable(extras.id) })
    setValue(doc, soup.id, at.id, diner.id)
    setValue(doc, salad.id, at.id, diner.id)
    setValue(doc, bread.id, on.id, soup.id)
    setValue(doc, soup.id, what.id, 'Soup')
    setValue(doc, bread.id, note.id, 'Warm')

    // The salad holds nothing but the restaurant it belongs to, which is no loss.
    expect(lossOf(doc, { record: diner.id })).toEqual({ records: 2, belonging: 2, values: 0, stopped: [] })
    expect(lossOf(doc, { record: soup.id })).toEqual({ records: 1, belonging: 1, values: 0, stopped: [] })
    expect(lossOf(doc, { record: bread.id })).toEqual({ records: 0, belonging: 0, values: 0, stopped: [] })

    deleteRecord(doc, diner.id)
    expect(listRecords(doc, inTable(orders.id))).toEqual([])
    expect(listRecords(doc, inTable(extras.id))).toEqual([])
  })

  it('deletes the records that own each other in a loop once, when a field points at its own table', () => {
    const doc = new Y.Doc()
    const tasks = addTable(doc, 'Tasks')
    const part = addField(doc, { name: 'Subtask of', kind: 'reference', parent: tasks.id })
    setFieldTarget(doc, part.id, tasks.id)
    setFieldOwned(doc, part.id, true)
    const a = addRecord(doc, { parent: inTable(tasks.id) })
    const b = addRecord(doc, { parent: inTable(tasks.id) })
    const apart = addRecord(doc, { parent: inTable(tasks.id) })
    setValue(doc, a.id, part.id, b.id)
    setValue(doc, b.id, part.id, a.id)

    deleteRecord(doc, a.id)
    expect(listRecords(doc, inTable(tasks.id)).map((record) => record.id)).toEqual([apart.id])
  })

  it('stops treating a record as owned once its field is set back to related', () => {
    const doc = new Y.Doc()
    const { restaurants, orders, at } = places(doc)
    setFieldOwned(doc, at.id, true)
    setFieldOwned(doc, at.id, false)
    const diner = addRecord(doc, { parent: inTable(restaurants.id) })
    const soup = addRecord(doc, { parent: inTable(orders.id) })
    setValue(doc, soup.id, at.id, diner.id)

    expect(lossOf(doc, { record: diner.id })).toEqual({ records: 0, belonging: 0, values: 1, stopped: [] })
    deleteRecord(doc, diner.id)
    expect(listRecords(doc, inTable(orders.id)).map((record) => record.id)).toEqual([soup.id])
  })

  it('refuses to mark a field that is not a reference as owned', () => {
    const doc = new Y.Doc()
    const { name } = places(doc)
    expect(() => setFieldOwned(doc, name.id, true)).toThrow(RefusedChange)
  })

  it.todo('flags a record whose owner was deleted on one device while it was pointed there on another')

  it('refuses a record for a table that does not exist, and a field for a table that does not exist', () => {
    const doc = new Y.Doc()
    expect(() => addRecord(doc, { parent: inTable('nowhere') })).toThrow(RefusedChange)
    expect(() => addField(doc, { name: 'Lost', kind: 'text', parent: 'nowhere' })).toThrow(RefusedChange)
  })

  it('holds in a reference only a record of the table the field points at', () => {
    const doc = new Y.Doc()
    const { restaurants, orders, at } = places(doc)
    const diner = addRecord(doc, { parent: inTable(restaurants.id) })
    const first = addRecord(doc, { parent: inTable(orders.id) })
    const second = addRecord(doc, { parent: inTable(orders.id) })

    setValue(doc, first.id, at.id, diner.id)
    expect(getRecord(doc, first.id)!.values[at.id]).toBe(diner.id)
    expect(() => setValue(doc, second.id, at.id, first.id)).toThrow(RefusedChange)
    expect(() => setValue(doc, second.id, at.id, 'no such record')).toThrow(RefusedChange)
  })

  it('points a reference at the records of the table it is given', () => {
    const doc = new Y.Doc()
    const { orders } = places(doc)
    const own = addRecord(doc)
    const about = addField(doc, { name: 'About', kind: 'reference', parent: orders.id })
    const order = addRecord(doc, { parent: inTable(orders.id) })
    expect(() => setValue(doc, order.id, about.id, own.id)).toThrow(RefusedChange)

    setFieldTarget(doc, about.id, THINGS)
    setValue(doc, order.id, about.id, own.id)
    expect(listFields(doc, orders.id).find((field) => field.id === about.id)!.target).toEqual({ level: THINGS })
    expect(getRecord(doc, order.id)!.values[about.id]).toBe(own.id)
  })

  it('reads a reference as empty once the record it named is deleted', () => {
    const doc = new Y.Doc()
    const { restaurants, orders, at } = places(doc)
    const diner = addRecord(doc, { parent: inTable(restaurants.id) })
    const order = addRecord(doc, { parent: inTable(orders.id) })
    setValue(doc, order.id, at.id, diner.id)

    deleteRecord(doc, diner.id)
    expect(getRecord(doc, order.id)!.values).toEqual({})
  })

  it('finds the records that point at one, in their own order', () => {
    const doc = new Y.Doc()
    const { restaurants, orders, at } = places(doc)
    const [diner, cafe] = [addRecord(doc, { parent: inTable(restaurants.id) }), addRecord(doc, { parent: inTable(restaurants.id) })]
    const [a, b, c] = [1, 2, 3].map(() => addRecord(doc, { parent: inTable(orders.id) }))
    setValue(doc, a!.id, at.id, diner.id)
    setValue(doc, b!.id, at.id, cafe.id)
    setValue(doc, c!.id, at.id, diner.id)

    expect(referrers(doc, at.id, diner.id).placed.map((record) => record.id)).toEqual([a!.id, c!.id])
    expect(referrers(doc, at.id, 'nobody')).toEqual({ placed: [], unplaced: [] })
  })

  it('lists every record of a table for a reference to pick from', () => {
    const doc = new Y.Doc()
    const steps = addTable(doc, 'Steps')
    const [one, two] = [addRecord(doc), addRecord(doc)]
    const mine = addRecord(doc, { parent: inTable(steps.id) })
    const theirs = addRecord(doc, { parent: inTable(steps.id) })
    expect(levelRecords(doc, steps.id).map((record) => record.id)).toEqual([mine.id, theirs.id])
    expect(levelRecords(doc, THINGS).map((record) => record.id)).toEqual([one.id, two.id])
    expect(levelRecords(doc, 'nowhere')).toEqual([])
  })

  it('removes a table with its fields, its records and how it was shown', () => {
    const doc = new Y.Doc()
    const { restaurants, orders, name, at } = places(doc)
    const diner = addRecord(doc, { parent: inTable(restaurants.id) })
    const order = addRecord(doc, { parent: inTable(orders.id) })
    setValue(doc, order.id, at.id, diner.id)
    setNameField(doc, restaurants.id, name.id)

    deleteTable(doc, restaurants.id)
    expect(listTables(doc).map((table) => table.name)).toEqual(['Orders'])
    expect(getRecord(doc, diner.id)).toBeNull()
    expect(listFields(doc, restaurants.id, { includeHidden: true })).toEqual([])
    expect(getRecord(doc, order.id)!.values).toEqual({})
  })

  it('keeps both tables when two people add one at the same time, and a rename made beside an added field', () => {
    const [a, b] = pair()
    const mine = addTable(a, 'People')
    addTable(b, 'Places')
    sync(a, b)
    expect(listTables(a).map((table) => table.name).sort()).toEqual(['People', 'Places'])
    expect(listTables(b)).toEqual(listTables(a))

    renameTable(a, mine.id, 'Friends')
    addField(b, { name: 'Name', kind: 'text', parent: mine.id })
    sync(a, b)
    expect(listTables(b).find((table) => table.id === mine.id)!.name).toBe('Friends')
    expect(names(a, mine.id)).toEqual(['Name'])
  })

  it('names the references a record\'s page lists by, once each is switched on', () => {
    const doc = new Y.Doc()
    const { restaurants, orders, at } = places(doc)
    const again = addField(doc, { name: 'Second choice', kind: 'reference', parent: orders.id })
    setFieldTarget(doc, again.id, restaurants.id)
    const name = addField(doc, { name: 'Name', kind: 'text' })

    // A reference lists nothing anywhere until someone asks it to.
    expect(referringFields(doc, restaurants.id)).toEqual([])

    setFieldListed(doc, at.id, true)
    setFieldListed(doc, again.id, true)
    expect(referringFields(doc, restaurants.id).map((field) => field.id)).toEqual([at.id, again.id])
    expect(referringFields(doc, orders.id)).toEqual([])

    setFieldListed(doc, again.id, false)
    expect(referringFields(doc, restaurants.id).map((field) => field.id)).toEqual([at.id])
    expect(() => setFieldListed(doc, name.id, false)).toThrow(RefusedChange)
  })
})

describe('what a removal loses', () => {
  const none = { records: 0, belonging: 0, values: 0, stopped: [] }

  const eatery = (doc: Y.Doc) => {
    const restaurants = addTable(doc, 'Restaurants').id
    const orders = addTable(doc, 'Orders').id
    const extras = addTable(doc, 'Extras').id
    const fans = addTable(doc, 'Fans').id
    const name = addField(doc, { name: 'Name', kind: 'text', parent: restaurants }).id
    const what = addField(doc, { name: 'What', kind: 'text', parent: orders }).id
    const price = addField(doc, { name: 'Price', kind: 'number', parent: orders }).id
    const at = addField(doc, { name: 'Restaurant', kind: 'reference', parent: orders }).id
    const on = addField(doc, { name: 'Order', kind: 'reference', parent: extras }).id
    const note = addField(doc, { name: 'Note', kind: 'text', parent: extras }).id
    const favourite = addField(doc, { name: 'Favourite', kind: 'reference', parent: fans }).id
    const spent = addField(doc, { name: 'Spent', kind: 'calculated', parent: restaurants }).id
    setFieldTarget(doc, at, restaurants)
    setFieldTarget(doc, on, orders)
    setFieldTarget(doc, favourite, restaurants)
    setFieldOwned(doc, at, true)
    setFieldOwned(doc, on, true)
    setCalculation(doc, spent, { over: at, sum: price })
    const diner = addRecord(doc, { parent: inTable(restaurants), values: { [name]: 'Diner' } }).id
    const cafe = addRecord(doc, { parent: inTable(restaurants) }).id
    const soup = addRecord(doc, { parent: inTable(orders), values: { [what]: 'Soup', [price]: 4, [at]: diner } }).id
    const blank = addRecord(doc, { parent: inTable(orders), values: { [at]: diner } }).id
    const bread = addRecord(doc, { parent: inTable(extras), values: { [note]: 'Warm', [on]: soup } }).id
    const fan = addRecord(doc, { parent: inTable(fans), values: { [favourite]: diner } }).id
    return { restaurants, orders, extras, fans, name, what, price, at, on, note, favourite, spent, diner, cafe, soup, blank, bread, fan }
  }

  it('counts the records a table takes in every table that belongs to it, and the values that pointed at them', () => {
    const doc = new Y.Doc()
    const { restaurants, orders, extras, fans, spent } = eatery(doc)
    // The diner, its soup and the soup's bread hold something; the café and the blank order do not.
    expect(lossOf(doc, { table: restaurants })).toEqual({ records: 3, belonging: 2, values: 1, stopped: [] })
    // The restaurants stay, and what they spent can no longer be added up.
    expect(lossOf(doc, { table: orders })).toEqual({ records: 2, belonging: 1, values: 0, stopped: ['Spent'] })
    expect(lossOf(doc, { table: extras })).toEqual({ ...none, records: 1 })
    expect(lossOf(doc, { table: fans })).toEqual({ ...none, records: 1 })

    deleteTable(doc, restaurants)
    expect(getField(doc, spent)).toBeNull()
    expect([orders, extras].flatMap((table) => listRecords(doc, inTable(table)))).toEqual([])
    expect(listRecords(doc, inTable(fans)).map((record) => record.values)).toEqual([{}])
  })

  it('counts the records a field is filled in on, and names the calculated fields that read from it', () => {
    const doc = new Y.Doc()
    const { what, price, at, name, favourite } = eatery(doc)
    expect(lossOf(doc, { field: what })).toEqual({ ...none, values: 1 })
    expect(lossOf(doc, { field: price })).toEqual({ ...none, values: 1, stopped: ['Spent'] })
    // Deleting the reference deletes no record: the orders stay, belonging to nothing.
    expect(lossOf(doc, { field: at })).toEqual({ ...none, values: 2, stopped: ['Spent'] })
    expect(lossOf(doc, { field: name })).toEqual({ ...none, values: 1 })
    expect(lossOf(doc, { field: favourite })).toEqual({ ...none, values: 1 })
  })

  it('counts nothing for text left empty, an unticked checkbox, a counter at nothing or a calculated value', () => {
    const doc = new Y.Doc()
    const text = addField(doc, { name: 'Text', kind: 'text' }).id
    const done = addField(doc, { name: 'Done', kind: 'checkbox' }).id
    const votes = addField(doc, { name: 'Votes', kind: 'counter' }).id
    const amount = addField(doc, { name: 'Amount', kind: 'number' }).id
    const part = addField(doc, { name: 'Part of', kind: 'reference' }).id
    const parts = addField(doc, { name: 'Parts', kind: 'calculated' }).id
    setFieldTarget(doc, part, THINGS)
    setFieldOwned(doc, part, true)
    setCalculation(doc, parts, { over: part, sum: null })
    const top = addRecord(doc).id
    const empty = addRecord(doc, { values: { [text]: '  ', [done]: false, [part]: top } }).id
    countBy(doc, empty, votes, 1)
    countBy(doc, empty, votes, -1)
    expect(lossOf(doc, { record: top })).toEqual(none)
    for (const field of [text, done, votes]) expect(lossOf(doc, { field })).toEqual(none)
    expect(lossOf(doc, { field: parts })).toEqual(none)

    // A nought someone typed is a number; a tick and a count are something.
    setValue(doc, empty, amount, 0)
    expect(lossOf(doc, { record: top })).toEqual({ ...none, records: 1, belonging: 1 })
    setValue(doc, empty, amount, null)
    setValue(doc, empty, done, true)
    expect(lossOf(doc, { field: done })).toEqual({ ...none, values: 1 })
    countBy(doc, empty, votes, 2)
    expect(lossOf(doc, { field: votes })).toEqual({ ...none, values: 1 })
  })

  it('counts formatted text that has words in it', () => {
    const doc = new Y.Doc()
    const notes = addField(doc, { name: 'Notes', kind: 'richtext' }).id
    const [written, opened] = [addRecord(doc).id, addRecord(doc).id]
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText('Call back')])
    richText(doc, written, notes).insert(0, [paragraph])
    // An editor leaves an empty paragraph behind in a field someone only opened.
    richText(doc, opened, notes).insert(0, [new Y.XmlElement('paragraph')])
    expect(lossOf(doc, { field: notes })).toEqual({ ...none, values: 1 })
  })

  it('counts the records that belong to a record of their own table at every depth', () => {
    const doc = new Y.Doc()
    const title = addField(doc, { name: 'Title', kind: 'text' }).id
    const under = addField(doc, { name: 'Under', kind: 'reference' }).id
    setFieldTarget(doc, under, THINGS)
    setFieldOwned(doc, under, true)
    const top = addRecord(doc, { values: { [title]: 'Top' } }).id
    const child = addRecord(doc, { values: { [title]: 'Child', [under]: top } }).id
    const grandchild = addRecord(doc, { values: { [title]: 'Grandchild', [under]: child } }).id
    addRecord(doc, { values: { [under]: grandchild } })
    expect(lossOf(doc, { record: top })).toEqual({ ...none, records: 2, belonging: 2 })
  })

  it('counts the records that hold a choice', () => {
    const doc = new Y.Doc()
    const status = addField(doc, { name: 'Status', kind: 'choice' }).id
    const done = addChoice(doc, status, 'Done').id
    const open = addChoice(doc, status, 'Open').id
    addRecord(doc, { values: { [status]: done } })
    addRecord(doc, { values: { [status]: done } })
    addRecord(doc, { values: { [status]: open } })
    expect(lossOf(doc, { choice: done })).toEqual({ ...none, values: 2 })
    expect(lossOf(doc, { choice: 'nowhere' })).toEqual(none)
  })
})

describe('moving a record among the ones shown', () => {
  const named = (doc: Y.Doc) => listRecords(doc).map((record) => record.values.name)
  const seed = () => {
    const doc = new Y.Doc()
    addField(doc, { id: 'name', name: 'Name', kind: 'text' })
    const ids = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((name) => [name, addRecord(doc, { values: { name } }).id]))
    return { doc, ids }
  }

  it('puts it where it was dropped when the whole list is shown', () => {
    const { doc, ids } = seed()
    const shown = listRecords(doc).map((record) => record.id)
    moveShown(doc, ids.d!, shown, 1)
    expect(named(doc)).toEqual(['a', 'd', 'b', 'c', 'e'])
    moveShown(doc, ids.a!, listRecords(doc).map((record) => record.id), 4)
    expect(named(doc)).toEqual(['d', 'b', 'c', 'e', 'a'])
  })

  it('lands straight after the one above it when only some of the list is shown', () => {
    const { doc, ids } = seed()
    moveShown(doc, ids.e!, [ids.a!, ids.c!, ids.e!], 1)
    expect(named(doc)).toEqual(['a', 'e', 'b', 'c', 'd'])
    moveShown(doc, ids.c!, [ids.a!, ids.e!, ids.c!], 0)
    expect(named(doc)).toEqual(['c', 'a', 'e', 'b', 'd'])
  })
})

describe('dragging a row of an outline', () => {
  // a, a1, a2, b, b1, c — the outline as its rows run top to bottom.
  const seed = () => {
    const doc = new Y.Doc()
    addField(doc, { id: 'name', name: 'Name', kind: 'text' })
    addField(doc, { id: 'under', name: 'Under', kind: 'reference' })
    setFieldTarget(doc, 'under', THINGS)
    const add = (name: string, under: string | null = null) => addRecord(doc, { values: { name, under } }).id
    const a = add('a')
    const b = add('b')
    const c = add('c')
    const ids = { a, b, c, a1: add('a1', a), a2: add('a2', a), b1: add('b1', b) }
    return { doc, ids }
  }
  const rows = (doc: Y.Doc): string[] => {
    const all = nest(listRecords(doc), 'under')
    const walk = (under: string | null): string[] => all.filter((record) => record.under === under).flatMap((record) => [record.id, ...walk(record.id)])
    return walk(null)
  }
  const drawn = (doc: Y.Doc) => {
    const all = new Map(nest(listRecords(doc), 'under').map((record) => [record.id, record]))
    const depth = (id: string): number => (all.get(id)!.under === null ? 0 : 1 + depth(all.get(id)!.under!))
    return rows(doc).map((id) => `${'-'.repeat(depth(id))}${all.get(id)!.values.name}`)
  }

  it('takes the place and the depth of the row it is dropped on', () => {
    const { doc, ids } = seed()
    moveInOutline(doc, ids.c, rows(doc), 3, 'under')
    expect(drawn(doc)).toEqual(['a', '-a1', '-a2', 'c', 'b', '-b1'])
  })

  it('becomes a first child when dropped on one', () => {
    const { doc, ids } = seed()
    moveInOutline(doc, ids.c, rows(doc), 1, 'under')
    expect(drawn(doc)).toEqual(['a', '-c', '-a1', '-a2', 'b', '-b1'])
  })

  it('puts it among the children of a row when dropped between two of them', () => {
    const { doc, ids } = seed()
    moveInOutline(doc, ids.b1, rows(doc), 2, 'under')
    expect(drawn(doc)).toEqual(['a', '-a1', '-b1', '-a2', 'b', 'c'])
  })

  it('brings everything under it along, and goes to the very top', () => {
    const { doc, ids } = seed()
    moveInOutline(doc, ids.b, rows(doc), 0, 'under')
    expect(drawn(doc)).toEqual(['b', '-b1', 'a', '-a1', '-a2', 'c'])
  })

  it('changes nothing when dropped among its own children', () => {
    const { doc, ids } = seed()
    moveInOutline(doc, ids.a, rows(doc), 2, 'under')
    expect(drawn(doc)).toEqual(['a', '-a1', '-a2', 'b', '-b1', 'c'])
  })

  it('follows the last row as its sibling when dropped after it', () => {
    const { doc, ids } = seed()
    moveInOutline(doc, ids.a1, rows(doc), 5, 'under')
    expect(drawn(doc)).toEqual(['a', '-a2', 'b', '-b1', 'c', 'a1'])
  })

  it('takes the record a circle is drawn from out of the circle when it is dropped at the top', () => {
    const { doc, ids } = seed()
    setValue(doc, ids.a, 'under', ids.a1)
    expect(getRecord(doc, ids.a)!.values.under).toBe(ids.a1)
    moveInOutline(doc, ids.a, rows(doc), 5, 'under')
    expect(getRecord(doc, ids.a)!.values.under).toBeUndefined()
    expect(drawn(doc)).toEqual(['b', '-b1', 'c', 'a', '-a1', '-a2'])
  })

  it('refuses a field that cannot nest the record', () => {
    const { doc, ids } = seed()
    expect(() => moveInOutline(doc, ids.c, rows(doc), 0, 'name')).toThrow(RefusedChange)
  })
})

describe('a value in conflict, read by what depends on it', () => {
  const billed = (doc: Y.Doc) => {
    const customers = addTable(doc, 'Customers').id
    const invoices = addTable(doc, 'Invoices').id
    const to = addField(doc, { name: 'Customer', kind: 'reference', parent: invoices }).id
    setFieldTarget(doc, to, customers)
    const amount = addField(doc, { name: 'Amount', kind: 'number', parent: invoices }).id
    const count = addField(doc, { name: 'Invoices', kind: 'calculated', parent: customers }).id
    const sum = addField(doc, { name: 'Billed', kind: 'calculated', parent: customers }).id
    setCalculation(doc, count, { over: to, sum: null })
    setCalculation(doc, sum, { over: to, sum: amount })
    const [ada, bo, cy] = [1, 2, 3].map(() => addRecord(doc, { parent: inTable(customers) }).id) as [string, string, string]
    return { customers, invoices, to, amount, count, sum, ada, bo, cy }
  }

  it('says a record that may point at the one asked about neither does nor does not, until it is settled', () => {
    const doc = new Y.Doc()
    const { invoices, to, ada, bo, cy } = billed(doc)
    const sure = addRecord(doc, { parent: inTable(invoices), values: { [to]: ada } }).id
    const unsure = addRecord(doc, { parent: inTable(invoices), values: { [to]: ada } }).id
    addConflict(doc, unsure, to, [{ value: bo, by: 'Ben' }])
    const record = getRecord(doc, unsure)!
    expect([holds(record, to, ada), holds(record, to, bo), holds(record, to, cy), holds(getRecord(doc, sure)!, to, ada)]).toEqual([UNSETTLED, UNSETTLED, false, true])
    expect(referrers(doc, to, ada)).toMatchObject({ placed: [{ id: sure }], unplaced: [{ id: unsure }] })
    expect(referrers(doc, to, bo)).toMatchObject({ placed: [], unplaced: [{ id: unsure }] })
    expect(referrers(doc, to, cy)).toEqual({ placed: [], unplaced: [] })
  })

  it('answers a sum unsettled for the record whose records it adds up hold a number in conflict, and leaves the count', () => {
    const doc = new Y.Doc()
    const { invoices, to, amount, count, sum, ada, bo } = billed(doc)
    const argued = addRecord(doc, { parent: inTable(invoices), values: { [to]: ada, [amount]: 20 } }).id
    addRecord(doc, { parent: inTable(invoices), values: { [to]: ada, [amount]: 5 } })
    addRecord(doc, { parent: inTable(invoices), values: { [to]: bo, [amount]: 7 } })
    addConflict(doc, argued, amount, [{ value: 30, by: 'Ben' }])
    expect(getRecord(doc, ada)!.values[sum]).toBeUndefined()
    expect(getRecord(doc, ada)!.unsettled).toEqual([sum])
    expect(getRecord(doc, ada)!.values[count]).toBe(2)
    expect(getRecord(doc, bo)!.values).toMatchObject({ [count]: 1, [sum]: 7 })
    expect(getRecord(doc, bo)!.unsettled).toBeUndefined()
  })

  it('answers a calculation unsettled for each record a reference in conflict could settle on, and for no other', () => {
    const doc = new Y.Doc()
    const { invoices, to, amount, count, sum, ada, bo, cy } = billed(doc)
    const argued = addRecord(doc, { parent: inTable(invoices), values: { [to]: ada, [amount]: 20 } }).id
    addRecord(doc, { parent: inTable(invoices), values: { [to]: cy, [amount]: 1 } })
    addConflict(doc, argued, to, [{ value: bo, by: 'Ben' }])
    for (const each of [ada, bo]) {
      expect(getRecord(doc, each)!.values).toEqual({})
      expect(getRecord(doc, each)!.unsettled).toEqual([count, sum])
    }
    expect(getRecord(doc, cy)!.values).toEqual({ [count]: 1, [sum]: 1 })
  })

  it('leaves a record whose owner is unsettled in place when either candidate is deleted, and counts it in nothing the delete takes', () => {
    const doc = new Y.Doc()
    const { restaurants, orders, at, what } = (() => {
      const restaurants = addTable(doc, 'Restaurants').id
      const orders = addTable(doc, 'Orders').id
      const what = addField(doc, { name: 'What', kind: 'text', parent: orders }).id
      const at = addField(doc, { name: 'Restaurant', kind: 'reference', parent: orders }).id
      setFieldTarget(doc, at, restaurants)
      setFieldOwned(doc, at, true)
      return { restaurants, orders, at, what }
    })()
    const [diner, cafe] = [addRecord(doc, { parent: inTable(restaurants) }).id, addRecord(doc, { parent: inTable(restaurants) }).id]
    const soup = addRecord(doc, { parent: inTable(orders), values: { [at]: diner, [what]: 'Soup' } }).id
    addConflict(doc, soup, at, [{ value: cafe, by: 'Ben' }])

    expect([...stored.withBelongings(doc, diner)]).toEqual([diner])
    expect([...stored.withBelongings(doc, cafe)]).toEqual([cafe])
    expect(lossOf(doc, { record: diner })).toEqual({ records: 0, belonging: 0, values: 1, stopped: [] })

    deleteRecord(doc, diner)
    // The deleted record no longer fits, so the one candidate left stands.
    expect(getRecord(doc, soup)).toMatchObject({ values: { [at]: cafe, [what]: 'Soup' } })
    expect(getRecord(doc, soup)!.conflicts).toBeUndefined()
    expect(lossOf(doc, { record: cafe })).toMatchObject({ records: 1 })
  })

  it('counts a choice that is a candidate somewhere as a value its deletion loses, and leaves the other candidate standing', () => {
    const doc = new Y.Doc()
    const status = addField(doc, { name: 'Status', kind: 'choice' }).id
    const done = addChoice(doc, status, 'Done').id
    const open = addChoice(doc, status, 'Open').id
    const argued = addRecord(doc, { values: { [status]: open } }).id
    addRecord(doc, { values: { [status]: open } })
    addConflict(doc, argued, status, [{ value: done, by: 'Ana' }])
    expect(lossOf(doc, { choice: done }).values).toBe(1)
    expect(lossOf(doc, { choice: open }).values).toBe(2)
    deleteChoice(doc, done)
    expect(getRecord(doc, argued)!.values).toEqual({ [status]: open })
    expect(getRecord(doc, argued)!.conflicts).toBeUndefined()
  })

  it('counts a reference in conflict that names a record the delete takes as a value lost', () => {
    const doc = new Y.Doc()
    const { invoices, to, ada, bo } = billed(doc)
    const argued = addRecord(doc, { parent: inTable(invoices), values: { [to]: bo } }).id
    addConflict(doc, argued, to, [{ value: ada, by: 'Ana' }])
    expect(lossOf(doc, { record: ada }).values).toBe(1)
  })

  it('calls a record whose value is unsettled a duplicate of nothing, even of a value among its candidates', () => {
    const doc = new Y.Doc()
    const code = addField(doc, { name: 'Code', kind: 'text' }).id
    setFieldUnique(doc, code, true)
    const plain = addRecord(doc, { values: { [code]: 'A1' } }).id
    const argued = addRecord(doc, { values: { [code]: 'A1' } }).id
    addConflict(doc, argued, code, [{ value: 'B2', by: 'Ben' }])
    expect(duplicates(listRecords(doc), code)).toEqual(new Set())
    expect(getRecord(doc, plain)!.values[code]).toBe('A1')
  })

  it('offers none of the candidates of a text in conflict among the names already typed', () => {
    const doc = new Y.Doc()
    const who = addField(doc, { name: 'Who', kind: 'text' }).id
    addRecord(doc, { values: { [who]: 'Sam' } })
    const argued = addRecord(doc, { values: { [who]: 'Riley' } }).id
    addConflict(doc, argued, who, [{ value: 'Alex', by: 'Ana' }])
    expect(valuesOf(doc, who)).toEqual(['Sam'])
  })

  it.todo("keeps a conflict whole through a change of the field's kind, rather than settling it by dropping the candidates that no longer fit")
  it.todo('keeps a conflict whole when its reference field is pointed at another table or made to hold several, rather than dropping its candidates or its flags')
  it.todo('reads the candidates of a schedule in conflict as patterns, as it reads a schedule that is settled')
})

