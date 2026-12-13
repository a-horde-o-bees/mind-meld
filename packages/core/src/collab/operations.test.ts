import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyChanges, OperationError, readBlock, readDocumentSummary, readPaged, readRecords, readStructure, searchRecords, versionsNamed, whatIf, type Past, type ReadList, type ReadPage, type ReadRecord } from './operations'
import { UNSETTLED_WORDS } from '../lib/unsettled'
import { missingBlocks } from './blocks'
import { channelOf, type Change } from './channel'
import { addPlaceConflict } from './place-conflicts'
import { addField, addTable, addConflict, listConflicts, setValue } from './records'
import { applyTemplate, readTemplateStructure, TEMPLATES, type Template } from './templates'
import { RESTORES, restoreField, restoreInto, restoreRecord, restoreRemovedField } from './restore'

const T = 't-tasks'

/** A table of tasks and nothing shown of it: what the typed layer is read and changed through. */
const TASKS: Template = {
  key: 'plain-tasks',
  base: 'table',
  title: 'Tasks',
  icon: '🧪',
  label: 'Tasks',
  hint: '',
  tables: [{ id: T, name: 'Tasks' }],
  fields: [
    { id: 't-title', name: 'Task', kind: 'text', parent: T },
    { id: 't-status', name: 'Status', kind: 'choice', choices: ['To do', 'Doing', 'Blocked', 'Done'], parent: T },
    { id: 't-assignee', name: 'Assigned to', kind: 'person', parent: T },
    { id: 't-when', name: 'When', kind: 'schedule', parent: T },
    { id: 't-notes', name: 'Notes', kind: 'richtext', parent: T },
  ],
  blocks: [],
}

const tasks = () => {
  const doc = new Y.Doc()
  applyTemplate(doc, TASKS)
  return doc
}

describe("a field's rules through changes", () => {
  it('are set by change_field, read back in the structure, and break nothing they flag', () => {
    const doc = tasks()
    applyChanges(doc, [{ op: 'change_field', field: 't-title', required: true, description: 'What to do', default: 'New task', limits: { maxLength: 5 } }])
    expect(readStructure(doc).tables[0]!.fields[0]).toMatchObject({ required: true, description: 'What to do', default: 'New task', limits: { maxLength: 5 } })
    applyChanges(doc, [{ op: 'add_record', table: T, as: 'made' }])
    expect(readRecords(doc, { table: T })[0]!.values['t-title']).toBe('New task')
    applyChanges(doc, [{ op: 'change_field', field: 't-title', default: null, limits: null }])
    expect(readStructure(doc).tables[0]!.fields[0]).not.toHaveProperty('default')
    expect(readStructure(doc).tables[0]!.fields[0]).not.toHaveProperty('limits')
  })

  it('lists what a change of kind could not convert under unfit until the field is written', () => {
    const doc = tasks()
    const [made] = applyChanges(doc, [{ op: 'add_record', table: T, values: { 't-title': 'soon' } }])
    applyChanges(doc, [{ op: 'change_field', field: 't-title', kind: 'number' }], {}, { confirm: true })
    expect(readRecords(doc, { table: T })[0]).toMatchObject({ unfit: { 't-title': 'soon' } })
    applyChanges(doc, [{ op: 'set_values', record: made!.id, values: { 't-title': 3 } }])
    expect(readRecords(doc, { table: T })[0]).not.toHaveProperty('unfit')
  })
})

describe('conflicts over names, configuration and places', () => {
  it('lists them with the structure and settles one by keeping a candidate', () => {
    const doc = tasks()
    addPlaceConflict(doc, { map: 'fields', id: 't-title', key: 'name' }, [{ value: 'Chore', by: 'Ana' }, { value: 'Job', by: 'Ben' }])
    expect(readDocumentSummary(doc).conflicts).toMatchObject([{ map: 'fields', id: 't-title', key: 'name', candidates: [{ value: 'Chore' }, { value: 'Job' }, { by: 'unknown' }] }])
    expect(() => applyChanges(doc, [{ op: 'settle_conflict', map: 'fields', id: 't-title', key: 'name', value: 'Other' }])).toThrow(OperationError)
    applyChanges(doc, [{ op: 'settle_conflict', map: 'fields', id: 't-title', key: 'name', value: 'Job' }])
    expect(readStructure(doc).tables[0]!.fields.find((field) => field.id === 't-title')!.name).toBe('Job')
    expect(readStructure(doc)).not.toHaveProperty('conflicts')
  })

  it('reads configuration in conflict as unset, lists it as unsettled on its field or table, and gives it no standing value', () => {
    const doc = tasks()
    applyChanges(doc, [
      { op: 'add_field', table: T, name: 'Code', kind: 'text', as: 'code' },
      { op: 'change_field', field: 't-title', required: true, description: 'B' },
      { op: 'name_records_by', of: T, field: 't-title' },
    ])
    const code = readStructure(doc).tables[0]!.fields.find((field) => field.name === 'Code')!.id
    addPlaceConflict(doc, { map: 'fields', id: 't-title', key: 'required' }, [{ value: false, by: 'Ana' }, { value: true, by: 'Ben' }])
    addPlaceConflict(doc, { map: 'fields', id: 't-title', key: 'description' }, [{ value: 'A', by: 'Ana' }, { value: 'B', by: 'Ben' }])
    addPlaceConflict(doc, { map: 'tables', id: T, key: 'nameBy' }, [{ value: code, by: 'Ana' }, { value: 't-title', by: 'Ben' }])
    addPlaceConflict(doc, { map: 'fields', id: 't-title', key: 'name' }, [{ value: 'Chore', by: 'Ana' }, { value: 'Task', by: 'Ben' }])
    const table = readStructure(doc).tables[0]!
    expect(table).not.toHaveProperty('nameBy')
    expect(table.unsettled).toEqual(['nameBy'])
    const title = table.fields.find((field) => field.id === 't-title')!
    expect(title).not.toHaveProperty('required')
    expect(title).not.toHaveProperty('description')
    expect(title.name).toBe('Task')
    expect(title.unsettled).toEqual(['required', 'description'])
    expect(readDocumentSummary(doc).tables[0]).toMatchObject({ unsettled: ['nameBy'], fields: expect.arrayContaining([expect.objectContaining({ id: 't-title', unsettled: ['required', 'description'] })]) })
    const conflicts = readStructure(doc).conflicts!
    for (const key of ['required', 'description', 'nameBy']) expect(conflicts.find((each) => each.key === key)).not.toHaveProperty('standing')
    expect(conflicts.find((each) => each.key === 'name')).toMatchObject({ standing: 'Task' })
    expect(conflicts.find((each) => each.key === 'description')!.candidates).toEqual([{ value: 'A', by: 'Ana' }, { value: 'B', by: 'Ben' }])
  })

  it('settles configuration in conflict when that part of the configuration is written, as writing a value settles one', () => {
    const doc = tasks()
    addPlaceConflict(doc, { map: 'fields', id: 't-title', key: 'description' }, [{ value: 'A', by: 'Ana' }, { value: 'B', by: 'Ben' }])
    addPlaceConflict(doc, { map: 'fields', id: 't-title', key: 'name' }, [{ value: 'Chore', by: 'Ana' }, { value: 'Job', by: 'Ben' }])
    applyChanges(doc, [{ op: 'change_field', field: 't-title', description: 'C' }])
    expect(readStructure(doc).conflicts!.map((each) => each.key)).toEqual(['name'])
    expect(readStructure(doc).tables[0]!.fields[0]).toMatchObject({ description: 'C' })
    expect(readStructure(doc).tables[0]!.fields[0]).not.toHaveProperty('unsettled')
  })
})

describe("conflicts over a record's value", () => {
  const argued = () => {
    const doc = tasks()
    const [made] = applyChanges(doc, [{ op: 'add_record', table: T, values: { 't-title': 'Water plants' } }])
    addConflict(doc, made!.id, 't-title', [{ value: 'Water the plants', by: 'Ana' }, { value: 'Water the ferns', by: 'Ben' }])
    return { doc, record: made!.id }
  }

  it('settles one by keeping a candidate, as writing that candidate does', () => {
    const { doc, record } = argued()
    const written = new Y.Doc()
    Y.applyUpdate(written, Y.encodeStateAsUpdate(doc))
    applyChanges(doc, [{ op: 'settle_conflict', record, field: 't-title', value: 'Water the ferns' }])
    setValue(written, record, 't-title', 'Water the ferns')
    expect(readRecords(doc, { record })).toEqual([{ id: record, values: { 't-title': 'Water the ferns' } }])
    expect(listConflicts(doc)).toEqual([])
    expect(readRecords(doc, { table: T })).toEqual(readRecords(written, { table: T }))
  })

  it('refuses a value that is none of the candidates, and changes nothing', () => {
    const { doc, record } = argued()
    expect(() => applyChanges(doc, [{ op: 'settle_conflict', record, field: 't-title', value: 'Plant watering' }])).toThrow(`"value" must be one of the conflict's candidates`)
    expect(readRecords(doc, { record })[0]!.conflicts!['t-title']!.map((each) => each.value)).toEqual(['Water the plants', 'Water the ferns', 'Water plants'])
  })

  it('refuses where no conflict is open', () => {
    const { doc, record } = argued()
    applyChanges(doc, [{ op: 'settle_conflict', record, field: 't-title', value: 'Water the ferns' }])
    expect(() => applyChanges(doc, [{ op: 'settle_conflict', record, field: 't-title', value: 'Water the ferns' }])).toThrow('no conflict is open there')
    expect(() => applyChanges(doc, [{ op: 'settle_conflict', record, field: 't-status', value: null }])).toThrow('no conflict is open there')
  })
})

/** A document that keeps restaurants in one table. */
function places() {
  const doc = new Y.Doc()
  addTable(doc, 'Places', 'r-places')
  addField(doc, { id: 'r-name', name: 'Restaurant', kind: 'text', parent: 'r-places' })
  addField(doc, { id: 'r-contact', name: 'Phone or rewards number', kind: 'text', parent: 'r-places' })
  addField(doc, { id: 'r-notes', name: 'Notes', kind: 'text', parent: 'r-places' })
  return doc
}

