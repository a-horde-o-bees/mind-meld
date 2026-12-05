import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  SchemaError,
  addChoice,
  addField,
  addRecord,
  deleteChoice,
  deleteField,
  deleteRecord,
  getRecord,
  listChoices,
  listFields,
  listRecords,
  moveField,
  moveRecord,
  renameField,
  setFieldHidden,
  setValue,
} from './records'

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

const names = (doc: Y.Doc, parent: string | null = null) => listFields(doc, parent).map((field) => field.name)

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
    expect(listFields(doc, null, { includeHidden: true })).toHaveLength(1)
    setFieldHidden(doc, field.id, false)
    expect(getRecord(doc, record.id)!.values[field.id]).toBe(4)
  })

  it('deletes a field with its values, its choices and what is nested under it', () => {
    const doc = new Y.Doc()
    const status = addField(doc, { name: 'Status', kind: 'choice' })
    const open = addChoice(doc, status.id, 'Open')
    const steps = addField(doc, { name: 'Steps', kind: 'list' })
    addField(doc, { name: 'Step', kind: 'text', parent: steps.id })
    const record = addRecord(doc, { values: { [status.id]: open.id } })
    addRecord(doc, { parent: { record: record.id, field: steps.id } })

    deleteField(doc, status.id)
    deleteField(doc, steps.id)

    expect(listFields(doc, null, { includeHidden: true })).toEqual([])
    expect(listFields(doc, steps.id)).toEqual([])
    expect(listChoices(doc, status.id)).toEqual([])
    expect(doc.getMap('records').size).toBe(1)
    expect(getRecord(doc, record.id)!.values).toEqual({})
  })

  it('refuses fields under anything but a list', () => {
    const doc = new Y.Doc()
    const title = addField(doc, { name: 'Title', kind: 'text' })
    expect(() => addField(doc, { name: 'Inner', kind: 'text', parent: title.id })).toThrow(SchemaError)
  })
})

describe('values', () => {
  it('refuses a value that does not fit the field', () => {
    const doc = new Y.Doc()
    const cost = addField(doc, { name: 'Cost', kind: 'number' })
    const due = addField(doc, { name: 'Due', kind: 'date' })
    const status = addField(doc, { name: 'Status', kind: 'choice' })
    const record = addRecord(doc)
    expect(() => setValue(doc, record.id, cost.id, 'four')).toThrow(SchemaError)
    expect(() => setValue(doc, record.id, cost.id, Number.NaN)).toThrow(SchemaError)
    expect(() => setValue(doc, record.id, due.id, '2026-13-40')).toThrow(SchemaError)
    expect(() => setValue(doc, record.id, due.id, 'tomorrow')).toThrow(SchemaError)
    expect(() => setValue(doc, record.id, status.id, 'not-a-choice')).toThrow(SchemaError)
    expect(() => setValue(doc, record.id, 'missing', 'x')).toThrow(SchemaError)
    const site = addField(doc, { name: 'Site', kind: 'link' })
    expect(() => setValue(doc, record.id, site.id, 'javascript:alert(1)')).toThrow(SchemaError)
    expect(() => setValue(doc, record.id, site.id, 'not a link')).toThrow(SchemaError)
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

  it('keeps both first items of a nested list added offline', () => {
    let steps = ''
    let step = ''
    let task = ''
    const [a, b] = pair((doc) => {
      steps = addField(doc, { name: 'Steps', kind: 'list' }).id
      step = addField(doc, { name: 'Step', kind: 'text', parent: steps }).id
      task = addRecord(doc).id
    })
    const parent = { record: task, field: steps }
    addRecord(a, { parent, values: { [step]: 'from a' } })
    addRecord(b, { parent, values: { [step]: 'from b' } })
    sync(a, b)
    const merged = listRecords(a, parent).map((record) => record.values[step])
    expect(new Set(merged)).toEqual(new Set(['from a', 'from b']))
    expect(listRecords(a)).toHaveLength(1)
  })

  it('refuses a top-level field on a nested record and the reverse', () => {
    const doc = new Y.Doc()
    const title = addField(doc, { name: 'Title', kind: 'text' })
    const steps = addField(doc, { name: 'Steps', kind: 'list' })
    const step = addField(doc, { name: 'Step', kind: 'text', parent: steps.id })
    const task = addRecord(doc)
    const item = addRecord(doc, { parent: { record: task.id, field: steps.id } })
    expect(() => setValue(doc, item.id, title.id, 'x')).toThrow(SchemaError)
    expect(() => setValue(doc, task.id, step.id, 'x')).toThrow(SchemaError)
    expect(() => addRecord(doc, { parent: { record: task.id, field: title.id } })).toThrow(SchemaError)
  })

  it('deletes a record with everything nested under it', () => {
    const doc = new Y.Doc()
    const steps = addField(doc, { name: 'Steps', kind: 'list' })
    const parts = addField(doc, { name: 'Parts', kind: 'list', parent: steps.id })
    const task = addRecord(doc)
    const item = addRecord(doc, { parent: { record: task.id, field: steps.id } })
    addRecord(doc, { parent: { record: item.id, field: parts.id } })
    const other = addRecord(doc)
    deleteRecord(doc, task.id)
    expect(doc.getMap('records').size).toBe(1)
    expect(listRecords(doc).map((record) => record.id)).toEqual([other.id])
  })

  it('does not list an item added offline under a record deleted meanwhile', () => {
    let steps = ''
    let task = ''
    const [a, b] = pair((doc) => {
      steps = addField(doc, { name: 'Steps', kind: 'list' }).id
      task = addRecord(doc).id
    })
    deleteRecord(a, task)
    addRecord(b, { parent: { record: task, field: steps } })
    sync(a, b)
    expect(listRecords(a)).toEqual([])
    expect(listRecords(a, { record: task, field: steps })).toEqual([])
  })
})
