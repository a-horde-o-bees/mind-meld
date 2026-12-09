import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { channelOf, type Channel } from './channel'
import { applyChanges } from './operations'
import { readingOf } from './reading'
import { flagConflict, getField, getRecord, inTable, listChoices, listFields, listOutcomes, listRecords, listTables, nameField, valuesOf, type RecordItem } from './records'
import { frameOf, recordTitle } from './rows'
import { parseSchedule } from '../lib/schedule'

const WEEKLY = { start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } }

/** A document holding every kind of field, with something in each and the states a value can be in. */
function kitchen(): Y.Doc {
  const doc = new Y.Doc()
  applyChanges(
    doc,
    [
      { op: 'add_table', name: 'Restaurants', as: 'places' },
      { op: 'add_table', name: 'Orders', as: 'orders' },
      { op: 'add_field', table: '@places', name: 'Notes', kind: 'text', as: 'p-notes' },
      { op: 'add_field', table: '@places', name: 'Name', kind: 'text', unique: true, required: true, description: 'What it is called', as: 'p-name' },
      { op: 'add_field', table: '@places', name: 'Orders so far', kind: 'calculated', as: 'p-count' },
      { op: 'name_records_by', of: '@places', field: '@p-name' },
      { op: 'add_field', table: '@orders', name: 'Dish', kind: 'text', default: 'Something', limits: { maxLength: 40 }, as: 'o-dish' },
      { op: 'add_field', table: '@orders', name: 'Cost', kind: 'number', as: 'o-cost' },
      { op: 'add_field', table: '@orders', name: 'Paid', kind: 'checkbox', as: 'o-paid' },
      { op: 'add_field', table: '@orders', name: 'On', kind: 'date', as: 'o-on' },
      { op: 'add_field', table: '@orders', name: 'Size', kind: 'choice', choices: ['Small', 'Large'], as: 'o-size' },
      { op: 'add_field', table: '@orders', name: 'Details', kind: 'richtext', as: 'o-details' },
      { op: 'add_field', table: '@orders', name: 'Menu', kind: 'link', hidden: true, as: 'o-menu' },
      { op: 'add_field', table: '@orders', name: 'Again', kind: 'schedule', as: 'o-again' },
      { op: 'add_field', table: '@orders', name: 'Times', kind: 'counter', as: 'o-times' },
      { op: 'add_field', table: '@orders', name: 'Who', kind: 'person', as: 'o-who' },
      { op: 'add_field', table: '@orders', name: 'Restaurant', kind: 'reference', target: '@places', owned: true, listed: true, as: 'o-place' },
      { op: 'add_field', table: '@orders', name: 'Also from', kind: 'reference', target: '@places', several: true, as: 'o-also' },
      { op: 'add_field', table: '@orders', name: 'Wrong kind', kind: 'text', as: 'o-wrong' },
      { op: 'add_field', table: '@orders', name: 'Argued', kind: 'number', as: 'o-argued' },
      { op: 'change_field', field: '@p-count', calc: { over: '@o-place' } },
      { op: 'add_record', table: '@places', values: { '@p-name': 'Diner', '@p-notes': 'Open late' }, as: 'diner' },
      { op: 'add_record', table: '@places', values: { '@p-name': 'Cafe', '@p-notes': 'open late' }, as: 'cafe' },
      { op: 'add_record', table: '@places', as: 'unnamed' },
      {
        op: 'add_record',
        table: '@orders',
        values: { '@o-dish': 'Soup', '@o-cost': 4.5, '@o-paid': true, '@o-on': '2026-02-01', '@o-details': 'Extra **hot**.', '@o-menu': 'https://example.com/menu', '@o-again': WEEKLY, '@o-who': 'u1', '@o-place': '@diner', '@o-wrong': 'seven' },
        as: 'soup',
      },
      { op: 'add_record', table: '@orders', values: { '@o-place': '@diner' }, as: 'plain' },
      { op: 'add_link', field: '@o-also', from: '@soup', to: '@cafe' },
      { op: 'add_link', field: '@o-also', from: '@soup', to: '@diner' },
      { op: 'count', record: '@soup', field: '@o-times', by: 3 },
      { op: 'set_outcome', record: '@soup', field: '@o-again', scheduled: '2026-01-05', state: 'done', on: '2026-01-06' },
      { op: 'change_field', field: '@o-wrong', kind: 'number' },
    ],
    { people: { u1: 'Ana' } },
  )
  const tables = listTables(doc)
  // Tests name things by what they are called, and the ids are whatever they were given.
  const soup = listRecords(doc, inTable(tables[1]!.id))[0]!
  applyChanges(doc, [{ op: 'set_values', record: soup.id, values: { [fieldNamed(doc, tables[1]!.id, 'Size')]: listChoices(doc, fieldNamed(doc, tables[1]!.id, 'Size'))[1]!.id } }])
  flagConflict(doc, soup.id, fieldNamed(doc, tables[1]!.id, 'Argued'), [{ value: 7, by: 'Ana' }, { value: 4, by: 'Ben' }])
  return doc
}

