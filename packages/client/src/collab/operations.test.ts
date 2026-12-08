import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyChanges, OperationError, readOutline, readPaged, readRecords, readSchema, type ReadList, type ReadPage, type ReadRecord } from './operations'
import { flagCollision } from './collisions'
import { NESTED } from './nested-shape'
import { getLevel as getLevelOf } from './records'
import { DEFAULT_LEVEL } from '../lib/level'
import { applyTemplate, TEMPLATES } from './templates'

const tasks = () => {
  const doc = new Y.Doc()
  applyTemplate(doc, TEMPLATES.find((template) => template.key === 'tasks')!)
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

describe('reading a document as data', () => {
  it('describes the fields, their choices and nested fields, and the views', () => {
    const doc = tasks()
    applyChanges(doc, [
      { op: 'add_field', name: 'Steps', kind: 'list', as: 'steps' },
      { op: 'add_field', name: 'Step', kind: 'text', parent: '@steps' },
      { op: 'add_view', name: 'Open', settings: { filters: [{ field: 't-status', test: 'isNot', value: 't-status-3' }] } },
    ])
    const schema = readSchema(doc)
    expect(schema.fields.map((field) => field.name)).toEqual(['Task', 'Status', 'Assigned to', 'When', 'Notes', 'Steps'])
    expect(schema.fields[1]!.choices!.map((choice) => choice.name)).toEqual(['To do', 'Doing', 'Blocked', 'Done'])
    expect(schema.fields[5]!.fields!.map((field) => field.name)).toEqual(['Step'])
    expect(schema.views).toMatchObject([{ name: 'Open', settings: { filters: [{ field: 't-status', test: 'isNot', value: 't-status-3' }] } }])
  })

  it('reads text as Markdown, relations as the ids they link to, and schedules with what is due', () => {
    const doc = tasks()
    const [, first, second] = applyChanges(doc, [
      { op: 'add_field', name: 'Blocks', kind: 'relation', as: 'blocks' },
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

  it('reads the items of a list field, and one record on its own', () => {
    const doc = tasks()
    const created = applyChanges(doc, [
      { op: 'add_field', name: 'Steps', kind: 'list', as: 'steps' },
      { op: 'add_field', name: 'Step', kind: 'text', parent: '@steps', as: 'step' },
      { op: 'add_record', as: 'task', values: { 't-title': 'Move house' } },
      { op: 'add_record', parent: { record: '@task', field: '@steps' }, values: { '@step': 'Pack' } },
    ])
    const [steps, step, task, item] = created.map((each) => each.id)
    expect(readRecords(doc, { parent: { record: task!, field: steps! } })).toEqual([{ id: item, values: { [step!]: 'Pack' } }])
    expect(readRecords(doc, { record: item! })).toEqual([{ id: item, values: { [step!]: 'Pack' } }])
    expect(() => readRecords(doc, { record: 'nope' })).toThrow(OperationError)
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

  it('reshapes fields, moves records into a tree and removes them', () => {
    const doc = tasks()
    const [a, b] = applyChanges(doc, [
      { op: 'add_record', values: { 't-title': 'A' } },
      { op: 'add_record', values: { 't-title': 'B' } },
    ])
    applyChanges(doc, [
      { op: 'change_field', field: 't-title', name: 'Title', index: 1 },
      { op: 'change_field', field: 't-notes', hidden: true },
      { op: 'move_record', record: b!.id, under: a!.id },
      { op: 'add_choice', field: 't-status', name: 'Waiting' },
    ])
    const schema = readSchema(doc)
    expect(schema.fields.slice(0, 2).map((field) => field.name)).toEqual(['Status', 'Title'])
    expect(schema.fields.find((field) => field.id === 't-notes')!.hidden).toBe(true)
    expect(schema.fields[0]!.choices!.at(-1)!.name).toBe('Waiting')
    expect(readRecords(doc)[1]).toMatchObject({ id: b!.id, under: a!.id })
    expect(() => applyChanges(doc, [{ op: 'move_record', record: a!.id, under: b!.id }])).toThrow('cannot sit under itself')

    applyChanges(doc, [{ op: 'delete_record', record: a!.id }, { op: 'delete_field', field: 't-when' }])
    expect(readRecords(doc)).toEqual([])
    expect(readSchema(doc).fields.some((field) => field.id === 't-when')).toBe(false)
  })

  it('keeps text that merely looks like a name given earlier', () => {
    const doc = tasks()
    applyChanges(doc, [
      { op: 'add_record', as: 'home', values: { 't-title': 'First' } },
      { op: 'add_record', values: { 't-title': '@work', 't-notes': '@home' }, under: '@home' },
    ])
    const [first, second] = readRecords(doc)
    expect(second).toMatchObject({ under: first!.id, values: { 't-title': '@work', 't-notes': '@home' } })
  })

  it('picks a choice made earlier in the same list by the name it was given', () => {
    const doc = tasks()
    const [choice] = applyChanges(doc, [
      { op: 'add_choice', field: 't-status', name: 'Waiting', as: 'waiting' },
      { op: 'add_record', values: { 't-status': '@waiting' } },
    ])
    expect(readRecords(doc)[0]!.values['t-status']).toBe(choice!.id)
  })

  it('reads how each list is presented and changes one setting without losing the others', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, NESTED)
    expect(readSchema(doc).levels).toContainEqual({ list: 'o-items', settings: { layout: 'checklist', group: null } })

    applyChanges(doc, [{ op: 'set_level', list: 'r-orders', settings: { group: 'o-who' } }])
    expect(readSchema(doc).levels).toContainEqual({ list: 'r-orders', settings: { layout: 'pages', group: 'o-who' } })
  })

  it('refuses a level setting for anything but a list field, one that names a field of another level, or a layout it does not know', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, NESTED)
    expect(() => applyChanges(doc, [{ op: 'set_level', settings: { layout: 'pages' } }])).toThrow(OperationError)
    expect(() => applyChanges(doc, [{ op: 'set_level', list: 'r-orders', settings: { group: 'r-name' } }])).toThrow(OperationError)
    expect(() => applyChanges(doc, [{ op: 'set_level', list: 'r-orders', settings: { layout: 'cards' } }])).toThrow('table, pages, checklist')
    expect(() => applyChanges(doc, [{ op: 'set_level', list: 'r-name', settings: {} }])).toThrow('not a list field')
  })

  it('lets an agent number a list and take the numbers off again, leaving the rest of the level alone', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, NESTED)
    applyChanges(doc, [{ op: 'set_level', list: 'r-orders', settings: { numbering: [{ style: '1', joined: true }] } }])
    expect(getLevelOf(doc, 'r-orders')).toMatchObject({ layout: 'pages', numbering: [{ style: '1', joined: true }] })
    applyChanges(doc, [{ op: 'set_level', list: 'r-orders', settings: { numbering: null } }])
    expect(getLevelOf(doc, 'r-orders')).toEqual({ ...DEFAULT_LEVEL, layout: 'pages' })
  })

  it('says which text field records are named by, on a table, a list and the document itself', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, NESTED)
    expect(readSchema(doc).nameBy).toBe('r-name')
    applyChanges(doc, [{ op: 'name_records_by', field: 'r-contact' }])
    expect(readSchema(doc).nameBy).toBe('r-contact')
    expect(readOutline(doc).nameBy).toBe('r-contact')
    expect(() => applyChanges(doc, [{ op: 'name_records_by', of: 'r-orders', field: 'r-name' }])).toThrow(OperationError)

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
    const doc = new Y.Doc()
    applyTemplate(doc, NESTED)
    const created = applyChanges(doc, [
      {
        op: 'add_record',
        values: { 'r-name': 'Athens Pizza', 'r-contact': '555-0100' },
        items: {
          'r-orders': [
            {
              values: { 'o-who': 'Zach' },
              items: {
                'o-items': [
                  { values: { 'i-what': 'House special pizza\n+ Hot peppers', 'i-active': true } },
                  { values: { 'i-what': 'Hummus' } },
                  { values: { 'i-what': 'Brownie', 'i-active': true } },
                ],
              },
            },
            { values: { 'o-who': 'Deborah' }, items: { 'o-items': [{ values: { 'i-what': 'Steak fries' } }] } },
          ],
        },
      },
      { op: 'add_record', values: { 'r-name': 'Biscuitville' } },
      { op: 'add_record', values: { 'r-name': 'Cava' } },
    ])
    return { doc, athens: created[0]!.id }
  }

  it('adds a record together with the items of its lists, and reports the record alone', () => {
    const { doc, athens } = restaurants()
    const people = readRecords(doc, { parent: { record: athens, field: 'r-orders' } })
    expect(people.map((person) => person.values['o-who'])).toEqual(['Zach', 'Deborah'])
    expect(readRecords(doc, { parent: { record: people[0]!.id, field: 'o-items' } }).map((order) => order.values['i-what'])).toEqual([
      'House special pizza\n+ Hot peppers',
      'Hummus',
      'Brownie',
    ])
  })

  it('adds none of a record when one of its items cannot be made', () => {
    const { doc } = restaurants()
    const bad = { op: 'add_record', values: { 'r-name': 'Denny\'s' }, items: { 'r-orders': [{ values: { 'o-who': 7 } }] } }
    expect(() => applyChanges(doc, [bad])).toThrow(OperationError)
    expect(() => applyChanges(doc, [{ op: 'add_record', items: { 'r-name': [{}] } }])).toThrow(OperationError)
    expect(readRecords(doc)).toHaveLength(3)
  })

  it('outlines the levels with their fields, leaving the detail to the full schema', () => {
    const { doc } = restaurants()
    const outline = readOutline(doc)
    expect(outline).toMatchObject({ nameBy: 'r-name', views: [] })
    expect(outline.fields.map((field) => field.name)).toEqual(['Restaurant', 'Phone or rewards number', 'Notes', 'Orders'])
    expect(outline.fields[3]!.level).toMatchObject({ nameBy: 'o-who' })
    expect(outline.fields[3]!.level!.fields[1]!.level).toMatchObject({ nameBy: 'i-what' })
    expect(outline.fields[3]!.level!.fields[1]!.level!.fields.map((field) => field.kind)).toEqual(['text', 'checkbox'])
    expect(JSON.stringify(outline).length).toBeLessThan(JSON.stringify(readSchema(doc)).length)
  })

  it('counts a choice field\'s choices in the outline without listing them', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, TEMPLATES.find((template) => template.key === 'tasks')!)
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

  it('opens one record with its values and, for each of its lists, the names and ids of the first items', () => {
    const { doc, athens } = restaurants()
    const page = readPaged(doc, { record: athens }) as ReadPage
    expect(page).toMatchObject({ id: athens, name: 'Athens Pizza', values: { 'r-name': 'Athens Pizza' } })
    expect(page.lists['r-orders']).toEqual({
      total: 2,
      records: [
        { id: expect.any(String), name: 'Zach' },
        { id: expect.any(String), name: 'Deborah' },
      ],
    })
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

  it('refuses a reference to a record of another table, a table that is not there, and both a table and a parent', () => {
    const { doc, ids } = orders()
    expect(() => applyChanges(doc, [{ op: 'set_values', record: ids.pancakes, values: { [ids.at!]: ids.pancakes } }])).toThrow(OperationError)
    expect(() => applyChanges(doc, [{ op: 'add_record', table: 'nowhere' }])).toThrow(OperationError)
    expect(() => readPaged(doc, { table: 'nowhere' })).toThrow(OperationError)
    expect(() => applyChanges(doc, [{ op: 'add_record', table: ids.orders, parent: { record: ids.diner, field: ids.name } }])).toThrow(OperationError)
  })

  it('renames a table, and deletes one with its records', () => {
    const { doc, ids } = orders()
    applyChanges(doc, [{ op: 'change_table', table: ids.orders, name: 'Meals', shown: false }, { op: 'delete_table', table: ids.restaurants }])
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