describe('reading a document as data', () => {
  it('describes the fields and their choices', () => {
    const doc = tasks()
    const structure = readStructure(doc)
    expect(structure.tables[0]!.fields.map((field) => field.name)).toEqual(['Task', 'Status', 'Assigned to', 'When', 'Notes'])
    expect(structure.tables[0]!.fields[1]!.choices!.map((choice) => choice.name)).toEqual(['To do', 'Doing', 'Blocked', 'Done'])
  })

  it('reads text as Markdown, a reference that holds several as the ids it points at, and schedules with what is due', () => {
    const doc = tasks()
    const [, first, second] = applyChanges(doc, [
      { op: 'add_field', table: T, name: 'Blocks', kind: 'reference', target: T, several: true, as: 'blocks' },
      { op: 'add_record', table: T, as: 'a', values: { 't-title': 'Water plants', 't-notes': 'Use the **small** can.', 't-when': { start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } } } },
      { op: 'add_record', table: T, as: 'b', values: { 't-title': 'Buy a can' } },
      { op: 'add_link', field: '@blocks', from: '@b', to: '@a' },
      { op: 'set_outcome', record: '@a', field: 't-when', scheduled: '2026-01-05', state: 'done', on: '2026-01-05' },
    ])
    const blocks = readStructure(doc).tables[0]!.fields.find((field) => field.name === 'Blocks')!.id
    const read = readRecords(doc, { table: T })
    expect(read[0]).toEqual({
      id: first!.id,
      values: {
        't-title': 'Water plants',
        't-notes': 'Use the **small** can.',
        't-when': { start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } },
      },
      due: { 't-when': '2026-01-12' },
      outcomes: { 't-when': [{ scheduled: '2026-01-05', state: 'done', on: '2026-01-05' }] },
    })
    expect(read[1]).toEqual({ id: second!.id, values: { 't-title': 'Buy a can', [blocks]: [first!.id] } })
  })

  it('reads through an upcoming block inside others only what they and it let through, with what has been recorded', () => {
    const doc = tasks()
    const weekly = { start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } }
    const done = readStructure(doc).tables[0]!.fields.find((field) => field.id === 't-status')!.choices!.find((choice) => choice.name === 'Done')!.id
    const [, project, watering] = applyChanges(doc, [
      { op: 'add_field', table: T, name: 'Part of', kind: 'reference', target: T, as: 'part' },
      { op: 'add_record', table: T, values: { 't-title': 'Garden' }, as: 'garden' },
      { op: 'add_record', table: T, values: { 't-title': 'Water plants', 't-when': weekly, '@part': '@garden' }, as: 'watering' },
      { op: 'add_record', table: T, values: { 't-title': 'Weed', 't-when': weekly, '@part': '@garden', 't-status': done } },
      { op: 'add_record', table: T, values: { 't-title': 'Elsewhere', 't-when': weekly } },
      { op: 'set_outcome', record: '@watering', field: 't-when', scheduled: '2026-01-05', state: 'done', on: '2026-01-06' },
      { op: 'add_block', id: 'page', block: { kind: 'record', of: T } },
      { op: 'add_block', id: 'open', in: 'page', block: { kind: 'stack', filters: [{ field: 't-status', test: 'empty' }] } },
      { op: 'add_block', id: 'coming', in: 'open', block: { kind: 'upcoming', of: T, field: 't-when', through: '@part' } },
    ])
    // Of the garden's tasks, the one with no status: the stack around the block filters the rest out.
    expect(readRecords(doc, { block: 'coming', record: project!.id })).toEqual([
      { id: watering!.id, values: { 't-title': 'Water plants', 't-when': weekly }, due: { 't-when': '2026-01-12' }, outcomes: { 't-when': [{ scheduled: '2026-01-05', state: 'done', on: '2026-01-06' }] } },
    ])
    expect(() => readRecords(doc, { block: 'coming' })).toThrow('give that record as "record"')
  })

  it('reads through an upcoming block the records that have a schedule, each with what it is called and what is due', () => {
    const doc = tasks()
    const [watering] = applyChanges(doc, [
      { op: 'add_record', table: T, values: { 't-title': 'Water plants', 't-notes': 'Use the small can.', 't-when': { start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } } } },
      { op: 'add_record', table: T, values: { 't-title': 'Buy a can' } },
      { op: 'add_block', id: 'coming', block: { kind: 'upcoming', of: T, field: 't-when' } },
    ])
    expect(readRecords(doc, { block: 'coming' })).toEqual([
      { id: watering!.id, values: { 't-title': 'Water plants', 't-when': { start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } } }, due: { 't-when': '2026-01-05' } },
    ])
  })

  it('reads one record on its own', () => {
    const doc = tasks()
    const [, pack] = applyChanges(doc, [
      { op: 'add_record', table: T, values: { 't-title': 'Move house' } },
      { op: 'add_record', table: T, values: { 't-title': 'Pack' } },
    ])
    expect(readRecords(doc, { record: pack!.id })).toEqual([{ id: pack!.id, values: { 't-title': 'Pack' } }])
    expect(() => readRecords(doc, { record: 'nope' })).toThrow(OperationError)
  })

  it('keeps every field and record in a table: neither is made without one, and nothing is read without saying which', () => {
    const doc = tasks()
    expect(() => applyChanges(doc, [{ op: 'add_field', name: 'Loose', kind: 'text' }])).toThrow('give "table": a field belongs to one')
    expect(() => applyChanges(doc, [{ op: 'add_record' }])).toThrow('give "table": a record belongs to one')
    expect(() => applyChanges(doc, [{ op: 'add_field', table: T, name: 'Part of', kind: 'reference', target: null }])).toThrow('"target" must be a string')
    expect(() => applyChanges(doc, [{ op: 'name_records_by', field: 't-title' }])).toThrow('"of" must be a string')
    expect(() => readRecords(doc)).toThrow('give "table", "record" or "block"')
    expect(readStructure(doc)).not.toHaveProperty('fields')
    expect(readDocumentSummary(doc)).not.toHaveProperty('fields')
  })

  it('knows no list field: none can be added, and a field is added only to a table that exists', () => {
    const doc = tasks()
    expect(() => applyChanges(doc, [{ op: 'add_field', table: T, name: 'Steps', kind: 'list' }])).toThrow(OperationError)
    expect(() => applyChanges(doc, [{ op: 'add_field', name: 'Step', kind: 'text', table: 't-title' }])).toThrow(OperationError)
  })
})