const fieldNamed = (doc: Y.Doc, table: string, name: string) => listFields(doc, table, { includeHidden: true }).find((field) => field.name === name)!.id
const tableNamed = (doc: Y.Doc, name: string) => listTables(doc).find((table) => table.name === name)!.id

// Storage orders by a key and a read by place, so the two are compared without either.
const unordered = <T extends { order: string }>(items: T[]) => items.map(({ order: _order, ...rest }) => rest)
// A schedule is kept as text and read as its pattern, and the same pattern can be written as text in more than one way.
const comparable = (doc: Y.Doc, record: RecordItem) => ({
  ...record,
  order: undefined,
  values: Object.fromEntries(Object.entries(record.values).map(([field, value]) => [field, getField(doc, field)?.kind === 'schedule' ? parseSchedule(String(value)) : value])),
})

describe('what a block reads through its channel', () => {
  it('holds the same tables, fields and choices as storage does, in the same order', () => {
    const doc = kitchen()
    const reading = readingOf(channelOf(doc))
    expect(unordered(reading.tables())).toEqual(unordered(listTables(doc)))
    for (const table of listTables(doc)) {
      expect(unordered(reading.fields(table.id, { includeHidden: true }))).toEqual(unordered(listFields(doc, table.id, { includeHidden: true })))
      expect(reading.fields(table.id).map((field) => field.id)).toEqual(listFields(doc, table.id).map((field) => field.id))
      expect(reading.nameField(table.id)?.id).toBe(nameField(doc, table.id)?.id)
      for (const field of listFields(doc, table.id, { includeHidden: true })) {
        expect(unordered([reading.field(field.id)!])).toEqual(unordered([field]))
        expect(unordered(reading.choices(field.id))).toEqual(unordered(listChoices(doc, field.id)))
      }
    }
    expect(reading.field('nothing')).toBeNull()
    expect(reading.fields('nothing')).toEqual([])
  })

  it('holds every record as storage does: values, links, what does not fit and what is in conflict', () => {
    const doc = kitchen()
    const reading = readingOf(channelOf(doc))
    for (const table of listTables(doc)) {
      const stored = listRecords(doc, inTable(table.id))
      expect(stored.length).toBeGreaterThan(0)
      expect(reading.records(table.id).map((record) => comparable(doc, record))).toEqual(stored.map((record) => comparable(doc, record)))
      for (const record of stored) expect(comparable(doc, reading.record(record.id)!)).toEqual(comparable(doc, getRecord(doc, record.id)!))
    }
    const soup = listRecords(doc, inTable(tableNamed(doc, 'Orders')))[0]!
    // The fixture is only worth comparing while it holds one of everything.
    expect(Object.keys(soup.values).length).toBeGreaterThanOrEqual(9)
    expect(soup.links).toBeDefined()
    expect(soup.unfit).toBeDefined()
    expect(soup.conflicts).toBeDefined()
    expect(reading.records('nothing')).toEqual([])
    expect(reading.record('nothing')).toBeNull()
  })

  it('keeps records in the order storage has them, each keyed by its place', () => {
    const doc = kitchen()
    const orders = tableNamed(doc, 'Orders')
    const [first, second] = listRecords(doc, inTable(orders))
    applyChanges(doc, [{ op: 'move_record', record: second!.id, index: 0 }])
    const read = readingOf(channelOf(doc)).records(orders)
    expect(read.map((record) => record.id)).toEqual([second!.id, first!.id])
    expect([...read].sort((a, b) => (a.order < b.order ? -1 : 1))).toEqual(read)
  })

  it('says what a record is called and what its fields have to say as storage does', () => {
    const doc = kitchen()
    const reading = readingOf(channelOf(doc))
    const name = (id: string) => (id === 'u1' ? 'Ana' : 'Former member')
    for (const table of listTables(doc)) {
      for (const record of listRecords(doc, inTable(table.id))) {
        expect(reading.title(reading.record(record.id)!)).toBe(recordTitle(doc, record))
        for (const field of listFields(doc, table.id, { includeHidden: true })) {
          expect(reading.frame(reading.field(field.id)!, reading.record(record.id)!, name)).toEqual(frameOf(doc, field, record, name))
        }
      }
    }
  })

  it("gives a schedule's recorded outcomes, and the names already typed in a text field", () => {
    const doc = kitchen()
    const reading = readingOf(channelOf(doc))
    const orders = tableNamed(doc, 'Orders')
    const again = fieldNamed(doc, orders, 'Again')
    const [soup, plain] = listRecords(doc, inTable(orders))
    expect(reading.outcomes(again, soup!.id)).toEqual(listOutcomes(doc, again, soup!.id))
    expect(reading.outcomes(again, soup!.id)).toHaveLength(1)
    expect(reading.outcomes(again, plain!.id)).toEqual([])
    const notes = fieldNamed(doc, tableNamed(doc, 'Restaurants'), 'Notes')
    expect(reading.typed(notes)).toEqual(valuesOf(doc, notes))
    expect(reading.typed(notes)).toHaveLength(2)
    expect(reading.typed(again)).toEqual([])
  })
})

