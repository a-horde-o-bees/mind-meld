import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { channelOf, type Channel } from './channel'
import { applyChanges, readStructure } from './operations'
import { readingOf } from './reading'
import { addConflict, getField, getRecord, inTable, listChoices, listConflicts, listFields, listOutcomes, listRecords, listTables, lossOf, nameField, valuesOf, type RecordItem } from './records'
import { frameOf, recordName, recordTitle } from './rows'
import { UNSETTLED, isUnsettled, type Unsettled } from '../lib/unsettled'
import { addBlock, blocksIn, countInside, fitsIn, getBlock, handedIn, holdersFor, lacks, listBlocks, offers, openingBlocks, openingOn, opensTargets, blocksTopToBottom, recordBlockOf, rewiring, throughFields } from './blocks'
import { addPlaceConflict, listPlaceConflicts } from './place-conflicts'
import * as source from './structure-source'
import { lackingOf } from './custom-blocks'
import { parseSchedule } from '../lib/schedule'

const idOf = (field: { id: string } | undefined | Unsettled) => (isUnsettled(field) ? field : field?.id)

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
    { confirm: true },
  )
  const tables = listTables(doc)
  // Tests name things by what they are called, and the ids are whatever they were given.
  const soup = listRecords(doc, inTable(tables[1]!.id))[0]!
  applyChanges(doc, [{ op: 'set_values', record: soup.id, values: { [fieldNamed(doc, tables[1]!.id, 'Size')]: listChoices(doc, fieldNamed(doc, tables[1]!.id, 'Size'))[1]!.id } }])
  addConflict(doc, soup.id, fieldNamed(doc, tables[1]!.id, 'Argued'), [{ value: 7, by: 'Ana' }, { value: 4, by: 'Ben' }])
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
      expect(idOf(reading.nameField(table.id))).toBe(idOf(nameField(doc, table.id)))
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

describe('what the structure panel reads through the channel', () => {
  it('counts the records holding a value that does not fit a field, until it is written or cleared', () => {
    const doc = kitchen()
    const orders = tableNamed(doc, 'Orders')
    const wrong = fieldNamed(doc, orders, 'Wrong kind')
    const data = channelOf(doc)
    const counts = (reading: ReturnType<typeof readingOf>) => Object.fromEntries(listFields(doc, orders, { includeHidden: true }).map((field) => [field.name, reading.unfit(field.id)]).filter(([, count]) => count !== 0))
    expect(counts(readingOf(data))).toEqual({ 'Wrong kind': 1 })
    expect(readingOf(data).unfit('nothing')).toBe(0)
    const [soup, plain] = listRecords(doc, inTable(orders))
    data.change([
      { op: 'change_field', field: wrong, kind: 'text' },
      { op: 'set_values', record: plain!.id, values: { [wrong]: 'eight' } },
      { op: 'change_field', field: wrong, kind: 'number' },
    ], { confirm: true })
    expect(readingOf(data).unfit(wrong)).toBe(2)
    data.change([{ op: 'set_values', record: soup!.id, values: { [wrong]: 7 } }, { op: 'set_values', record: plain!.id, values: { [wrong]: null } }])
    expect(readingOf(data).unfit(wrong)).toBe(0)
  })

  it('offers a calculated field every reference, hidden or not, that points at its table, and none that points elsewhere or nowhere', () => {
    const doc = kitchen()
    const places = tableNamed(doc, 'Restaurants')
    const orders = tableNamed(doc, 'Orders')
    applyChanges(doc, [
      { op: 'add_field', table: orders, name: 'Secret place', kind: 'reference', target: places, hidden: true },
      { op: 'add_field', table: orders, name: 'Nowhere', kind: 'reference' },
      { op: 'add_field', table: places, name: 'Orders too', kind: 'reference', target: orders },
    ])
    const reading = readingOf(channelOf(doc))
    const names = (table: string) => source.calculationSources(reading, table).map((field) => field.name)
    expect(names(places)).toEqual(['Restaurant', 'Also from', 'Secret place'])
    expect(names(orders)).toEqual(['Orders too'])
    expect(names('nothing')).toEqual([])
  })

  it('gives the structure as the channel gave it, which is what an agent reads', () => {
    const doc = kitchen()
    expect(readingOf(channelOf(doc)).structure()).toEqual(readStructure(doc))
  })
})