describe('changing a document through named operations', () => {
  it('moves a record among the rows a block shows, leaving the ones it does not show where they are', () => {
    const doc = tasks()
    const [a, b, c, d] = applyChanges(doc, ['A', 'B', 'C', 'D'].map((title) => ({ op: 'add_record', table: T, values: { 't-title': title } })))
    const titles = () => readRecords(doc, { table: T }).map((record) => record.values['t-title'])
    // A block that shows A, C and D has D dragged to the top of them: B, which it does not show, stays second.
    applyChanges(doc, [{ op: 'move_record', record: d!.id, among: [a!.id, c!.id, d!.id], index: 0 }])
    expect(titles()).toEqual(['D', 'A', 'B', 'C'])
    applyChanges(doc, [{ op: 'move_record', record: d!.id, among: [d!.id, a!.id, c!.id], index: 2 }])
    expect(titles()).toEqual(['A', 'B', 'C', 'D'])
    expect(() => applyChanges(doc, [{ op: 'move_record', record: b!.id, index: 0, nestBy: 't-title' }])).toThrow('"nestBy" goes with "among"')
    expect(() => applyChanges(doc, [{ op: 'move_record', record: b!.id, index: 0, among: 'all' }])).toThrow('"among" must be a list of record ids')
  })

  it('moves a record among the rows of a block that nests, under what the row it lands on is under', () => {
    const doc = tasks()
    const [part, a, b, c] = applyChanges(doc, [
      { op: 'add_field', table: T, name: 'Part of', kind: 'reference', target: T, as: 'part' },
      { op: 'add_record', table: T, values: { 't-title': 'A' }, as: 'a' },
      { op: 'add_record', table: T, values: { 't-title': 'B', '@part': '@a' } },
      { op: 'add_record', table: T, values: { 't-title': 'C' } },
    ])
    // The rows read A, B (under A), C. C dropped on B's row takes its place under A, ahead of B.
    applyChanges(doc, [{ op: 'move_record', record: c!.id, among: [a!.id, b!.id, c!.id], index: 1, nestBy: part!.id }])
    const under = readRecords(doc, { table: T }).filter((record) => record.values[part!.id] === a!.id)
    expect(under.map((record) => record.values['t-title'])).toEqual(['C', 'B'])
  })

  it('makes every change in a list or none of them', () => {
    const doc = tasks()
    const before = Y.encodeStateAsUpdate(doc)
    expect(() =>
      applyChanges(doc, [
        { op: 'add_record', table: T, values: { 't-title': 'Kept?' } },
        { op: 'add_field', table: T, name: 'Cost', kind: 'money' },
      ]),
    ).toThrow('change 1 (add_field): unknown field kind money')
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
    expect(readRecords(doc, { table: T })).toEqual([])
  })

  it('refuses a value its field cannot hold, as the app does', () => {
    const doc = tasks()
    expect(() => applyChanges(doc, [{ op: 'add_record', table: T, values: { 't-status': 'Done' } }])).toThrow(OperationError)
    expect(() => applyChanges(doc, [{ op: 'add_record', table: T, values: { 't-when': { start: 'tomorrow' } } }])).toThrow('takes a schedule')
    expect(() => applyChanges(doc, [{ op: 'add_record', table: T, values: { nope: 1 } }])).toThrow('no field nope')
  })

  it('names a person only from the people it is told may be named', () => {
    const doc = tasks()
    const people = { u1: 'Ana' }
    const [record] = applyChanges(doc, [{ op: 'add_record', table: T, values: { 't-assignee': 'u1' } }], { people })
    expect(readRecords(doc, { table: T })[0]!.values['t-assignee']).toBe('u1')
    expect(() => applyChanges(doc, [{ op: 'set_values', record: record!.id, values: { 't-assignee': 'u2' } }], { people })).toThrow('member of this collection')
  })

  it('names again someone the document already remembers, after they have left the collection', () => {
    const doc = tasks()
    const [record] = applyChanges(doc, [{ op: 'add_record', table: T, values: { 't-assignee': 'u1' } }], { people: { u1: 'Ana' } })
    applyChanges(doc, [{ op: 'set_values', record: record!.id, values: { 't-assignee': null } }])
    applyChanges(doc, [{ op: 'set_values', record: record!.id, values: { 't-assignee': 'u1' } }], { people: {} })
    expect(readRecords(doc, { table: T })[0]!.values['t-assignee']).toBe('u1')
  })

  it('writes in the document itself, so a change is known by the number of the copy it was made in', () => {
    const doc = tasks()
    const before = new Set(Y.decodeStateVector(Y.encodeStateVector(doc)).keys())
    const heard: boolean[] = []
    doc.on('afterTransaction', (transaction: Y.Transaction) => heard.push(transaction.local))
    applyChanges(doc, [
      { op: 'add_record', table: T, values: { 't-title': 'A' }, as: 'a' },
      { op: 'set_values', record: '@a', values: { 't-title': 'B' } },
    ])
    const after = [...Y.decodeStateVector(Y.encodeStateVector(doc)).keys()].filter((client) => !before.has(client) && client !== doc.clientID)
    // Nothing writes under another number, and the list is one change of the document's own.
    expect(after).toEqual([])
    expect(heard).toEqual([true])
    expect(readRecords(doc, { table: T }).map((record) => record.values['t-title'])).toEqual(['B'])
  })

  it('reaches other clients as an ordinary update that combines with theirs', () => {
    const server = tasks()
    const device = new Y.Doc()
    Y.applyUpdate(device, Y.encodeStateAsUpdate(server))
    const [record] = applyChanges(server, [{ op: 'add_record', table: T, values: { 't-title': 'Draft', 't-notes': 'One.\n\nTwo.' } }])
    Y.applyUpdate(device, Y.encodeStateAsUpdate(server, Y.encodeStateVector(device)))

    // Offline, the device adds a record of its own while the agent edits the text.
    applyChanges(device, [{ op: 'add_record', table: T, values: { 't-title': 'From the device' } }])
    applyChanges(server, [{ op: 'edit_text', record: record!.id, field: 't-notes', find: 'Two.', replace: 'Two, and three.' }])
    Y.applyUpdate(server, Y.encodeStateAsUpdate(device, Y.encodeStateVector(server)))

    const read = readRecords(server, { table: T })
    expect(read.map((each) => each.values['t-title']).sort()).toEqual(['Draft', 'From the device'])
    expect(read.find((each) => each.id === record!.id)!.values['t-notes']).toBe('One.\n\nTwo, and three.')
  })

  it('edits text only where the words to find match exactly once', () => {
    const doc = tasks()
    const [record] = applyChanges(doc, [{ op: 'add_record', table: T, values: { 't-notes': 'la la' } }])
    const edit = (find: string) => applyChanges(doc, [{ op: 'edit_text', record: record!.id, field: 't-notes', find, replace: 'x' }])
    expect(() => edit('la')).toThrow('matches 2')
    expect(() => edit('zz')).toThrow('matches 0')
  })

  it('changes fields, nests records by a reference to their own table and removes them', () => {
    const doc = tasks()
    const [a, b] = applyChanges(doc, [
      { op: 'add_record', table: T, values: { 't-title': 'A' } },
      { op: 'add_record', table: T, values: { 't-title': 'B' } },
    ])
    const [part] = applyChanges(doc, [
      { op: 'add_field', table: T, name: 'Part of', kind: 'reference', target: T, owned: true },
      { op: 'change_field', field: 't-title', name: 'Title', index: 1 },
      { op: 'change_field', field: 't-notes', hidden: true },
      { op: 'add_choice', field: 't-status', name: 'Waiting' },
    ])
    applyChanges(doc, [
      { op: 'set_values', record: b!.id, values: { [part!.id]: a!.id } },
      { op: 'move_record', record: b!.id, index: 0 },
    ])
    const structure = readStructure(doc)
    expect(structure.tables[0]!.fields.slice(0, 2).map((field) => field.name)).toEqual(['Status', 'Title'])
    expect(structure.tables[0]!.fields.find((field) => field.id === 't-notes')!.hidden).toBe(true)
    expect(structure.tables[0]!.fields[0]!.choices!.at(-1)!.name).toBe('Waiting')
    // What a record sits under is a value like any other, and its place is among all the records of its table.
    expect(readRecords(doc, { table: T })[0]).toMatchObject({ id: b!.id, values: { [part!.id]: a!.id } })
    expect(readRecords(doc, { table: T })[0]).not.toHaveProperty('under')
    expect(() => applyChanges(doc, [{ op: 'move_record', record: a!.id, under: b!.id }])).toThrow('"index" must be a position counted from 0')

    // The record under it was filled in, and so was the field: neither goes until the call accepts it.
    expect(() => applyChanges(doc, [{ op: 'delete_record', record: a!.id }])).toThrow('change 0 (delete_record), deleting the record “A”: 1 filled-in record deleted. Repeat the call with "confirm": true to make them all')
    expect(() => applyChanges(doc, [{ op: 'delete_field', field: 't-title' }])).toThrow('2 values emptied in records that stay')
    expect(readRecords(doc, { table: T })).toHaveLength(2)
    applyChanges(doc, [{ op: 'delete_record', record: a!.id }, { op: 'delete_field', field: 't-when' }], {}, { confirm: true })
    expect(readRecords(doc, { table: T })).toEqual([])
    expect(readStructure(doc).tables[0]!.fields.some((field) => field.id === 't-when')).toBe(false)
  })

  it('keeps text that merely looks like a name given earlier', () => {
    const doc = tasks()
    const [part] = applyChanges(doc, [
      { op: 'add_field', table: T, as: 'part', name: 'Part of', kind: 'reference', target: T },
      { op: 'add_record', table: T, as: 'home', values: { 't-title': 'First' } },
      { op: 'add_record', table: T, values: { 't-title': '@work', 't-notes': '@home', '@part': '@home' } },
    ])
    const [first, second] = readRecords(doc, { table: T })
    expect(second).toMatchObject({ values: { 't-title': '@work', 't-notes': '@home', [part!.id]: first!.id } })
  })

  it('picks a choice made earlier in the same list by the name it was given', () => {
    const doc = tasks()
    const [choice] = applyChanges(doc, [
      { op: 'add_choice', field: 't-status', name: 'Waiting', as: 'waiting' },
      { op: 'add_record', table: T, values: { 't-status': '@waiting' } },
    ])
    expect(readRecords(doc, { table: T })[0]!.values['t-status']).toBe(choice!.id)
  })

  it('says which text field the records of a table are named by', () => {
    const doc = places()
    expect(readStructure(doc).tables[0]!.nameBy).toBe('r-name')
    applyChanges(doc, [{ op: 'name_records_by', of: 'r-places', field: 'r-contact' }])
    expect(readStructure(doc).tables[0]!.nameBy).toBe('r-contact')
    expect(readDocumentSummary(doc).tables[0]!.nameBy).toBe('r-contact')
    expect(() => applyChanges(doc, [{ op: 'name_records_by', of: 'r-notes', field: 'r-name' }])).toThrow(OperationError)

    const [table, , second] = applyChanges(doc, [
      { op: 'add_table', name: 'People', as: 'people' },
      { op: 'add_field', name: 'Nickname', kind: 'text', table: '@people' },
      { op: 'add_field', name: 'Full name', kind: 'text', table: '@people', as: 'full' },
      { op: 'name_records_by', of: '@people', field: '@full' },
    ])
    expect(readStructure(doc).tables.find((each) => each.id === table!.id)!.nameBy).toBe(second!.id)
  })

})

describe('reading a document the way a person moves through it', () => {
  const restaurants = () => {
    const doc = places()
    const created = applyChanges(doc, [
      { op: 'add_record', table: 'r-places', values: { 'r-name': 'Athens Pizza', 'r-contact': '555-0100' } },
      { op: 'add_record', table: 'r-places', values: { 'r-name': 'Biscuitville' } },
      { op: 'add_record', table: 'r-places', values: { 'r-name': 'Cava' } },
    ])
    return { doc, athens: created[0]!.id }
  }

  it('summarizes the tables with their fields, leaving the detail to the full structure', () => {
    const { doc } = restaurants()
    const summary = readDocumentSummary(doc)
    expect(summary.tables).toMatchObject([{ id: 'r-places', name: 'Places', nameBy: 'r-name' }])
    expect(summary.tables[0]!.fields).toEqual([
      { id: 'r-name', name: 'Restaurant', kind: 'text' },
      { id: 'r-contact', name: 'Phone or rewards number', kind: 'text' },
      { id: 'r-notes', name: 'Notes', kind: 'text' },
    ])
    expect(JSON.stringify(summary).length).toBeLessThan(JSON.stringify(readStructure(doc)).length)
  })

  it('counts a choice field\'s choices in the summary without listing them', () => {
    const doc = tasks()
    expect(readDocumentSummary(doc).tables[0]!.fields.find((field) => field.id === 't-status')).toEqual({ id: 't-status', name: 'Status', kind: 'choice', choices: 4 })
  })

  it('reads a level as its records in full, never a part of one', () => {
    const { doc, athens } = restaurants()
    expect(readPaged(doc, { table: 'r-places' })).toEqual({
      total: 3,
      records: [
        { id: athens, values: { 'r-name': 'Athens Pizza', 'r-contact': '555-0100' } },
        expect.objectContaining({ values: { 'r-name': 'Biscuitville' } }),
        expect.objectContaining({ values: { 'r-name': 'Cava' } }),
      ],
    })
  })

  it('gives a page at a time and says where the next one starts', () => {
    const { doc } = restaurants()
    const first = readPaged(doc, { table: 'r-places', limit: 2 }) as ReadList<ReadRecord>
    expect(first.records.map((row) => row.values['r-name'])).toEqual(['Athens Pizza', 'Biscuitville'])
    expect(first.next).toBe('2')
    const second = readPaged(doc, { table: 'r-places', limit: 2, cursor: first.next }) as ReadList<ReadRecord>
    expect(second.records.map((row) => row.values['r-name'])).toEqual(['Cava'])
    expect(second.next).toBeUndefined()
  })

  it('refuses a limit or cursor it cannot use', () => {
    const { doc } = restaurants()
    expect(() => readPaged(doc, { table: 'r-places', limit: 0 })).toThrow(OperationError)
    expect(() => readPaged(doc, { table: 'r-places', limit: 201 })).toThrow(OperationError)
    expect(() => readPaged(doc, { table: 'r-places', cursor: 'x' })).toThrow(OperationError)
  })

  it('opens one record with its values and what it is called', () => {
    const { doc, athens } = restaurants()
    expect(readPaged(doc, { record: athens })).toEqual({ id: athens, name: 'Athens Pizza', values: { 'r-name': 'Athens Pizza', 'r-contact': '555-0100' } })
  })

})