describe('a reading and the channel under it', () => {
  /** A channel that counts what is asked of it. */
  function counted(doc: Y.Doc): { data: Channel; asked: { schema: number; read: string[] } } {
    const under = channelOf(doc)
    const asked = { schema: 0, read: [] as string[] }
    return {
      asked,
      data: {
        ...under,
        schema: () => {
          asked.schema += 1
          return under.schema()
        },
        read: (query) => {
          asked.read.push(JSON.stringify(query))
          return under.read(query)
        },
      },
    }
  }

  it('reads the shape once and each table once, and only the tables it is asked about', () => {
    const doc = kitchen()
    const { data, asked } = counted(doc)
    const reading = readingOf(data)
    const orders = tableNamed(doc, 'Orders')
    reading.records(orders)
    reading.records(orders)
    reading.fields(orders)
    reading.record(reading.records(orders)[0]!.id)
    expect(asked).toEqual({ schema: 1, read: [JSON.stringify({ table: orders })] })
  })

  it('finds a record of a table it has not read yet', () => {
    const doc = kitchen()
    const { data, asked } = counted(doc)
    const diner = listRecords(doc, inTable(tableNamed(doc, 'Restaurants')))[0]!
    expect(readingOf(data).record(diner.id)?.values).toEqual(diner.values)
    expect(asked.read).toHaveLength(1)
  })

  it('stands for the document as it was when read, and a new one sees a change', () => {
    const doc = kitchen()
    const data = channelOf(doc)
    const places = tableNamed(doc, 'Restaurants')
    const before = readingOf(data)
    expect(before.records(places)).toHaveLength(3)
    data.change([{ op: 'add_record', table: places }])
    expect(before.records(places)).toHaveLength(3)
    expect(readingOf(data).records(places)).toHaveLength(4)
  })
})