describe('what history reads of a version through the channel', () => {
  it("gives a formatted-text field's words without their formatting, its paragraphs run together, and nothing for any other kind", () => {
    const doc = kitchen()
    const orders = tableNamed(doc, 'Orders')
    const details = fieldNamed(doc, orders, 'Details')
    const [soup, plain] = listRecords(doc, inTable(orders))
    applyChanges(doc, [{ op: 'set_values', record: plain!.id, values: { [details]: '# Ready\n\n- one *more*\n- two' } }])
    const reading = readingOf(channelOf(doc))
    expect(reading.words(details, soup!.id)).toBe('Extra hot.')
    expect(reading.words(details, plain!.id)).toBe('Ready one moretwo')
    expect(reading.words(fieldNamed(doc, orders, 'Dish'), soup!.id)).toBe('')
    expect(reading.words(details, 'nothing')).toBe('')
  })

  it('counts the records holding something in a field as a removal of it counts what is lost', () => {
    const doc = kitchen()
    const reading = readingOf(channelOf(doc))
    const counted = listTables(doc).flatMap((table) => listFields(doc, table.id, { includeHidden: true }).map((field) => [field.name, reading.filled(field.id)]))
    expect(counted).toEqual(listTables(doc).flatMap((table) => listFields(doc, table.id, { includeHidden: true }).map((field) => [field.name, lossOf(doc, { field: field.id }).values])))
    // The comparison is only worth making while some fields are filled and some are not.
    expect(counted.filter(([, count]) => count === 0).length).toBeGreaterThan(0)
    expect(counted.filter(([, count]) => count !== 0).length).toBeGreaterThan(4)
    expect(reading.filled('nothing')).toBe(0)
  })
})