describe('tables and references as data', () => {
  const orders = () => {
    const doc = new Y.Doc()
    const created = applyChanges(doc, [
      { op: 'add_table', name: 'Restaurants', as: 'restaurants' },
      { op: 'add_field', name: 'Name', kind: 'text', table: '@restaurants', as: 'name' },
      { op: 'add_table', name: 'Orders', as: 'orders' },
      { op: 'add_field', name: 'What', kind: 'text', table: '@orders', as: 'what' },
      { op: 'add_field', name: 'Restaurant', kind: 'reference', table: '@orders', target: '@restaurants', listed: true, as: 'at' },
      { op: 'add_record', table: '@restaurants', values: { '@name': 'Diner' }, as: 'diner' },
      { op: 'add_record', table: '@orders', values: { '@what': 'Pancakes', '@at': '@diner' }, as: 'pancakes' },
    ])
    return { doc, ids: Object.fromEntries(created.map((each) => [each.as!, each.id])) as Record<string, string> }
  }

  it('builds tables, a reference between them and their records in one list of changes', () => {
    const { doc, ids } = orders()
    const read = readPaged(doc, { table: ids.orders! }) as ReadList<{ id: string; values: Record<string, unknown> }>
    expect(read.records).toEqual([{ id: ids.pancakes, values: { [ids.what!]: 'Pancakes', [ids.at!]: ids.diner } }])
  })

  it('outlines each table with its fields and where its references point', () => {
    const { doc, ids } = orders()
    const summary = readDocumentSummary(doc)
    expect(summary.tables.map((table) => [table.name, table.fields.map((field) => field.name)])).toEqual([
      ['Restaurants', ['Name']],
      ['Orders', ['What', 'Restaurant']],
    ])
    expect(summary.tables[1]!.fields[1]).toMatchObject({ kind: 'reference', target: ids.restaurants })
    expect(readStructure(doc).tables[1]!.fields[1]).toMatchObject({ kind: 'reference', target: ids.restaurants })
    expect(readDocumentSummary(new Y.Doc()).tables).toEqual([])
  })

  it('sets every record a reference that holds several points at in one value, and narrows a block by any of them', () => {
    const { doc, ids } = orders()
    const [also, , cafe] = applyChanges(doc, [
      { op: 'add_field', name: 'Also from', kind: 'reference', table: ids.orders, target: ids.restaurants, several: true, as: 'also' },
      { op: 'add_record', table: ids.orders, values: { [ids.what!]: 'Waffles' }, as: 'waffles' },
      { op: 'add_record', table: ids.restaurants, values: { [ids.name!]: 'Cafe' }, as: 'cafe' },
      { op: 'set_values', record: ids.pancakes, values: { '@also': ['@cafe', ids.diner] } },
      { op: 'set_values', record: '@waffles', values: { '@also': [ids.diner] } },
      { op: 'add_block', id: 'place', block: { kind: 'record', of: ids.restaurants } },
      { op: 'add_block', id: 'from-cafe', in: 'place', block: { kind: 'table', name: 'From here too', of: ids.orders, fields: [ids.what], through: '@also' } },
    ])
    expect(readStructure(doc).tables[1]!.fields[2]).toMatchObject({ kind: 'reference', several: true })
    expect(readRecords(doc, { record: ids.pancakes! })[0]!.values[also!.id]).toEqual([cafe!.id, ids.diner])
    expect((readPaged(doc, { block: 'from-cafe', record: cafe!.id }) as ReadList<ReadRecord>).records.map((record) => record.values[ids.what!])).toEqual(['Pancakes'])

    applyChanges(doc, [{ op: 'set_values', record: ids.pancakes, values: { [also!.id]: [ids.diner] } }])
    expect(readRecords(doc, { record: ids.pancakes! })[0]!.values[also!.id]).toEqual([ids.diner])
    expect(() => applyChanges(doc, [{ op: 'set_values', record: ids.pancakes, values: { [also!.id]: ids.diner } }])).toThrow('give a list of record ids')

    const narrow = [{ op: 'set_values', record: ids.pancakes, values: { [also!.id]: [cafe!.id, ids.diner] } }, { op: 'change_field', field: also!.id, several: false }]
    expect(() => applyChanges(doc, narrow)).toThrow('1 record keeping only the first record it points at')
    applyChanges(doc, narrow, {}, { confirm: true })
    expect(readRecords(doc, { record: ids.pancakes! })[0]!.values[also!.id]).toBe(cafe!.id)
    expect(readStructure(doc).tables[1]!.fields[2]).not.toHaveProperty('several')
  })

  it('refuses a reference to a record of another table, and a table that is not there', () => {
    const { doc, ids } = orders()
    expect(() => applyChanges(doc, [{ op: 'set_values', record: ids.pancakes, values: { [ids.at!]: ids.pancakes } }])).toThrow(OperationError)
    expect(() => applyChanges(doc, [{ op: 'add_record', table: 'nowhere' }])).toThrow(OperationError)
    expect(() => readPaged(doc, { table: 'nowhere' })).toThrow(OperationError)
  })

  it('renames a table, and deletes one with its records', () => {
    const { doc, ids } = orders()
    expect(() => applyChanges(doc, [{ op: 'delete_table', table: ids.restaurants }])).toThrow('1 filled-in record deleted; 1 value emptied in records that stay')
    applyChanges(doc, [{ op: 'change_table', table: ids.orders, name: 'Meals' }, { op: 'delete_table', table: ids.restaurants }], {}, { confirm: true })
    expect(readStructure(doc).tables).toMatchObject([{ name: 'Meals' }])
    expect(() => applyChanges(doc, [{ op: 'change_table', table: ids.orders }])).toThrow(OperationError)
    expect(readDocumentSummary(doc).tables!.map((table) => table.name)).toEqual(['Meals'])
    expect((readPaged(doc, { table: ids.orders! }) as ReadList<ReadRecord>).records).toEqual([{ id: ids.pancakes, values: { [ids.what!]: 'Pancakes' } }])
  })

  it('opens a record with the start of the records that point at it, only where the reference is listed', () => {
    const { doc, ids } = orders()
    const page = readPaged(doc, { record: ids.diner! }) as ReadPage
    expect(page.referring).toEqual({ [ids.at!]: { records: [{ id: ids.pancakes, name: 'Pancakes' }], total: 1 } })
    expect((readPaged(doc, { record: ids.pancakes! }) as ReadPage).referring).toBeUndefined()

    applyChanges(doc, [{ op: 'change_field', field: ids.at, listed: false }])
    expect((readPaged(doc, { record: ids.diner! }) as ReadPage).referring).toBeUndefined()
    expect(readStructure(doc).tables[1]!.fields[1]).not.toHaveProperty('listed')
  })

  it('sets whether a reference field\'s record belongs to what it points at, and deletes what a deleted record owns', () => {
    const { doc, ids } = orders()
    expect(readStructure(doc).tables[1]!.fields[1]).not.toHaveProperty('owned')

    applyChanges(doc, [{ op: 'change_field', field: ids.at, owned: true }])
    expect(readStructure(doc).tables[1]!.fields[1]).toMatchObject({ owned: true })
    applyChanges(doc, [{ op: 'delete_record', record: ids.diner }], {}, { confirm: true })
    expect(() => readPaged(doc, { record: ids.pancakes! })).toThrow(OperationError)
  })

  it('lists nothing on a page for a reference nobody asked to list', () => {
    const doc = new Y.Doc()
    const made = applyChanges(doc, [
      { op: 'add_table', name: 'Places', as: 'places' },
      { op: 'add_field', name: 'Name', kind: 'text', table: '@places', as: 'name' },
      { op: 'add_table', name: 'People', as: 'people' },
      { op: 'add_field', name: 'Favourite', kind: 'reference', table: '@people', target: '@places', as: 'favourite' },
      { op: 'add_record', table: '@places', values: { '@name': 'Diner' }, as: 'diner' },
      { op: 'add_record', table: '@people', values: { '@favourite': '@diner' } },
    ])
    const diner = made.find((each) => each.as === 'diner')!.id
    expect((readPaged(doc, { record: diner }) as ReadPage).referring).toBeUndefined()
    applyChanges(doc, [{ op: 'change_field', field: made.find((each) => each.as === 'favourite')!.id, listed: true }])
    expect((readPaged(doc, { record: diner }) as ReadPage).referring).toBeDefined()
  })
})

describe('what a document shows, as data', () => {
  it('is its blocks and nothing else: pages, named views and saved views are not read or changed', () => {
    const doc = tasks()
    expect(Object.keys(readStructure(doc)).sort()).toEqual(['blocks', 'tables'])
    expect(readDocumentSummary(doc)).not.toHaveProperty('views')
    for (const op of ['set_screen', 'delete_screen', 'set_start', 'add_lens', 'change_lens', 'delete_lens', 'add_view', 'change_view', 'delete_view']) {
      expect(() => applyChanges(doc, [{ op, id: 'x', name: 'x', screen: { kind: 'tabs', name: '', views: [] } }]), op).toThrow('unknown operation')
    }
  })
})

