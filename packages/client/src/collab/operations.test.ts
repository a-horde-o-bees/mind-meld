import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyChanges, OperationError, readOutline, readPaged, readRecords, readSchema, type ReadList, type ReadPage, type ReadRecord } from './operations'
import { flagCollision } from './collisions'
import { LOOSE_TASKS } from './loose-shape'
import { addField } from './records'
import { putScreens } from './screens'
import { applyTemplate } from './templates'

const tasks = () => {
  const doc = new Y.Doc()
  applyTemplate(doc, LOOSE_TASKS)
  return doc
}

describe("a field's rules through changes", () => {
  it('are set by change_field, read back in the schema, and break nothing they flag', () => {
    const doc = tasks()
    applyChanges(doc, [{ op: 'change_field', field: 't-title', required: true, description: 'What to do', default: 'New task', limits: { maxLength: 5 } }])
    expect(readSchema(doc).fields[0]).toMatchObject({ required: true, description: 'What to do', default: 'New task', limits: { maxLength: 5 } })
    applyChanges(doc, [{ op: 'add_record', as: 'made' }])
    expect(readRecords(doc)[0]!.values['t-title']).toBe('New task')
    applyChanges(doc, [{ op: 'change_field', field: 't-title', default: null, limits: null }])
    expect(readSchema(doc).fields[0]).not.toHaveProperty('default')
    expect(readSchema(doc).fields[0]).not.toHaveProperty('limits')
  })

  it('lists what a change of kind could not convert under unfit until the field is written', () => {
    const doc = tasks()
    const [made] = applyChanges(doc, [{ op: 'add_record', values: { 't-title': 'soon' } }])
    applyChanges(doc, [{ op: 'change_field', field: 't-title', kind: 'number' }])
    expect(readRecords(doc)[0]).toMatchObject({ unfit: { 't-title': 'soon' } })
    applyChanges(doc, [{ op: 'set_values', record: made!.id, values: { 't-title': 3 } }])
    expect(readRecords(doc)[0]).not.toHaveProperty('unfit')
  })
})

describe('conflicts over names, settings and places', () => {
  it('lists them with the shape and settles one by keeping a candidate', () => {
    const doc = tasks()
    flagCollision(doc, { map: 'fields', id: 't-title', key: 'name' }, [{ value: 'Chore', by: 'Ana' }, { value: 'Job', by: 'Ben' }])
    expect(readOutline(doc).conflicts).toMatchObject([{ map: 'fields', id: 't-title', key: 'name', candidates: [{ value: 'Chore' }, { value: 'Job' }, { by: null }] }])
    expect(() => applyChanges(doc, [{ op: 'settle_conflict', map: 'fields', id: 't-title', key: 'name', value: 'Other' }])).toThrow(OperationError)
    applyChanges(doc, [{ op: 'settle_conflict', map: 'fields', id: 't-title', key: 'name', value: 'Job' }])
    expect(readSchema(doc).fields.find((field) => field.id === 't-title')!.name).toBe('Job')
    expect(readSchema(doc)).not.toHaveProperty('conflicts')
  })
})

/** A document that keeps restaurants as its own records, with a list of them that opens each as a page. */
function places() {
  const doc = new Y.Doc()
  addField(doc, { id: 'r-name', name: 'Restaurant', kind: 'text' })
  addField(doc, { id: 'r-contact', name: 'Phone or rewards number', kind: 'text' })
  addField(doc, { id: 'r-notes', name: 'Notes', kind: 'text' })
  putScreens(doc, 'v-own', {
    'v-own': { kind: 'list', name: 'Records', of: null, row: [{ field: 'r-name' }], open: 'v-own-record' },
    'v-own-record': { kind: 'record', name: 'One of Records', of: null, show: [{ field: 'r-name' }, { field: 'r-contact' }, { field: 'r-notes' }] },
  })
  return doc
}