describe('a reading and the channel under it', () => {
  /** A channel that counts what is asked of it. */
  function counted(doc: Y.Doc): { data: Channel; asked: { structure: number; read: string[] } } {
    const under = channelOf(doc)
    const asked = { structure: 0, read: [] as string[] }
    return {
      asked,
      data: {
        ...under,
        structure: () => {
          asked.structure += 1
          return under.structure()
        },
        read: (query) => {
          asked.read.push(JSON.stringify(query))
          return under.read(query)
        },
      },
    }
  }

  it('reads the structure once and each table once, and only the tables it is asked about', () => {
    const doc = kitchen()
    const { data, asked } = counted(doc)
    const reading = readingOf(data)
    const orders = tableNamed(doc, 'Orders')
    reading.records(orders)
    reading.records(orders)
    reading.fields(orders)
    reading.record(reading.records(orders)[0]!.id)
    reading.unfit(fieldNamed(doc, orders, 'Wrong kind'))
    reading.structure()
    expect(asked).toEqual({ structure: 1, read: [JSON.stringify({ table: orders })] })
  })

  it('finds a record of a table it has not read yet', () => {
    const doc = kitchen()
    const { data, asked } = counted(doc)
    const diner = listRecords(doc, inTable(tableNamed(doc, 'Restaurants')))[0]!
    expect(readingOf(data).record(diner.id)?.values).toEqual(diner.values)
    expect(asked.read).toHaveLength(1)
  })

  it('reads each table once for the conflicts in every table, however often they are asked for, and shares what it read with the records', () => {
    const doc = kitchen()
    const { data, asked } = counted(doc)
    const reading = readingOf(data)
    const orders = tableNamed(doc, 'Orders')
    reading.records(orders)
    reading.conflicts()
    reading.conflicts()
    reading.placeConflicts()
    reading.blocks()
    reading.lacking('nothing')
    expect(asked.structure).toBe(1)
    expect([...asked.read].sort()).toEqual(listTables(doc).map((table) => JSON.stringify({ table: table.id })).sort())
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

/** The kitchen with blocks: one opening a table that opens a record page, a page laid out by blocks within, and one wired to a table that is gone. */
function laidOut(): Y.Doc {
  const doc = kitchen()
  const places = tableNamed(doc, 'Restaurants')
  const orders = tableNamed(doc, 'Orders')
  applyChanges(doc, [
    { op: 'add_block', block: { kind: 'record', name: 'Restaurant', of: places }, id: 'page' },
    { op: 'add_block', block: { kind: 'stack', name: 'Home' }, id: 'home' },
    { op: 'add_block', block: { kind: 'table', of: places, fields: 'all', opens: 'page' }, in: 'home', id: 'all-places' },
    { op: 'add_block', block: { kind: 'text' }, in: 'home', index: 0, id: 'words' },
    { op: 'add_block', block: { kind: 'list', name: 'Second', of: orders, fields: 'all' }, id: 'second' },
    { op: 'add_block', block: { kind: 'record', name: 'Restaurant', of: places }, id: 'place' },
    { op: 'add_block', block: { kind: 'field', field: fieldNamed(doc, places, 'Name') }, in: 'place', id: 'its-name' },
    { op: 'add_block', block: { kind: 'columns' }, in: 'place', id: 'beside' },
    { op: 'add_block', block: { kind: 'table', of: orders, fields: 'all', through: fieldNamed(doc, orders, 'Restaurant') }, in: 'beside', id: 'its-orders' },
    { op: 'add_block', block: { kind: 'code', uses: { places: { table: places } } }, in: 'beside', id: 'coded' },
  ])
  addBlock(doc, { kind: 'list', of: 'gone', fields: 'all' }, { unwired: true, id: 'unwired' })
  return doc
}

describe('what a view reads of the blocks through the channel', () => {
  it('holds every block as storage does, each where it stands and in the same order', () => {
    const doc = laidOut()
    const reading = readingOf(channelOf(doc))
    const byId = (blocks: { id: string }[]) => [...blocks].sort((a, b) => (a.id < b.id ? -1 : 1))
    expect(listBlocks(doc).length).toBeGreaterThanOrEqual(10)
    expect(byId(unordered(reading.blocks()))).toEqual(byId(unordered(listBlocks(doc))))
    for (const block of listBlocks(doc)) expect(unordered([reading.block(block.id)!])).toEqual(unordered([getBlock(doc, block.id)!]))
    for (const holder of [null, ...listBlocks(doc).map((block) => block.id)]) expect(source.blocksIn(reading, holder).map((block) => block.id)).toEqual(blocksIn(doc, holder).map((block) => block.id))
    expect(reading.block('nothing')).toBeNull()
  })

  it('works out where blocks stand and what they could be as storage does', () => {
    const doc = laidOut()
    const reading = readingOf(channelOf(doc))
    const ids = (blocks: { id: string }[]) => blocks.map((block) => block.id)
    expect(ids(source.openingBlocks(reading))).toEqual(ids(openingBlocks(doc)))
    expect(source.openingOn(reading, 'second')?.id).toBe(openingOn(doc, 'second')?.id)
    expect(ids(source.blocksTopToBottom(reading))).toEqual(ids(blocksTopToBottom(doc)))
    expect(source.recordBlockOf(reading, tableNamed(doc, 'Restaurants'))?.id).toBe(recordBlockOf(doc, tableNamed(doc, 'Restaurants'))?.id)
    for (const holder of [null, ...listBlocks(doc).map((block) => block.id)]) {
      expect(source.handedIn(reading, holder)).toBe(handedIn(doc, holder))
      expect(source.offers(reading, holder)).toEqual(offers(doc, holder))
    }
    for (const block of listBlocks(doc)) {
      const { id, in: _in, order: _order, ...config } = block
      expect(source.lacks(reading, config)).toEqual(lacks(doc, config))
      expect(source.fitsIn(reading, config, null)).toBe(fitsIn(doc, config, null))
      expect(ids(source.holdersFor(reading, id))).toEqual(ids(holdersFor(doc, id)))
      expect(ids(source.opensTargets(reading, id))).toEqual(ids(opensTargets(doc, id)))
      expect(source.throughFields(reading, id)).toEqual(throughFields(doc, id))
      expect(source.countInside(reading, id)).toBe(countInside(doc, id))
    }
    expect(source.rewiring(reading, 'second', tableNamed(doc, 'Restaurants'))).toEqual(rewiring(doc, 'second', tableNamed(doc, 'Restaurants')))
    // The fixture is only worth comparing while it offers blocks narrowed to a record, and one row opens another block.
    expect(source.offers(reading, 'beside').some((offer) => 'through' in offer.block)).toBe(true)
    expect(ids(source.opensTargets(reading, 'all-places'))).toEqual(['page', 'place'])
  })

  it('says what a block lacks, in words, as storage does', () => {
    const doc = laidOut()
    const reading = readingOf(channelOf(doc))
    for (const block of listBlocks(doc)) expect(reading.lacking(block.id)).toEqual(lackingOf(doc, block.id))
    expect(reading.lacking('unwired')).toEqual(['a table that is gone'])
    expect(reading.lacking('nothing')).toEqual([])
  })
})

describe('what a view reads of the conflicts through the channel', () => {
  it('holds every value in conflict in every table, and all names, configuration and places in conflict, as storage does', () => {
    const doc = laidOut()
    const places = tableNamed(doc, 'Restaurants')
    const diner = listRecords(doc, inTable(places))[0]!
    addConflict(doc, diner.id, fieldNamed(doc, places, 'Notes'), [{ value: 'Open late', by: 'Ana' }, { value: 'Shut', by: 'unknown' }])
    addPlaceConflict(doc, { map: 'fields', id: fieldNamed(doc, places, 'Notes'), key: 'name' }, [{ value: 'Remarks', by: 'Ben' }])
    const reading = readingOf(channelOf(doc))
    const cells = (found: { record: RecordItem; field: { id: string }; candidates: unknown[] }[]) => found.map(({ record, field, candidates }) => ({ record: record.id, field: field.id, candidates })).sort((a, b) => (a.record + a.field < b.record + b.field ? -1 : 1))
    expect(cells(reading.conflicts())).toEqual(cells(listConflicts(doc)))
    expect(reading.conflicts()).toHaveLength(2)
    for (const { record, field } of reading.conflicts()) expect(comparable(doc, record)).toEqual(comparable(doc, getRecord(doc, record.id)!))
    expect(reading.conflicts()[0]!.field).toBe(reading.field(reading.conflicts()[0]!.field.id))
    expect(reading.placeConflicts()).toEqual(listPlaceConflicts(doc))
    expect(reading.placeConflicts()).toHaveLength(1)
  })

  it('holds configuration in conflict as storage does: unset, listed as unsettled on its field or table, and with no standing value', () => {
    const doc = kitchen()
    const places = tableNamed(doc, 'Restaurants')
    const orders = tableNamed(doc, 'Orders')
    const two = (a: unknown, b: unknown) => [{ value: a, by: 'Ana' }, { value: b, by: 'Ben' }]
    const [name, count, dish, menu, restaurant] = [fieldNamed(doc, places, 'Name'), fieldNamed(doc, places, 'Orders so far'), fieldNamed(doc, orders, 'Dish'), fieldNamed(doc, orders, 'Menu'), fieldNamed(doc, orders, 'Restaurant')]
    addPlaceConflict(doc, { map: 'fields', id: name, key: 'required' }, two(false, true))
    addPlaceConflict(doc, { map: 'fields', id: name, key: 'unique' }, two(false, true))
    addPlaceConflict(doc, { map: 'fields', id: name, key: 'description' }, two('A', 'What it is called'))
    addPlaceConflict(doc, { map: 'fields', id: dish, key: 'default' }, two('Nothing', 'Something'))
    addPlaceConflict(doc, { map: 'fields', id: dish, key: 'limits' }, two(JSON.stringify({ maxLength: 9 }), JSON.stringify({ maxLength: 40 })))
    addPlaceConflict(doc, { map: 'fields', id: menu, key: 'hidden' }, two(false, true))
    addPlaceConflict(doc, { map: 'fields', id: restaurant, key: 'owned' }, two(null, true))
    addPlaceConflict(doc, { map: 'fields', id: count, key: 'over' }, two(fieldNamed(doc, orders, 'Also from'), restaurant))
    addPlaceConflict(doc, { map: 'tables', id: places, key: 'nameBy' }, two(fieldNamed(doc, places, 'Notes'), name))
    const reading = readingOf(channelOf(doc))
    expect(unordered(reading.tables())).toEqual(unordered(listTables(doc)))
    expect(reading.tables().find((table) => table.id === places)!.unsettled).toEqual(['nameBy'])
    for (const table of listTables(doc)) expect(unordered(reading.fields(table.id, { includeHidden: true }))).toEqual(unordered(listFields(doc, table.id, { includeHidden: true })))
    expect(reading.field(name)!.unsettled).toEqual(['required', 'unique', 'description'])
    expect(reading.field(name)).toMatchObject({ required: false, unique: false, description: '' })
    expect(reading.field(menu)).toMatchObject({ hidden: false, unsettled: ['hidden'] })
    expect(reading.fields(orders).map((field) => field.id)).toContain(menu)
    expect(reading.nameField(places)).toBe(UNSETTLED)
    for (const record of reading.records(places)) {
      expect(reading.title(record)).toBe('Unsettled')
      expect(record.unsettled).toContain(count)
    }
    expect(reading.placeConflicts()).toEqual(listPlaceConflicts(doc))
    expect(reading.placeConflicts().filter((each) => 'standing' in each)).toEqual([])
  })

  it('holds none where there is none', () => {
    const reading = readingOf(channelOf(new Y.Doc()))
    expect(reading.conflicts()).toEqual([])
    expect(reading.placeConflicts()).toEqual([])
  })

  it.todo('holds a value in conflict on a record outside any table, which a document nobody has given a structure can hold')

  it('holds what is unsettled as storage does: the fields, a calculation worked out from a conflict, and a name', () => {
    const doc = kitchen()
    const places = tableNamed(doc, 'Restaurants')
    const orders = tableNamed(doc, 'Orders')
    const [diner, cafe] = listRecords(doc, inTable(places))
    const plain = listRecords(doc, inTable(orders))[1]!
    addConflict(doc, diner!.id, fieldNamed(doc, places, 'Name'), [{ value: 'Dinah', by: 'Ana' }])
    addConflict(doc, plain.id, fieldNamed(doc, orders, 'Restaurant'), [{ value: cafe!.id, by: 'Ben' }])
    const reading = readingOf(channelOf(doc))
    const count = fieldNamed(doc, places, 'Orders so far')
    for (const record of [diner!, cafe!]) {
      const read = reading.record(record.id)!
      expect(read.unsettled).toEqual(getRecord(doc, record.id)!.unsettled)
      expect(read.unsettled).toContain(count)
      expect(read.values).not.toHaveProperty(count)
      expect(reading.name(read)).toEqual(recordName(doc, getRecord(doc, record.id)!))
    }
    expect(reading.name(reading.record(diner!.id)!)).toBe(UNSETTLED)
    expect(reading.title(reading.record(diner!.id)!)).toBe(recordTitle(doc, getRecord(doc, diner!.id)!))
  })

  it('offers none of the candidates of a text in conflict among the names already typed', () => {
    const doc = kitchen()
    const places = tableNamed(doc, 'Restaurants')
    const notes = fieldNamed(doc, places, 'Notes')
    const diner = listRecords(doc, inTable(places))[0]!
    addConflict(doc, diner.id, notes, [{ value: 'Shut', by: 'Ana' }])
    const reading = readingOf(channelOf(doc))
    expect(reading.typed(notes)).toEqual(['open late'])
    expect(reading.typed(notes)).toEqual(valuesOf(doc, notes))
  })

  it('reads through the channel what a block could not place, as an agent reads it', () => {
    const doc = kitchen()
    const orders = tableNamed(doc, 'Orders')
    const argued = fieldNamed(doc, orders, 'Argued')
    applyChanges(doc, [{ op: 'add_block', id: 'by-argued', block: { kind: 'table', of: orders, fields: 'all', sort: [{ field: argued, descending: false }] } }])
    const read = channelOf(doc).readBlock('by-argued')
    expect(read.unplaced.map((record) => record.id)).toEqual([listRecords(doc, inTable(orders))[0]!.id])
    expect(read.records).toEqual(channelOf(doc).read({ block: 'by-argued' }))
  })
})