describe('blocks through operations', () => {
  const structured = () => {
    const doc = new Y.Doc()
    const made = applyChanges(doc, [
      { op: 'add_table', name: 'Places', as: 'places' },
      { op: 'add_field', name: 'Name', kind: 'text', table: '@places', as: 'name' },
      { op: 'add_table', name: 'Orders', as: 'orders' },
      { op: 'add_field', name: 'What', kind: 'text', table: '@orders', as: 'what' },
      { op: 'add_field', name: 'At', kind: 'reference', table: '@orders', target: '@places', as: 'at' },
    ])
    return { doc, ids: Object.fromEntries(made.map((each) => [each.as, each.id])) as Record<string, string> }
  }

  it('adds blocks in any order within one list of changes and reads them back from the top down', () => {
    const { doc, ids } = structured()
    const made = applyChanges(doc, [
      { op: 'add_block', id: 'places', block: { kind: 'list', name: 'Places', of: ids.places, fields: [ids.name], opens: 'place' } },
      { op: 'add_block', id: 'place', block: { kind: 'record', name: 'Place', of: ids.places } },
      { op: 'add_block', in: 'place', block: { kind: 'table', name: 'Orders', of: ids.orders, through: ids.at, fields: 'all' }, as: 'orders' },
      { op: 'add_block', in: 'place', index: 0, block: { kind: 'field', field: ids.name } },
    ])
    expect(made.map((each) => each.id).slice(0, 2)).toEqual(['places', 'place'])
    const { blocks } = readStructure(doc)
    expect(blocks.map((block) => [block.kind, block.in])).toEqual([
      ['list', null],
      ['record', null],
      ['field', 'place'],
      ['table', 'place'],
    ])
    expect(blocks[3]).toMatchObject({ id: made[2]!.id, name: 'Orders', of: ids.orders, through: ids.at, fields: 'all' })
    expect(blocks[0]).not.toHaveProperty('order')
  })

  it('changes only what is given, clears with null, moves and deletes', () => {
    const { doc, ids } = structured()
    applyChanges(doc, [
      { op: 'add_block', id: 'a', block: { kind: 'table', name: 'A', of: ids.places, fields: 'all', search: true } },
      { op: 'add_block', id: 'b', block: { kind: 'stack', name: 'B' } },
      { op: 'add_block', id: 'c', block: { kind: 'text', name: 'C' } },
    ])
    applyChanges(doc, [
      { op: 'change_block', block: 'a', set: { name: 'Every place', search: null, fields: [ids.name] } },
      { op: 'move_block', block: 'c', in: 'b' },
      { op: 'move_block', block: 'b', index: 0 },
    ])
    expect(readStructure(doc).blocks).toEqual([
      { id: 'b', in: null, kind: 'stack', name: 'B' },
      { id: 'c', in: 'b', kind: 'text', name: 'C' },
      { id: 'a', in: null, kind: 'table', name: 'Every place', of: ids.places, fields: [ids.name] },
    ])
    applyChanges(doc, [{ op: 'move_block', block: 'c', in: null }, { op: 'delete_block', block: 'b' }], {}, { confirm: true })
    expect(readStructure(doc).blocks.map((block) => block.id)).toEqual(['a', 'c'])
  })

  it('refuses a list of changes that leaves rows opening a block that is not there, and changes nothing', () => {
    const { doc, ids } = structured()
    expect(() => applyChanges(doc, [{ op: 'add_block', id: 'places', block: { kind: 'list', of: ids.places, fields: 'all', opens: 'nowhere' } }])).toThrow('places → nowhere')
    expect(() => applyChanges(doc, [{ op: 'add_block', block: { kind: 'grid' } }])).toThrow('a block needs a kind')
    expect(() => applyChanges(doc, [{ op: 'add_block', block: { kind: 'field', field: ids.name } }])).toThrow('hands it a record')
    expect(readStructure(doc).blocks).toEqual([])
  })

  // A row opening a block someone deleted meanwhile, as combining their changes leaves it.
  const dangling = () => {
    const { doc, ids } = structured()
    applyChanges(doc, [
      { op: 'add_block', id: 'place', block: { kind: 'record', of: ids.places } },
      { op: 'add_block', id: 'places', block: { kind: 'list', of: ids.places, fields: 'all', opens: 'place' } },
      { op: 'add_block', id: 'other', block: { kind: 'stack', name: 'Other' } },
      { op: 'add_block', id: 'spare', block: { kind: 'text', name: 'Spare' } },
    ])
    doc.getMap('blocks').delete('place')
    return { doc, ids }
  }

  it('leaves a row that already opens a block that is not there for someone to settle, and makes changes that do not touch it', () => {
    const { doc, ids } = dangling()
    applyChanges(doc, [{ op: 'change_block', block: 'other', set: { name: 'Renamed' } }])
    applyChanges(doc, [{ op: 'add_block', id: 'more', block: { kind: 'table', of: ids.orders, fields: 'all' } }])
    applyChanges(doc, [{ op: 'delete_block', block: 'spare' }], {}, { confirm: true })
    expect(readStructure(doc).blocks.map((block) => block.id)).toEqual(['places', 'other', 'more'])
    expect(readStructure(doc).blocks[1]).toMatchObject({ name: 'Renamed' })
    expect(missingBlocks(doc)).toEqual(['places → place'])
  })

  it('marks on read a block whose rows open one that is not there, and no other, until it is settled', () => {
    const { doc } = dangling()
    const marked = readStructure(doc).blocks.filter((block) => 'opensMissing' in block)
    expect(marked).toEqual([expect.objectContaining({ id: 'places', opens: 'place', opensMissing: true })])
    applyChanges(doc, [{ op: 'change_block', block: 'places', set: { opens: null } }])
    expect(readStructure(doc).blocks.some((block) => 'opensMissing' in block)).toBe(false)
  })

  it('still refuses a list that makes another row open a block that is not there, naming only that one', () => {
    const { doc, ids } = dangling()
    let refused: unknown
    try {
      applyChanges(doc, [{ op: 'add_block', id: 'orders', block: { kind: 'list', of: ids.orders, fields: 'all', opens: 'nowhere' } }])
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(OperationError)
    expect((refused as OperationError).message).toBe("a block's rows open one that does not exist: orders → nowhere")
    expect(readStructure(doc).blocks.map((block) => block.id)).toEqual(['places', 'other', 'spare'])
  })

  it('reads what a block shows: its records narrowed, filtered and ordered as it and the blocks around it say, with its fields', () => {
    const { doc, ids } = structured()
    const made = applyChanges(doc, [
      { op: 'add_field', name: 'Done', kind: 'checkbox', table: ids.orders, as: 'done' },
      { op: 'add_record', table: ids.places, values: { [ids.name!]: 'Diner' }, as: 'diner' },
      { op: 'add_record', table: ids.places, values: { [ids.name!]: 'Cafe' }, as: 'cafe' },
      { op: 'add_record', table: ids.orders, values: { [ids.what!]: 'Pancakes', [ids.at!]: '@diner' } },
      { op: 'add_record', table: ids.orders, values: { [ids.what!]: 'Eggs', [ids.at!]: '@diner', '@done': true } },
      { op: 'add_record', table: ids.orders, values: { [ids.what!]: 'Coffee', [ids.at!]: '@cafe' } },
      { op: 'add_block', id: 'place', block: { kind: 'record', of: ids.places } },
      { op: 'add_block', id: 'open', in: 'place', block: { kind: 'stack', filters: [{ field: '@done', test: 'empty' }] } },
      { op: 'add_block', id: 'orders', in: 'open', block: { kind: 'list', of: ids.orders, through: ids.at, fields: [ids.what], sort: [{ field: ids.what, descending: true }] } },
      { op: 'add_block', id: 'all', block: { kind: 'table', of: ids.orders, fields: 'all', sort: [{ field: ids.what, descending: false }] } },
    ])
    const id = (as: string) => made.find((each) => each.as === as)!.id
    const shown = readPaged(doc, { block: 'orders', record: id('diner') }) as ReadList<ReadRecord>
    expect(shown.records.map((record) => record.values)).toEqual([{ [ids.what!]: 'Pancakes' }])
    const every = readPaged(doc, { block: 'all', limit: 2 }) as ReadList<ReadRecord>
    expect(every.total).toBe(3)
    expect(every.records.map((record) => record.values[ids.what!])).toEqual(['Coffee', 'Eggs'])
    expect(() => readPaged(doc, { block: 'orders' })).toThrow('give that record as "record"')
    expect(() => readPaged(doc, { block: 'place' })).toThrow('lists no records')
    expect(() => readPaged(doc, { block: 'all', table: ids.orders })).toThrow('"block" on its own')
  })

  it('reads and writes the words of a text block as Markdown', () => {
    const doc = new Y.Doc()
    applyChanges(doc, [
      { op: 'add_block', id: 'text', block: { kind: 'text', editable: true } },
      { op: 'write_text', block: 'text', markdown: '# Plan\n\nBuy milk.' },
    ])
    expect(readPaged(doc, { block: 'text' })).toEqual({ text: '# Plan\n\nBuy milk.' })
    applyChanges(doc, [{ op: 'edit_text', block: 'text', find: 'milk', replace: 'oat milk' }])
    expect(readPaged(doc, { block: 'text' })).toEqual({ text: '# Plan\n\nBuy oat milk.' })
    expect(() => applyChanges(doc, [{ op: 'write_text', block: 'nowhere', markdown: 'x' }])).toThrow('no block nowhere')
  })
})

const copy = (doc: Y.Doc) => {
  const made = new Y.Doc()
  Y.applyUpdate(made, Y.encodeStateAsUpdate(doc))
  return made
}

/** Why a list of changes was refused, as the agent is told it and as a person is. */
const refusal = (run: () => unknown): { message: string; reason: string } => {
  try {
    run()
  } catch (error) {
    if (error instanceof OperationError) return { message: error.message, reason: error.reason }
    throw error
  }
  throw new Error('not refused')
}

describe('applying a template through a change', () => {
  it.each(TEMPLATES)('gives a document what applying $label straight to it gives', (template) => {
    const direct = new Y.Doc()
    applyTemplate(direct, template)
    const changed = new Y.Doc()
    expect(applyChanges(changed, [{ op: 'apply_template', template: template.key }])).toEqual([])
    expect(readTemplateStructure(changed)).toEqual(readTemplateStructure(direct))
  })

  it('refuses a key that names no template', () => {
    const doc = new Y.Doc()
    expect(refusal(() => applyChanges(doc, [{ op: 'apply_template', template: 'nope' }]))).toEqual({ message: 'change 0 (apply_template): no template "nope"', reason: 'no template "nope"' })
    expect(readTemplateStructure(doc)).toEqual(readTemplateStructure(new Y.Doc()))
  })

  it('refuses a document that already has a structure, changing nothing', () => {
    for (const structured of [tasks(), (() => {
      const doc = new Y.Doc()
      applyChanges(doc, [{ op: 'add_block', block: { kind: 'text' } }])
      return doc
    })()]) {
      const before = Y.encodeStateAsUpdate(structured)
      expect(refusal(() => applyChanges(structured, [{ op: 'apply_template', template: 'tasks' }])).reason).toBe('a template is applied only to a document that has no tables, fields or blocks yet')
      expect(Y.encodeStateAsUpdate(structured)).toEqual(before)
    }
  })

  it('combines into one structure when two copies of one document each take the same template', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    applyChanges(a, [{ op: 'apply_template', template: 'tasks' }])
    applyChanges(b, [{ op: 'apply_template', template: 'tasks' }])
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    const one = new Y.Doc()
    applyTemplate(one, TEMPLATES.find((each) => each.key === 'tasks')!)
    expect(readStructure(a)).toEqual(readStructure(one))
    expect(readStructure(b)).toEqual(readStructure(one))
  })
})