describe('reading a document as data', () => {
  it('describes the fields, their choices and the views', () => {
    const doc = tasks()
    applyChanges(doc, [
      { op: 'add_view', name: 'Open', settings: { filters: [{ field: 't-status', test: 'isNot', value: 't-status-3' }] } },
    ])
    const schema = readSchema(doc)
    expect(schema.fields.map((field) => field.name)).toEqual(['Task', 'Status', 'Assigned to', 'When', 'Notes'])
    expect(schema.fields[1]!.choices!.map((choice) => choice.name)).toEqual(['To do', 'Doing', 'Blocked', 'Done'])
    expect(schema.views).toMatchObject([{ name: 'Open', settings: { filters: [{ field: 't-status', test: 'isNot', value: 't-status-3' }] } }])
  })

  it('reads text as Markdown, a reference that holds several as the ids it points at, and schedules with what is due', () => {
    const doc = tasks()
    const [, first, second] = applyChanges(doc, [
      { op: 'add_field', name: 'Blocks', kind: 'reference', target: null, several: true, as: 'blocks' },
      { op: 'add_record', as: 'a', values: { 't-title': 'Water plants', 't-notes': 'Use the **small** can.', 't-when': { start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } } } },
      { op: 'add_record', as: 'b', values: { 't-title': 'Buy a can' } },
      { op: 'add_link', field: '@blocks', from: '@b', to: '@a' },
      { op: 'set_outcome', record: '@a', field: 't-when', scheduled: '2026-01-05', state: 'done', on: '2026-01-05' },
    ])
    const blocks = readSchema(doc).fields.find((field) => field.name === 'Blocks')!.id
    const read = readRecords(doc)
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

  it('applies a saved view: its filters, its sorts and the fields it hides', () => {
    const doc = tasks()
    const created = applyChanges(doc, [
      { op: 'add_record', values: { 't-title': 'b', 't-status': 't-status-0' } },
      { op: 'add_record', values: { 't-title': 'done', 't-status': 't-status-3' } },
      { op: 'add_record', values: { 't-title': 'a', 't-status': 't-status-0' } },
      { op: 'add_view', name: 'Open', settings: { filters: [{ field: 't-status', test: 'is', value: 't-status-0' }], sorts: [{ field: 't-title', descending: false }], hide: ['t-status'] } },
    ])
    expect(readRecords(doc, { view: created[3]!.id }).map((record) => record.values)).toEqual([{ 't-title': 'a' }, { 't-title': 'b' }])
  })

  it('reads one record on its own', () => {
    const doc = tasks()
    const [, pack] = applyChanges(doc, [
      { op: 'add_record', values: { 't-title': 'Move house' } },
      { op: 'add_record', values: { 't-title': 'Pack' } },
    ])
    expect(readRecords(doc, { record: pack!.id })).toEqual([{ id: pack!.id, values: { 't-title': 'Pack' } }])
    expect(() => readRecords(doc, { record: 'nope' })).toThrow(OperationError)
  })

  it('knows no list field: none can be added, and a record is added to a table or to the document itself', () => {
    const doc = tasks()
    expect(() => applyChanges(doc, [{ op: 'add_field', name: 'Steps', kind: 'list' }])).toThrow(OperationError)
    expect(() => applyChanges(doc, [{ op: 'add_field', name: 'Step', kind: 'text', table: 't-title' }])).toThrow(OperationError)
  })
})

describe('changing a document through named operations', () => {
  it('makes every change in a list or none of them', () => {
    const doc = tasks()
    const before = Y.encodeStateAsUpdate(doc)
    expect(() =>
      applyChanges(doc, [
        { op: 'add_record', values: { 't-title': 'Kept?' } },
        { op: 'add_field', name: 'Cost', kind: 'money' },
      ]),
    ).toThrow('change 1 (add_field): unknown field kind money')
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
    expect(readRecords(doc)).toEqual([])
  })

  it('refuses a value its field cannot hold, as the app does', () => {
    const doc = tasks()
    expect(() => applyChanges(doc, [{ op: 'add_record', values: { 't-status': 'Done' } }])).toThrow(OperationError)
    expect(() => applyChanges(doc, [{ op: 'add_record', values: { 't-when': { start: 'tomorrow' } } }])).toThrow('takes a schedule')
    expect(() => applyChanges(doc, [{ op: 'add_record', values: { nope: 1 } }])).toThrow('no field nope')
  })

  it('names a person only from the people it is told may be named', () => {
    const doc = tasks()
    const people = { u1: 'Ana' }
    const [record] = applyChanges(doc, [{ op: 'add_record', values: { 't-assignee': 'u1' } }], { people })
    expect(readRecords(doc)[0]!.values['t-assignee']).toBe('u1')
    expect(() => applyChanges(doc, [{ op: 'set_values', record: record!.id, values: { 't-assignee': 'u2' } }], { people })).toThrow('member of this collection')
  })

  it('reaches other clients as an ordinary update that merges with theirs', () => {
    const server = tasks()
    const device = new Y.Doc()
    Y.applyUpdate(device, Y.encodeStateAsUpdate(server))
    const [record] = applyChanges(server, [{ op: 'add_record', values: { 't-title': 'Draft', 't-notes': 'One.\n\nTwo.' } }])
    Y.applyUpdate(device, Y.encodeStateAsUpdate(server, Y.encodeStateVector(device)))

    // Offline, the device adds a record of its own while the agent edits the text.
    applyChanges(device, [{ op: 'add_record', values: { 't-title': 'From the device' } }])
    applyChanges(server, [{ op: 'edit_text', record: record!.id, field: 't-notes', find: 'Two.', replace: 'Two, and three.' }])
    Y.applyUpdate(server, Y.encodeStateAsUpdate(device, Y.encodeStateVector(server)))

    const read = readRecords(server)
    expect(read.map((each) => each.values['t-title']).sort()).toEqual(['Draft', 'From the device'])
    expect(read.find((each) => each.id === record!.id)!.values['t-notes']).toBe('One.\n\nTwo, and three.')
  })

  it('edits text only where the words to find match exactly once', () => {
    const doc = tasks()
    const [record] = applyChanges(doc, [{ op: 'add_record', values: { 't-notes': 'la la' } }])
    const edit = (find: string) => applyChanges(doc, [{ op: 'edit_text', record: record!.id, field: 't-notes', find, replace: 'x' }])
    expect(() => edit('la')).toThrow('matches 2')
    expect(() => edit('zz')).toThrow('matches 0')
  })

  it('reshapes fields, nests records by a reference to their own table and removes them', () => {
    const doc = tasks()
    const [a, b] = applyChanges(doc, [
      { op: 'add_record', values: { 't-title': 'A' } },
      { op: 'add_record', values: { 't-title': 'B' } },
    ])
    const [part] = applyChanges(doc, [
      { op: 'add_field', name: 'Part of', kind: 'reference', target: null, owned: true },
      { op: 'change_field', field: 't-title', name: 'Title', index: 1 },
      { op: 'change_field', field: 't-notes', hidden: true },
      { op: 'add_choice', field: 't-status', name: 'Waiting' },
    ])
    applyChanges(doc, [
      { op: 'set_values', record: b!.id, values: { [part!.id]: a!.id } },
      { op: 'move_record', record: b!.id, index: 0 },
    ])
    const schema = readSchema(doc)
    expect(schema.fields.slice(0, 2).map((field) => field.name)).toEqual(['Status', 'Title'])
    expect(schema.fields.find((field) => field.id === 't-notes')!.hidden).toBe(true)
    expect(schema.fields[0]!.choices!.at(-1)!.name).toBe('Waiting')
    // What a record sits under is a value like any other, and its place is among all the records of its table.
    expect(readRecords(doc)[0]).toMatchObject({ id: b!.id, values: { [part!.id]: a!.id } })
    expect(readRecords(doc)[0]).not.toHaveProperty('under')
    expect(() => applyChanges(doc, [{ op: 'move_record', record: a!.id, under: b!.id }])).toThrow('"index" must be a position counted from 0')

    // The record under it was filled in, and so was the field: neither goes until the change says it knows.
    expect(() => applyChanges(doc, [{ op: 'delete_record', record: a!.id }])).toThrow('it would lose what people filled in (1 filled-in record deleted); repeat it with "confirm": true to go ahead')
    expect(() => applyChanges(doc, [{ op: 'delete_field', field: 't-title' }])).toThrow('2 values emptied in records that stay')
    expect(readRecords(doc)).toHaveLength(2)
    applyChanges(doc, [{ op: 'delete_record', record: a!.id, confirm: true }, { op: 'delete_field', field: 't-when' }])
    expect(readRecords(doc)).toEqual([])
    expect(readSchema(doc).fields.some((field) => field.id === 't-when')).toBe(false)
  })

  it('keeps text that merely looks like a name given earlier', () => {
    const doc = tasks()
    const [part] = applyChanges(doc, [
      { op: 'add_field', as: 'part', name: 'Part of', kind: 'reference', target: null },
      { op: 'add_record', as: 'home', values: { 't-title': 'First' } },
      { op: 'add_record', values: { 't-title': '@work', 't-notes': '@home', '@part': '@home' } },
    ])
    const [first, second] = readRecords(doc)
    expect(second).toMatchObject({ values: { 't-title': '@work', 't-notes': '@home', [part!.id]: first!.id } })
  })

  it('picks a choice made earlier in the same list by the name it was given', () => {
    const doc = tasks()
    const [choice] = applyChanges(doc, [
      { op: 'add_choice', field: 't-status', name: 'Waiting', as: 'waiting' },
      { op: 'add_record', values: { 't-status': '@waiting' } },
    ])
    expect(readRecords(doc)[0]!.values['t-status']).toBe(choice!.id)
  })

  it('says which text field records are named by, on a table and the document itself', () => {
    const doc = places()
    expect(readSchema(doc).nameBy).toBe('r-name')
    applyChanges(doc, [{ op: 'name_records_by', field: 'r-contact' }])
    expect(readSchema(doc).nameBy).toBe('r-contact')
    expect(readOutline(doc).nameBy).toBe('r-contact')
    expect(() => applyChanges(doc, [{ op: 'name_records_by', of: 'r-notes', field: 'r-name' }])).toThrow(OperationError)

    const [table, , second] = applyChanges(doc, [
      { op: 'add_table', name: 'People', as: 'people' },
      { op: 'add_field', name: 'Nickname', kind: 'text', table: '@people' },
      { op: 'add_field', name: 'Full name', kind: 'text', table: '@people', as: 'full' },
      { op: 'name_records_by', of: '@people', field: '@full' },
    ])
    expect(readSchema(doc).tables.find((each) => each.id === table!.id)!.nameBy).toBe(second!.id)
  })

})

describe('reading a document the way a person moves through it', () => {
  const restaurants = () => {
    const doc = places()
    const created = applyChanges(doc, [
      { op: 'add_record', values: { 'r-name': 'Athens Pizza', 'r-contact': '555-0100' } },
      { op: 'add_record', values: { 'r-name': 'Biscuitville' } },
      { op: 'add_record', values: { 'r-name': 'Cava' } },
    ])
    return { doc, athens: created[0]!.id }
  }

  it('outlines the levels with their fields, leaving the detail to the full schema', () => {
    const { doc } = restaurants()
    const outline = readOutline(doc)
    expect(outline).toMatchObject({ nameBy: 'r-name', views: [] })
    expect(outline.fields).toEqual([
      { id: 'r-name', name: 'Restaurant', kind: 'text' },
      { id: 'r-contact', name: 'Phone or rewards number', kind: 'text' },
      { id: 'r-notes', name: 'Notes', kind: 'text' },
    ])
    expect(JSON.stringify(outline).length).toBeLessThan(JSON.stringify(readSchema(doc)).length)
  })

  it('counts a choice field\'s choices in the outline without listing them', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, LOOSE_TASKS)
    expect(readOutline(doc).fields.find((field) => field.id === 't-status')).toEqual({ id: 't-status', name: 'Status', kind: 'choice', choices: 4 })
  })

  it('reads a level as its records in full, never a part of one', () => {
    const { doc, athens } = restaurants()
    expect(readPaged(doc)).toEqual({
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
    const first = readPaged(doc, { limit: 2 }) as ReadList<ReadRecord>
    expect(first.records.map((row) => row.values['r-name'])).toEqual(['Athens Pizza', 'Biscuitville'])
    expect(first.next).toBe('2')
    const second = readPaged(doc, { limit: 2, cursor: first.next }) as ReadList<ReadRecord>
    expect(second.records.map((row) => row.values['r-name'])).toEqual(['Cava'])
    expect(second.next).toBeUndefined()
  })

  it('refuses a limit or cursor it cannot use', () => {
    const { doc } = restaurants()
    expect(() => readPaged(doc, { limit: 0 })).toThrow(OperationError)
    expect(() => readPaged(doc, { limit: 201 })).toThrow(OperationError)
    expect(() => readPaged(doc, { cursor: 'x' })).toThrow(OperationError)
  })

  it('reads through a page of a view: the records that pass its filters, in its order, with only the fields it shows', () => {
    const { doc } = restaurants()
    applyChanges(doc, [
      {
        op: 'set_screen',
        id: 'with-phone',
        screen: { kind: 'table', name: 'With a phone', of: null, columns: ['r-name'], filters: [{ field: 'r-contact', test: 'filled' }] },
      },
      { op: 'set_screen', id: 'backwards', screen: { kind: 'list', name: 'Z to A', of: null, row: [{ field: 'r-name' }], sort: [{ field: 'r-name', descending: true }] } },
    ])
    expect(readPaged(doc, { page: 'with-phone' })).toEqual({ total: 1, records: [{ id: expect.any(String), values: { 'r-name': 'Athens Pizza' } }] })
    expect((readPaged(doc, { page: 'backwards' }) as ReadList<ReadRecord>).records.map((record) => record.values['r-name'])).toEqual(['Cava', 'Biscuitville', 'Athens Pizza'])
    expect(() => readPaged(doc, { page: 'nowhere' })).toThrow(OperationError)
    expect(() => readPaged(doc, { page: 'v-own-record' })).toThrow('lists no records')
    expect(() => readPaged(doc, { page: 'backwards', view: 'x' })).toThrow('on its own')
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
    expect(readRecords(doc)).toEqual([])
  })

  it('outlines each table with its fields and where its references point', () => {
    const { doc, ids } = orders()
    const outline = readOutline(doc)
    expect(outline.tables!.map((table) => [table.name, table.fields.map((field) => field.name)])).toEqual([
      ['Restaurants', ['Name']],
      ['Orders', ['What', 'Restaurant']],
    ])
    expect(outline.tables![1]!.fields[1]).toMatchObject({ kind: 'reference', target: ids.restaurants })
    expect(readSchema(doc).tables[1]!.fields[1]).toMatchObject({ kind: 'reference', target: ids.restaurants })
    expect(readOutline(tasks()).tables).toBeUndefined()
  })

  it('sets every record a reference that holds several points at in one value, and narrows a page by any of them', () => {
    const { doc, ids } = orders()
    const [also, , cafe] = applyChanges(doc, [
      { op: 'add_field', name: 'Also from', kind: 'reference', table: ids.orders, target: ids.restaurants, several: true, as: 'also' },
      { op: 'add_record', table: ids.orders, values: { [ids.what!]: 'Waffles' }, as: 'waffles' },
      { op: 'add_record', table: ids.restaurants, values: { [ids.name!]: 'Cafe' }, as: 'cafe' },
      { op: 'set_values', record: ids.pancakes, values: { '@also': ['@cafe', ids.diner] } },
      { op: 'set_values', record: '@waffles', values: { '@also': [ids.diner] } },
      { op: 'set_screen', id: 'from-cafe', screen: { kind: 'table', name: 'From the cafe', of: ids.orders, columns: [ids.what], where: { '@also': '@cafe' } } },
    ])
    expect(readSchema(doc).tables[1]!.fields[2]).toMatchObject({ kind: 'reference', several: true })
    expect(readRecords(doc, { record: ids.pancakes! })[0]!.values[also!.id]).toEqual([cafe!.id, ids.diner])
    expect((readPaged(doc, { page: 'from-cafe' }) as ReadList<ReadRecord>).records.map((record) => record.values[ids.what!])).toEqual(['Pancakes'])

    applyChanges(doc, [{ op: 'set_values', record: ids.pancakes, values: { [also!.id]: [ids.diner] } }])
    expect(readRecords(doc, { record: ids.pancakes! })[0]!.values[also!.id]).toEqual([ids.diner])
    expect(() => applyChanges(doc, [{ op: 'set_values', record: ids.pancakes, values: { [also!.id]: ids.diner } }])).toThrow('give a list of record ids')

    const narrow = [{ op: 'set_values', record: ids.pancakes, values: { [also!.id]: [cafe!.id, ids.diner] } }, { op: 'change_field', field: also!.id, several: false }]
    expect(() => applyChanges(doc, narrow)).toThrow('records that keep only the first they point at: 1')
    applyChanges(doc, [narrow[0]!, { ...narrow[1]!, confirm: true }])
    expect(readRecords(doc, { record: ids.pancakes! })[0]!.values[also!.id]).toBe(cafe!.id)
    expect(readSchema(doc).tables[1]!.fields[2]).not.toHaveProperty('several')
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
    applyChanges(doc, [{ op: 'change_table', table: ids.orders, name: 'Meals', shown: false }, { op: 'delete_table', table: ids.restaurants, confirm: true }])
    expect(readSchema(doc).tables).toMatchObject([{ name: 'Meals', shown: false }])
    expect(() => applyChanges(doc, [{ op: 'change_table', table: ids.orders }])).toThrow(OperationError)
    expect(readOutline(doc).tables!.map((table) => table.name)).toEqual(['Meals'])
    expect((readPaged(doc, { table: ids.orders! }) as ReadList<ReadRecord>).records).toEqual([{ id: ids.pancakes, values: { [ids.what!]: 'Pancakes' } }])
  })

  it('opens a record with the start of the records that point at it, only where the reference is listed', () => {
    const { doc, ids } = orders()
    const page = readPaged(doc, { record: ids.diner! }) as ReadPage
    expect(page.referring).toEqual({ [ids.at!]: { records: [{ id: ids.pancakes, name: 'Pancakes' }], total: 1 } })
    expect((readPaged(doc, { record: ids.pancakes! }) as ReadPage).referring).toBeUndefined()

    applyChanges(doc, [{ op: 'change_field', field: ids.at, listed: false }])
    expect((readPaged(doc, { record: ids.diner! }) as ReadPage).referring).toBeUndefined()
    expect(readSchema(doc).tables[1]!.fields[1]).not.toHaveProperty('listed')
  })

  it('sets whether a reference field\'s record belongs to what it points at, and deletes what a deleted record owns', () => {
    const { doc, ids } = orders()
    expect(readSchema(doc).tables[1]!.fields[1]).not.toHaveProperty('owned')

    applyChanges(doc, [{ op: 'change_field', field: ids.at, owned: true }])
    expect(readSchema(doc).tables[1]!.fields[1]).toMatchObject({ owned: true })
    applyChanges(doc, [{ op: 'delete_record', record: ids.diner, confirm: true }])
    expect(() => readPaged(doc, { record: ids.pancakes! })).toThrow(OperationError)
  })

  it('lists nothing on a page for a reference nobody asked to list', () => {
    const doc = new Y.Doc()
    const made = applyChanges(doc, [
      { op: 'add_table', name: 'Places', as: 'places' },
      { op: 'add_field', name: 'Name', kind: 'text', table: '@places', as: 'name' },
      { op: 'add_field', name: 'Favourite', kind: 'reference', target: '@places', as: 'favourite' },
      { op: 'add_record', table: '@places', values: { '@name': 'Diner' }, as: 'diner' },
      { op: 'add_record', values: { '@favourite': '@diner' } },
    ])
    const diner = made.find((each) => each.as === 'diner')!.id
    expect((readPaged(doc, { record: diner }) as ReadPage).referring).toBeUndefined()
    applyChanges(doc, [{ op: 'change_field', field: made.find((each) => each.as === 'favourite')!.id, listed: true }])
    expect((readPaged(doc, { record: diner }) as ReadPage).referring).toBeDefined()
  })
})

describe('screens as data', () => {
  const shaped = () => {
    const doc = new Y.Doc()
    const made = applyChanges(doc, [
      { op: 'add_table', name: 'Places', as: 'places' },
      { op: 'add_field', name: 'Name', kind: 'text', table: '@places', as: 'name' },
      { op: 'add_table', name: 'Orders', as: 'orders' },
      { op: 'add_field', name: 'What', kind: 'text', table: '@orders', as: 'what' },
      { op: 'add_field', name: 'At', kind: 'reference', table: '@orders', target: '@places', as: 'at' },
    ])
    return { doc, ids: Object.fromEntries(made.map((each) => [each.as, each.id])) }
  }

  it('reads what a document shows before it has screens of its own, marked as not stored', () => {
    const { doc, ids } = shaped()
    const { screens } = readSchema(doc)
    expect(screens.stored).toBe(false)
    expect(screens.start).toBe('v-tabs')
    expect(screens.byId[`v-${ids.places}`]).toMatchObject({ kind: 'table', of: ids.places, columns: [ids.name] })
  })

  it('adds a lens, puts a screen in it and reads both back', () => {
    const { doc, ids } = shaped()
    applyChanges(doc, [
      { op: 'add_lens', name: 'By place', as: 'mine' },
      { op: 'set_screen', id: 'places', screen: { kind: 'list', name: 'Places', of: ids.places, row: [{ field: ids.name }], lens: '@mine' } },
      { op: 'change_lens', lens: '@mine', name: 'Places first', index: 0 },
    ])
    const { lenses, screens } = readSchema(doc)
    expect(lenses.map((lens) => [lens.name, lens.start])).toEqual([['Places first', 'places'], ['Main view', expect.any(String)]])
    expect(screens.start).toBe('places')
    expect(screens.byId.places).toMatchObject({ lens: lenses[0]!.id })
    applyChanges(doc, [{ op: 'delete_lens', lens: lenses[0]!.id }])
    expect(readSchema(doc).screens.byId.places).toBeUndefined()
  })

  it('sets screens in any order within one list of changes, with names standing for ids throughout', () => {
    const { doc, ids } = shaped()
    applyChanges(doc, [
      { op: 'add_field', name: 'Done', kind: 'checkbox', table: ids.orders, as: 'done' },
      { op: 'set_screen', id: 'places', screen: { kind: 'list', name: 'Places', of: ids.places, row: [{ field: ids.name }], open: 'place' } },
      { op: 'set_screen', id: 'place', screen: { kind: 'record', name: 'Place', of: ids.places, show: [{ field: ids.name }, { view: 'orders', where: { [ids.at!]: { this: 'record' } } }] } },
      { op: 'set_screen', id: 'orders', screen: { kind: 'checklist', name: 'Orders', of: ids.orders, tick: '@done', row: [{ field: ids.what }], where: { '@done': true } } },
      { op: 'set_start', screen: 'places' },
    ])
    const { screens } = readSchema(doc)
    expect(screens.stored).toBe(true)
    expect(screens.start).toBe('places')
    const done = readSchema(doc).tables[1]!.fields[2]!.id
    expect(screens.byId.orders).toMatchObject({ tick: done, where: { [done]: true } })
    expect(screens.byId.place).toMatchObject({ show: [{ field: ids.name }, { view: 'orders', where: { [ids.at!]: { this: 'record' } } }] })
  })

  it('refuses a list of changes that leaves a screen naming one that does not exist, and changes nothing', () => {
    const { doc, ids } = shaped()
    expect(() => applyChanges(doc, [{ op: 'set_screen', id: 'places', screen: { kind: 'list', name: '', of: ids.places, row: [], open: 'nowhere' } }])).toThrow('places → nowhere')
    expect(() => applyChanges(doc, [{ op: 'set_screen', id: 'places', screen: { kind: 'grid' } }])).toThrow('"kind"')
    expect(readSchema(doc).screens.stored).toBe(false)
  })
})

describe('blocks through operations', () => {
  const shaped = () => {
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
    const { doc, ids } = shaped()
    const made = applyChanges(doc, [
      { op: 'add_block', id: 'places', block: { kind: 'list', name: 'Places', of: ids.places, fields: [ids.name], opens: 'place' } },
      { op: 'add_block', id: 'place', block: { kind: 'record', name: 'Place', of: ids.places } },
      { op: 'add_block', in: 'place', block: { kind: 'table', name: 'Orders', of: ids.orders, through: ids.at, fields: 'all' }, as: 'orders' },
      { op: 'add_block', in: 'place', index: 0, block: { kind: 'field', field: ids.name } },
    ])
    expect(made.map((each) => each.id).slice(0, 2)).toEqual(['places', 'place'])
    const { blocks } = readSchema(doc)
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
    const { doc, ids } = shaped()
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
    expect(readSchema(doc).blocks).toEqual([
      { id: 'b', in: null, kind: 'stack', name: 'B' },
      { id: 'c', in: 'b', kind: 'text', name: 'C' },
      { id: 'a', in: null, kind: 'table', name: 'Every place', of: ids.places, fields: [ids.name] },
    ])
    applyChanges(doc, [{ op: 'move_block', block: 'c', in: null }, { op: 'delete_block', block: 'b' }])
    expect(readSchema(doc).blocks.map((block) => block.id)).toEqual(['a', 'c'])
  })

  it('refuses a list of changes that leaves rows opening a block that is not there, and changes nothing', () => {
    const { doc, ids } = shaped()
    expect(() => applyChanges(doc, [{ op: 'add_block', id: 'places', block: { kind: 'list', of: ids.places, fields: 'all', opens: 'nowhere' } }])).toThrow('places → nowhere')
    expect(() => applyChanges(doc, [{ op: 'add_block', block: { kind: 'grid' } }])).toThrow('a block needs a kind')
    expect(() => applyChanges(doc, [{ op: 'add_block', block: { kind: 'field', field: ids.name } }])).toThrow('hands it a record')
    expect(readSchema(doc).blocks).toEqual([])
  })

  it('reads what a block shows: its records narrowed, filtered and ordered as it and the blocks around it say, with its fields', () => {
    const { doc, ids } = shaped()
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