describe('restoring from history through changes', () => {

  /** A document, a version of it, and since then a value changed, a record deleted and a field removed. */
  const since = () => {
    const live = tasks()
    const [kept, gone] = applyChanges(live, [
      { op: 'add_record', table: T, values: { 't-title': 'one', 't-status': 't-status-1', 't-notes': 'as it was' } },
      { op: 'add_record', table: T, values: { 't-title': 'two' } },
    ])
    const then = copy(live)
    applyChanges(live, [
      { op: 'set_values', record: kept!.id, values: { 't-title': 'changed', 't-notes': 'rewritten' } },
      { op: 'delete_record', record: gone!.id },
      { op: 'delete_field', field: 't-status' },
    ], {}, { confirm: true })
    const past = (version: number): Past | undefined => (version === 7 ? { doc: then, at: 1700 } : undefined)
    return { live, then, kept: kept!.id, gone: gone!.id, past }
  }
  const held = (doc: Y.Doc) => ({ structure: readStructure(doc), records: readRecords(doc, { table: T }) })

  it('restores a whole version as restoring it straight does, leaving the mark of when that version was made', () => {
    const { live, then, past } = since()
    const direct = copy(live)
    restoreInto(direct, then, { id: 'direct', of: 1700 })
    applyChanges(live, [{ op: 'restore_version', version: 7 }], { past })
    expect(held(live)).toEqual(held(direct))
    expect(held(live)).toEqual(held(then))
    expect([...live.getMap(RESTORES).values()]).toEqual([{ of: 1700 }])
  })

  it('restores a record, a value and a removed field as restoring each straight does', () => {
    for (const [change, straight] of [
      [{ op: 'restore_record', record: 'gone' }, (doc: Y.Doc, then: Y.Doc, ids: Record<string, string>) => restoreRecord(doc, then, ids.gone!)],
      [{ op: 'restore_field', record: 'kept', field: 't-title' }, (doc: Y.Doc, then: Y.Doc, ids: Record<string, string>) => restoreField(doc, then, ids.kept!, 't-title')],
      [{ op: 'restore_field', record: 'kept', field: 't-notes' }, (doc: Y.Doc, then: Y.Doc, ids: Record<string, string>) => restoreField(doc, then, ids.kept!, 't-notes')],
      [{ op: 'restore_removed_field', field: 't-status' }, (doc: Y.Doc, then: Y.Doc) => restoreRemovedField(doc, then, 't-status')],
    ] as const) {
      const { live, then, kept, gone, past } = since()
      const ids: Record<string, string> = { kept, gone }
      const direct = copy(live)
      expect(straight(direct, then, ids), change.op).toBe(true)
      const named = Object.fromEntries(Object.entries(change).map(([key, value]) => [key, key === 'record' ? ids[value]! : value]))
      applyChanges(live, [{ ...named, version: 7 }], { past })
      expect(held(live), JSON.stringify(change)).toEqual(held(direct))
      expect(held(live), JSON.stringify(change)).not.toEqual(held(copy(since().live)))
    }
  })

  it('refuses a restore that cannot be made with the sentence a person is shown', () => {
    const { live, kept, gone, past } = since()
    expect(refusal(() => applyChanges(live, [{ op: 'restore_record', version: 7, record: kept }], { past }))).toEqual({
      message: 'change 0 (restore_record): This record is in the document already.',
      reason: 'This record is in the document already.',
    })
    expect(refusal(() => applyChanges(live, [{ op: 'restore_field', version: 7, record: gone, field: 't-title' }], { past })).reason).toBe('This record has since been deleted.')
    expect(refusal(() => applyChanges(live, [{ op: 'restore_field', version: 7, record: kept, field: 't-status' }], { past })).reason).toBe('This field has since been removed.')
    expect(refusal(() => applyChanges(live, [{ op: 'restore_removed_field', version: 7, field: 't-title' }], { past })).reason).toBe('This field is in the document already.')
  })

  it('refuses a restore where no version can be looked up, or not the one it names', () => {
    const { live, gone, past } = since()
    const before = held(live)
    for (const op of ['restore_version', 'restore_record', 'restore_field', 'restore_removed_field']) {
      const change = { op, version: 7, record: gone, field: 't-status' }
      expect(refusal(() => applyChanges(live, [change])).reason, op).toBe('no version of this document can be restored from here')
      expect(refusal(() => applyChanges(live, [{ ...change, version: 8 }], { past })).reason, op).toBe('there is no version 8 to restore from')
      expect(refusal(() => applyChanges(live, [{ ...change, version: '7' }], { past })).reason, op).toBe('"version" must be the number of a version in history')
    }
    expect(held(live)).toEqual(before)
  })

  it('restores no whole version from the oldest state history keeps, which no change made', () => {
    const { live, then } = since()
    expect(refusal(() => applyChanges(live, [{ op: 'restore_version', version: 0 }], { past: () => ({ doc: then, at: null }) })).reason).toMatch(/^version 0 is the oldest state history keeps/)
  })

  it('makes a restore with the rest of its list or not at all', () => {
    const { live, gone, past } = since()
    const before = Y.encodeStateAsUpdate(live)
    expect(() => applyChanges(live, [{ op: 'restore_record', version: 7, record: gone }, { op: 'set_values', record: 'nobody', values: { 't-title': 'x' } }], { past })).toThrow(OperationError)
    expect(Y.encodeStateAsUpdate(live)).toEqual(before)
  })

  it('changes nothing and leaves no mark where there is nothing to restore, counting only what the restore itself would change', () => {
    const live = tasks()
    const [one] = applyChanges(live, [{ op: 'add_record', table: T, values: { 't-title': 'one' } }])
    const then = copy(live)
    const past = () => ({ doc: then, at: 1700 })
    let updates = 0
    live.on('update', () => (updates += 1))
    applyChanges(live, [{ op: 'restore_version', version: 1 }], { past })
    applyChanges(live, [{ op: 'restore_field', version: 1, record: one!.id, field: 't-title' }], { past })
    expect(updates).toBe(0)
    applyChanges(live, [{ op: 'set_values', record: one!.id, values: { 't-title': 'changed' } }])
    // Set back by the change before it in the same list, so the restore finds nothing left to put back.
    applyChanges(live, [{ op: 'set_values', record: one!.id, values: { 't-title': 'one' } }, { op: 'restore_version', version: 1 }], { past })
    expect(live.getMap(RESTORES).size).toBe(0)
  })

  it('answers a what-if of a restore that cannot be made with the sentence a person is shown, looking up the version through the channel', () => {
    const { live, kept, gone, past } = since()
    const data = channelOf(live, () => ({ past }))
    const before = Y.encodeStateAsUpdate(live)
    for (const [change, reason] of [
      [{ op: 'restore_record', version: 7, record: kept }, 'This record is in the document already.'],
      [{ op: 'restore_field', version: 7, record: gone, field: 't-title' }, 'This record has since been deleted.'],
      [{ op: 'restore_field', version: 7, record: kept, field: 't-status' }, 'This field has since been removed.'],
      [{ op: 'restore_removed_field', version: 7, field: 't-title' }, 'This field is in the document already.'],
      [{ op: 'restore_version', version: 8 }, 'there is no version 8 to restore from'],
    ] as const) {
      expect(data.whatIf([change as Change]), change.op).toEqual({ would: 'refuse', message: refusal(() => data.change([change as Change])).message, reason })
    }
    expect(channelOf(live, () => ({ past: () => ({ doc: copy(live), at: null }) })).whatIf([{ op: 'restore_version', version: 0 }])).toMatchObject({ would: 'refuse', reason: expect.stringMatching(/^version 0 is the oldest state history keeps/) })
    expect(Y.encodeStateAsUpdate(live)).toEqual(before)
  })

  it('answers a what-if of each restore that can be made as going through, and of one that finds nothing to put back as changing nothing', () => {
    const { live, kept, gone, past } = since()
    const before = Y.encodeStateAsUpdate(live)
    for (const change of [
      { op: 'restore_version', version: 7 },
      { op: 'restore_record', version: 7, record: gone },
      { op: 'restore_field', version: 7, record: kept, field: 't-title' },
      { op: 'restore_removed_field', version: 7, field: 't-status' },
    ]) {
      expect(whatIf(live, [change], { past }), change.op).toEqual({ would: 'go_through', created: [] })
    }
    expect(Y.encodeStateAsUpdate(live)).toEqual(before)
    const same = tasks()
    const [one] = applyChanges(same, [{ op: 'add_record', table: T, values: { 't-title': 'one', 't-notes': 'as it was' } }])
    const then = () => ({ doc: copy(same), at: 1700 })
    for (const change of [
      { op: 'restore_version', version: 1 },
      { op: 'restore_field', version: 1, record: one!.id, field: 't-title' },
      { op: 'restore_field', version: 1, record: one!.id, field: 't-notes' },
    ]) {
      expect(whatIf(same, [change], { past: then }), JSON.stringify(change)).toEqual({ would: 'change_nothing' })
    }
  })

  it('makes every restore without asking, even over a document that has since gained and lost records, fields and blocks', () => {
    const made = () => {
      const live = tasks()
      const [kept, gone, shown] = applyChanges(live, [
        { op: 'add_record', table: T, values: { 't-title': 'one', 't-status': 't-status-1', 't-notes': 'as it was' } },
        { op: 'add_record', table: T, values: { 't-title': 'two' } },
        { op: 'add_block', block: { kind: 'table', of: T } },
      ])
      const then = copy(live)
      applyChanges(
        live,
        [
          { op: 'set_values', record: kept!.id, values: { 't-title': 'changed', 't-notes': 'rewritten' } },
          { op: 'delete_record', record: gone!.id },
          { op: 'delete_field', field: 't-status' },
          { op: 'delete_block', block: shown!.id },
          { op: 'add_table', name: 'Since', as: 'since' },
          { op: 'add_field', table: '@since', name: 'Added', kind: 'text', as: 'added' },
          { op: 'add_field', table: T, name: 'Also added', kind: 'number', as: 'also' },
          { op: 'add_record', table: '@since', values: { '@added': 'new' } },
          { op: 'add_record', table: T, values: { 't-title': 'three', '@also': 3 } },
          { op: 'add_block', block: { kind: 'list', of: '@since' } },
        ],
        {},
        { confirm: true },
      )
      const data = channelOf(live, () => ({ past: (version) => (version === 7 ? { doc: then, at: 1700 } : undefined) }))
      return { live, data, kept: kept!.id, gone: gone!.id }
    }
    for (const restore of [
      () => ({ op: 'restore_version', version: 7 }),
      ({ gone }) => ({ op: 'restore_record', version: 7, record: gone }),
      ({ kept }) => ({ op: 'restore_field', version: 7, record: kept, field: 't-title' }),
      ({ kept }) => ({ op: 'restore_field', version: 7, record: kept, field: 't-notes' }),
      () => ({ op: 'restore_removed_field', version: 7, field: 't-status' }),
    ] as ((ids: { kept: string; gone: string }) => Change)[]) {
      const { live, data, ...ids } = made()
      const change = restore(ids)
      expect(data.whatIf([change]), JSON.stringify(change)).toEqual({ would: 'go_through', created: [] })
      const before = Y.encodeStateAsUpdate(live)
      expect(data.change([change]), JSON.stringify(change)).toEqual([])
      expect(Y.encodeStateAsUpdate(live), JSON.stringify(change)).not.toEqual(before)
    }
  })

  it('names the versions a list restores from, for whoever holds the history to find first', () => {
    expect(versionsNamed([{ op: 'restore_record', version: 4, record: 'r' }, { op: 'restore_version', version: 4 }, { op: 'restore_field', version: 2 }, { op: 'set_values', version: 9 }, { op: 'restore_removed_field', version: 'x' }])).toEqual([4, 2])
    expect(versionsNamed('none')).toEqual([])
  })
})

describe('what an agent reads of a value in conflict', () => {
  const weekly = { start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } }
  const argued = () => {
    const doc = new Y.Doc()
    const made = applyChanges(doc, [
      { op: 'add_table', name: 'Restaurants', as: 'restaurants' },
      { op: 'add_field', name: 'Name', kind: 'text', table: '@restaurants', as: 'name' },
      { op: 'add_field', name: 'Orders', kind: 'calculated', table: '@restaurants', as: 'count' },
      { op: 'add_table', name: 'Orders', as: 'orders' },
      { op: 'add_field', name: 'What', kind: 'text', table: '@orders', as: 'what' },
      { op: 'add_field', name: 'Cost', kind: 'number', table: '@orders', as: 'cost' },
      { op: 'add_field', name: 'Again', kind: 'schedule', table: '@orders', as: 'again' },
      { op: 'add_field', name: 'Restaurant', kind: 'reference', table: '@orders', target: '@restaurants', listed: true, as: 'at' },
      { op: 'change_field', field: '@count', calc: { over: '@at' } },
      { op: 'add_record', table: '@restaurants', values: { '@name': 'Diner' }, as: 'diner' },
      { op: 'add_record', table: '@restaurants', values: { '@name': 'Cafe' }, as: 'cafe' },
      { op: 'add_record', table: '@orders', values: { '@what': 'Soup', '@cost': 4, '@at': '@diner', '@again': weekly }, as: 'soup' },
      { op: 'add_record', table: '@orders', values: { '@what': 'Tea', '@cost': 2, '@at': '@diner', '@again': weekly }, as: 'tea' },
      { op: 'add_record', table: '@orders', values: { '@what': 'Pie', '@cost': 9, '@at': '@cafe' }, as: 'pie' },
      { op: 'add_block', id: 'place', block: { kind: 'record', of: '@restaurants' } },
      { op: 'add_block', id: 'cheap', in: 'place', block: { kind: 'list', of: '@orders', through: '@at', fields: ['@what'], filters: [{ field: '@cost', test: 'below', value: 5 }] } },
      { op: 'add_block', id: 'sorted', block: { kind: 'table', of: '@orders', fields: ['@what'], sort: [{ field: '@cost', descending: false }] } },
      { op: 'add_block', id: 'coming', block: { kind: 'upcoming', of: '@orders', field: '@again' } },
    ])
    return { doc, ids: Object.fromEntries(made.map((each) => [each.as!, each.id])) as Record<string, string> }
  }

  it('reads a block as the records it placed, and apart those it could not, each still with its conflicts', () => {
    const { doc, ids } = argued()
    // Whether the soup is cheap is unsettled; the tea is cheap whichever cost stands, and sorts apart all the same.
    addConflict(doc, ids.soup!, ids.cost!, [{ value: 7, by: 'Ana' }])
    addConflict(doc, ids.tea!, ids.cost!, [{ value: 1, by: 'Ben' }])
    const cheap = readPaged(doc, { block: 'cheap', record: ids.diner! }) as ReadList<ReadRecord>
    expect(cheap.records.map((record) => record.id)).toEqual([ids.tea])
    expect(cheap.unplaced).toEqual([{ id: ids.soup, conflicts: { [ids.cost!]: [{ value: 7, by: 'Ana' }, { value: 4, by: 'unknown' }] }, values: { [ids.what!]: 'Soup' } }])
    expect(readRecords(doc, { block: 'cheap', record: ids.diner! }).map((record) => record.id)).toEqual([ids.tea])

    const order = readPaged(doc, { block: 'sorted' }) as ReadList<ReadRecord>
    expect(order.records.map((record) => record.id)).toEqual([ids.pie])
    expect(order.unplaced!.map((record) => record.id)).toEqual([ids.soup, ids.tea])
    expect(order.total).toBe(1)
  })

  it('reads a record the block is handed as unplaced where whether it points there is unsettled, and leaves it out where it cannot', () => {
    const { doc, ids } = argued()
    addConflict(doc, ids.pie!, ids.at!, [{ value: ids.diner!, by: 'Ana' }])
    expect(readBlock(doc, 'cheap', ids.diner!).unplaced.map((record) => record.id)).toEqual([])
    applyChanges(doc, [{ op: 'set_values', record: ids.pie, values: { [ids.cost!]: 3 } }])
    expect(readBlock(doc, 'cheap', ids.diner!)).toMatchObject({ records: [{ id: ids.soup }, { id: ids.tea }], unplaced: [{ id: ids.pie }] })
    expect(readBlock(doc, 'cheap', ids.cafe!)).toMatchObject({ records: [], unplaced: [{ id: ids.pie }] })
  })

  it('reads a record apart where the block gathers by a value of it that is unsettled, as the app draws it', () => {
    const { doc, ids } = argued()
    applyChanges(doc, [{ op: 'add_block', id: 'by-place', block: { kind: 'list', of: ids.orders!, fields: [ids.what!], groupBy: [ids.at!] } }])
    addConflict(doc, ids.pie!, ids.at!, [{ value: ids.diner!, by: 'Ana' }])
    expect(readBlock(doc, 'by-place')).toMatchObject({ records: [{ id: ids.soup }, { id: ids.tea }], unplaced: [{ id: ids.pie }] })
  })

  it('reads an upcoming block with a record whose schedule is unsettled apart, rather than leaving it out', () => {
    const { doc, ids } = argued()
    addConflict(doc, ids.soup!, ids.again!, [{ value: null, by: 'Ana' }])
    const coming = readPaged(doc, { block: 'coming' }) as ReadList<ReadRecord>
    expect(coming.records.map((record) => record.id)).toEqual([ids.tea])
    expect(coming.unplaced).toEqual([{ id: ids.soup, conflicts: { [ids.again!]: [{ value: null, by: 'Ana' }, { value: expect.any(String), by: 'unknown' }] }, unsettled: [ids.again], values: { [ids.what!]: 'Soup' } }])
  })

  it('lists every field whose value is unsettled, a calculation over a reference in conflict among them, with none of them in values', () => {
    const { doc, ids } = argued()
    addConflict(doc, ids.pie!, ids.at!, [{ value: ids.diner!, by: 'Ana' }])
    expect(readRecords(doc, { record: ids.pie! })[0]).toMatchObject({ unsettled: [ids.at], values: { [ids.what!]: 'Pie', [ids.cost!]: 9 } })
    expect(readRecords(doc, { record: ids.pie! })[0]!.values).not.toHaveProperty(ids.at!)
    for (const place of [ids.diner!, ids.cafe!]) {
      const [read] = readRecords(doc, { record: place })
      expect(read!.unsettled).toEqual([ids.count])
      expect(read!.values).not.toHaveProperty(ids.count!)
    }
  })

  it('names a record whose name is unsettled with a marker and says so, on its page and where it is listed', () => {
    const { doc, ids } = argued()
    addConflict(doc, ids.diner!, ids.name!, [{ value: 'Dinah', by: 'Ana' }])
    addConflict(doc, ids.pie!, ids.at!, [{ value: ids.diner!, by: 'Ana' }])
    const page = readPaged(doc, { record: ids.diner! }) as ReadPage
    expect(page).toMatchObject({ name: UNSETTLED_WORDS, nameUnsettled: true, unsettled: [ids.name, ids.count] })
    expect(page.referring![ids.at!]).toEqual({ records: [{ id: ids.soup, name: 'Soup' }, { id: ids.tea, name: 'Tea' }], total: 2, unplaced: [{ id: ids.pie, name: 'Pie' }] })
    expect(readPaged(doc, { record: ids.cafe! })).toMatchObject({ name: 'Cafe' })
    expect(readPaged(doc, { record: ids.cafe! })).not.toHaveProperty('nameUnsettled')
  })

  it('does not count a value in conflict as newly needing one when the field is made required', () => {
    const { doc, ids } = argued()
    addConflict(doc, ids.soup!, ids.what!, [{ value: 'Broth', by: 'Ana' }])
    applyChanges(doc, [{ op: 'add_record', table: ids.orders }])
    const would = whatIf(doc, [{ op: 'change_field', field: ids.what, required: true }])
    expect(would).toMatchObject({ would: 'need_accepting', consequences: [{ flagged: { required: 1 } }] })
  })
})


describe('looking for records by what they hold', () => {
  const places = () => {
    const doc = new Y.Doc()
    const made = applyChanges(
      doc,
      [
        { op: 'add_table', name: 'Places', as: 'places' },
        { op: 'add_field', table: '@places', name: 'Name', kind: 'text', as: 'name' },
        { op: 'add_field', table: '@places', name: 'Kind', kind: 'choice', choices: ['Bakery', 'Diner'], as: 'kind' },
        { op: 'add_field', table: '@places', name: 'Seats', kind: 'number', as: 'seats' },
        { op: 'add_field', table: '@places', name: 'Opened', kind: 'date', as: 'opened' },
        { op: 'add_field', table: '@places', name: 'Site', kind: 'link', as: 'site' },
        { op: 'add_field', table: '@places', name: 'Owner', kind: 'person', as: 'owner' },
        { op: 'add_field', table: '@places', name: 'Notes', kind: 'richtext', as: 'notes' },
        { op: 'add_field', table: '@places', name: 'Code', kind: 'text', hidden: true, as: 'code' },
        { op: 'add_field', table: '@places', name: 'Closed', kind: 'checkbox', as: 'closed' },
        { op: 'add_table', name: 'Orders', as: 'orders' },
        { op: 'add_field', table: '@orders', name: 'What', kind: 'text', as: 'what' },
        { op: 'add_field', table: '@orders', name: 'At', kind: 'reference', target: '@places', as: 'at' },
        { op: 'add_field', table: '@orders', name: 'Also', kind: 'reference', target: '@places', several: true, as: 'also' },
        { op: 'add_record', table: '@places', values: { '@name': 'Rise Bakery', '@seats': 42, '@opened': '2021-03-04', '@site': 'https://rise.example.com', '@owner': 'u1', '@code': 'XQ-7', '@closed': true }, as: 'rise' },
        { op: 'add_record', table: '@places', values: { '@name': 'Moonlight Diner' }, as: 'moon' },
        { op: 'write_text', record: '@rise', field: '@notes', markdown: '**Sourdough** on _Fridays_' },
        { op: 'add_record', table: '@orders', values: { '@what': 'Croissants', '@at': '@rise', '@also': ['@moon'] }, as: 'croissants' },
        { op: 'add_record', table: '@orders', values: { '@what': 'Pie' }, as: 'pie' },
      ],
      { people: { u1: 'Ana Lima' } },
    )
    const ids = Object.fromEntries(made.flatMap((each) => (each.as ? [[each.as, each.id]] : [])))
    const kind = readStructure(doc).tables[0]!.fields.find((field) => field.id === ids.kind)!.choices!
    applyChanges(doc, [{ op: 'set_values', record: ids.moon, values: { [ids.kind!]: kind[1]!.id } }])
    return { doc, ids }
  }
  const people = { u1: 'Ana Lima' }
  const ids = (found: { records: { id: string }[] }) => found.records.map((record) => record.id)

  it('looks through every value as the app shows it: text, numbers, dates, links, choices, people, records referred to and formatted text', () => {
    const { doc, ids: at } = places()
    const look = (words: string) => searchRecords(doc, { words }, { people })
    expect(look('rise')).toEqual({ records: [{ id: at.rise, table: at.places, name: 'Rise Bakery', matched: [at.name, at.site] }, { id: at.croissants, table: at.orders, name: 'Croissants', matched: [at.at] }], total: 2 })
    expect(ids(look('42'))).toEqual([at.rise])
    expect(ids(look('2021-03'))).toEqual([at.rise])
    expect(look('Ana').records).toEqual([{ id: at.rise, table: at.places, name: 'Rise Bakery', matched: [at.owner] }])
    expect(look('diner').records.map((record) => [record.id, record.matched])).toEqual([
      [at.moon, [at.name, at.kind]],
      [at.croissants, [at.also]],
    ])
    expect(look('sourdough fridays').records).toEqual([{ id: at.rise, table: at.places, name: 'Rise Bakery', matched: [at.notes] }])
    // The words of formatted text, not how it is written.
    expect(ids(look('**'))).toEqual([])
  })

  it('needs every word somewhere in one record, in any order and any case, and says each field any of them was found in', () => {
    const { doc, ids: at } = places()
    expect(searchRecords(doc, { words: '  BAKERY   croissants ' }, { people }).records).toEqual([{ id: at.croissants, table: at.orders, name: 'Croissants', matched: [at.what, at.at] }])
    expect(ids(searchRecords(doc, { words: 'bakery diner' }, { people }))).toEqual([at.croissants])
    expect(searchRecords(doc, { words: 'nowhere' })).toEqual({ records: [], total: 0 })
  })

  it('looks through a hidden field, and finds no words in a box', () => {
    const { doc, ids: at } = places()
    expect(searchRecords(doc, { words: 'xq-7' }).records).toEqual([{ id: at.rise, table: at.places, name: 'Rise Bakery', matched: [at.code] }])
    expect(ids(searchRecords(doc, { words: 'closed' }))).toEqual([])
  })

  it('names a person nobody gave a name for as the document remembers them', () => {
    const { doc, ids: at } = places()
    expect(ids(searchRecords(doc, { words: 'Ana Lima' }))).toEqual([at.rise])
  })

  it('refuses to look for nothing, saying why', () => {
    const { doc } = places()
    for (const words of ['', '   ', undefined]) expect(() => searchRecords(doc, { words } as never)).toThrow(new OperationError('give "words": what to look for'))
  })

  it('finds a value in conflict by none of its candidates, and calls a record named by one Unsettled', () => {
    const { doc, ids: at } = places()
    addConflict(doc, at.pie!, at.what!, [{ value: 'Apple pie', by: 'Ana' }, { value: 'Cherry pie', by: 'Ben' }])
    expect(ids(searchRecords(doc, { words: 'apple' }))).toEqual([])
    expect(ids(searchRecords(doc, { words: 'cherry' }))).toEqual([])
    applyChanges(doc, [{ op: 'set_values', record: at.pie, values: { [at.at!]: at.moon } }])
    expect(searchRecords(doc, { words: 'moonlight' }).records.find((record) => record.id === at.pie)).toEqual({ id: at.pie, table: at.orders, name: UNSETTLED_WORDS, matched: [at.at] })
  })

  it('answers a page at a time, in the tables’ order and each table’s order of records', () => {
    const doc = new Y.Doc()
    const [table, field] = applyChanges(doc, [
      { op: 'add_table', name: 'Notes', as: 't' },
      { op: 'add_field', table: '@t', name: 'Says', kind: 'text' },
    ])
    const made = applyChanges(doc, Array.from({ length: 5 }, (_, at) => ({ op: 'add_record', table: table!.id, values: { [field!.id]: `note ${at}` } })))
    applyChanges(doc, [{ op: 'move_record', record: made[4]!.id, index: 0 }])
    const first = searchRecords(doc, { words: 'note', limit: 2 })
    expect(first).toMatchObject({ total: 5, next: '2' })
    expect(ids(first)).toEqual([made[4]!.id, made[0]!.id])
    const last = searchRecords(doc, { words: 'note', limit: 2, cursor: '4' })
    expect(ids(last)).toEqual([made[3]!.id])
    expect(last).not.toHaveProperty('next')
    expect(() => searchRecords(doc, { words: 'note', limit: 0 })).toThrow(OperationError)
  })

  it('reads whatever document it is given, a past version as well as the document now', () => {
    const { doc, ids: at } = places()
    const then = new Y.Doc()
    Y.applyUpdate(then, Y.encodeStateAsUpdate(doc))
    applyChanges(doc, [{ op: 'set_values', record: at.moon, values: { [at.name!]: 'Sunrise Grill' } }])
    expect(ids(searchRecords(then, { words: 'moonlight' }))).toEqual([at.moon, at.croissants])
    expect(ids(searchRecords(doc, { words: 'moonlight' }))).toEqual([])
  })
})

describe('the blocks a summary outlines', () => {
  it('lists each block by id, kind, name and where it sits, from the top down, and nothing else of it, and none where there are none', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'restaurants')!)
    const summary = readDocumentSummary(doc)
    const full = readStructure(doc).blocks
    expect(summary.blocks!).toEqual(full.map((block) => ({ id: block.id, kind: block.kind, ...(block.name ? { name: block.name } : {}), in: block.in })))
    expect(summary.blocks!.length).toBeGreaterThan(2)
    expect(summary.blocks!.some((block) => block.in !== null)).toBe(true)
    for (const block of summary.blocks!) expect(Object.keys(block).every((key) => ['id', 'kind', 'name', 'in'].includes(key))).toBe(true)
    expect(readDocumentSummary(new Y.Doc())).not.toHaveProperty('blocks')
  })
})
