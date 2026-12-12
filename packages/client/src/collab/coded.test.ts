import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { channelOf } from '@mind-meld/document/collab/channel'
import { codedChannel, type CodedRecord } from './coded'
import { applyChanges, readRecords, readStructure } from '@mind-meld/document/collab/operations'
import type { Wire } from '@mind-meld/document/lib/block'

const WEEKLY = { start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } }

/** Restaurants and their orders, with a table of people the block below is not wired to. */
function orders() {
  const doc = new Y.Doc()
  const made = applyChanges(doc, [
    { op: 'add_table', name: 'Restaurants', as: 'places' },
    { op: 'add_table', name: 'Orders', as: 'orders' },
    { op: 'add_table', name: 'People', as: 'people' },
    { op: 'add_field', table: '@places', name: 'Name', kind: 'text', as: 'p-name' },
    { op: 'add_field', table: '@orders', name: 'Dish', kind: 'text', as: 'o-dish' },
    { op: 'add_field', table: '@orders', name: 'Cost', kind: 'number', as: 'o-cost' },
    { op: 'add_field', table: '@orders', name: 'Size', kind: 'choice', choices: ['Small', 'Large'], as: 'o-size' },
    { op: 'add_field', table: '@orders', name: 'Again', kind: 'schedule', as: 'o-again' },
    { op: 'add_field', table: '@orders', name: 'Times', kind: 'counter', as: 'o-times' },
    { op: 'add_field', table: '@orders', name: 'Secret', kind: 'text', as: 'o-secret' },
    { op: 'add_field', table: '@orders', name: 'Restaurant', kind: 'reference', target: '@places', owned: true, as: 'o-place' },
    { op: 'add_field', table: '@orders', name: 'Also from', kind: 'reference', target: '@places', several: true, as: 'o-also' },
    { op: 'add_field', table: '@people', name: 'Name', kind: 'text', as: 'h-name' },
    { op: 'add_record', table: '@places', values: { '@p-name': 'Diner' }, as: 'diner' },
    { op: 'add_record', table: '@places', values: { '@p-name': 'Cafe' }, as: 'cafe' },
    { op: 'add_record', table: '@orders', values: { '@o-dish': 'Soup', '@o-cost': 4.5, '@o-secret': 'hidden', '@o-place': '@diner', '@o-again': WEEKLY }, as: 'soup' },
    { op: 'add_record', table: '@people', values: { '@h-name': 'Sam' }, as: 'sam' },
    { op: 'set_outcome', record: '@soup', field: '@o-again', scheduled: '2026-01-05', state: 'done', on: '2026-01-06' },
  ])
  const id = Object.fromEntries(made.map((each) => [each.as!, each.id]))
  const uses: Record<string, Wire> = {
    places: { table: id.places!, fields: { name: id['p-name']! } },
    orders: { table: id.orders!, fields: { dish: id['o-dish']!, cost: id['o-cost']!, size: id['o-size']!, again: id['o-again']!, times: id['o-times']!, at: id['o-place']!, also: id['o-also']! } },
  }
  return { doc, id, uses }
}

describe('what a coded block is told of the document', () => {
  it('names the tables and fields it is wired to as its script calls them, and nothing else', () => {
    const { doc, id, uses } = orders()
    const structure = codedChannel(channelOf(doc), uses, { record: id.diner }).structure()
    expect(Object.keys(structure.tables)).toEqual(['places', 'orders'])
    expect(structure.tables.orders!.name).toBe('Orders')
    expect(Object.keys(structure.tables.orders!.fields)).toEqual(['dish', 'cost', 'size', 'again', 'times', 'at', 'also'])
    expect(structure.tables.orders!.fields.cost).toEqual({ name: 'Cost', kind: 'number' })
    expect(structure.tables.orders!.fields.size!.choices!.map((choice) => choice.name)).toEqual(['Small', 'Large'])
    // A reference says which of the script's own tables it points at.
    expect(structure.tables.orders!.fields.at).toEqual({ name: 'Restaurant', kind: 'reference', target: 'places' })
    expect(structure.tables.orders!.fields.also).toEqual({ name: 'Also from', kind: 'reference', target: 'places', several: true })
    expect(structure.record).toBe(id.diner)
    expect(structure.readOnly).toBe(false)
    expect(JSON.stringify(structure)).not.toContain(id.orders)
    expect(JSON.stringify(structure)).not.toContain('People')
  })

  it('leaves out a table or a field that is gone, so the script finds that name not wired', () => {
    const { doc, id, uses } = orders()
    applyChanges(doc, [{ op: 'delete_field', field: id['o-cost'] }, { op: 'delete_table', table: id.places }], {}, { confirm: true })
    const structure = codedChannel(channelOf(doc), uses).structure()
    expect(Object.keys(structure.tables)).toEqual(['orders'])
    expect(structure.tables.orders!.fields).not.toHaveProperty('cost')
    expect(structure.record).toBeNull()
  })
})

describe('what a coded block reads', () => {
  it('is the records of a table it is wired to, holding only the fields it is wired to, by its own names', () => {
    const { doc, id, uses } = orders()
    const [soup] = codedChannel(channelOf(doc), uses).answer('read', { table: 'orders' }) as CodedRecord[]
    expect(soup).toEqual({ id: id.soup, values: { dish: 'Soup', cost: 4.5, again: WEEKLY, at: id.diner }, due: { again: '2026-01-12' }, outcomes: { again: [{ scheduled: '2026-01-05', state: 'done', on: '2026-01-06' }] } })
    expect(JSON.stringify(soup)).not.toContain('hidden')
  })

  it('is refused for a table it is not wired to, by its id or by any other name', () => {
    const { doc, id, uses } = orders()
    const coded = codedChannel(channelOf(doc), uses)
    expect(() => coded.answer('read', { table: 'people' })).toThrow('"people" is not a table this block is wired to: it is wired to "places", "orders"')
    expect(() => coded.answer('read', { table: id.people })).toThrow('is not a table this block is wired to')
    expect(() => coded.answer('read', { table: id.orders })).toThrow('is not a table this block is wired to')
    expect(() => coded.answer('read', { record: id.sam })).toThrow('is not a table this block is wired to')
    expect(() => coded.answer('read', 'orders')).toThrow('read takes the name of a table')
    expect(() => coded.answer('schema', {})).toThrow('it can ask for nothing else')
  })
})

describe('what a coded block changes', () => {
  it('adds, sets, counts, links and records outcomes in its own names', () => {
    const { doc, id, uses } = orders()
    const coded = codedChannel(channelOf(doc), uses)
    const made = coded.answer('change', [
      { op: 'add_record', table: 'orders', values: { dish: 'Bread', cost: 2 }, as: 'bread' },
      { op: 'set_values', record: '@bread', values: { at: id.cafe } },
      { op: 'count', record: '@bread', field: 'times', by: 2 },
      { op: 'add_link', field: 'also', from: '@bread', to: id.diner },
      { op: 'set_values', record: id.soup, values: { cost: 5 } },
      { op: 'set_outcome', record: id.soup, field: 'again', scheduled: '2026-01-12', state: 'skipped' },
      { op: 'move_record', record: '@bread', index: 0 },
    ]) as { id: string; as?: string }[]
    expect(made).toMatchObject([{ change: 0, as: 'bread' }])
    const [bread, soup] = coded.answer('read', { table: 'orders' }) as CodedRecord[]
    expect(bread).toMatchObject({ id: made[0]!.id, values: { dish: 'Bread', cost: 2, at: id.cafe, times: 2, also: [id.diner] } })
    expect(soup).toMatchObject({ values: { cost: 5 }, outcomes: { again: [{ scheduled: '2026-01-05' }, { scheduled: '2026-01-12', state: 'skipped' }] } })
  })

  it('is refused for a field or a record outside what it is wired to, and nothing of the list is made', () => {
    const { doc, id, uses } = orders()
    const coded = codedChannel(channelOf(doc), uses)
    const before = JSON.stringify(readRecords(doc, { table: id.orders }))
    expect(() => coded.answer('change', [{ op: 'set_values', record: id.soup, values: { cost: 9 } }, { op: 'set_values', record: id.soup, values: { secret: 'x' } }])).toThrow('change 1: "secret" is not a field this block is wired to in the table Orders')
    expect(() => coded.answer('change', [{ op: 'set_values', record: id.soup, values: { [id['o-secret']!]: 'x' } }])).toThrow('is not a field this block is wired to')
    expect(() => coded.answer('change', [{ op: 'set_values', record: id.sam, values: {} }])).toThrow(`change 0: record ${id.sam} is not in a table this block is wired to`)
    expect(() => coded.answer('change', [{ op: 'delete_record', record: id.sam }])).toThrow('is not in a table this block is wired to')
    expect(() => coded.answer('change', [{ op: 'add_record', table: 'people' }])).toThrow('"people" is not a table this block is wired to')
    expect(() => coded.answer('change', [{ op: 'add_record', table: id.people }])).toThrow('is not a table this block is wired to')
    expect(JSON.stringify(readRecords(doc, { table: id.orders }))).toBe(before)
  })

  it('never reaches tables, fields or blocks', () => {
    const { doc, id, uses } = orders()
    const coded = codedChannel(channelOf(doc), uses)
    const before = JSON.stringify(readStructure(doc))
    for (const change of [{ op: 'delete_table', table: id.orders, confirm: true }, { op: 'add_field', table: id.orders, name: 'x', kind: 'text' }, { op: 'add_block', block: { kind: 'text' } }, { op: 'write_text', block: 'x', markdown: 'y' }, { op: 'name_records_by', of: id.orders, field: id['o-dish'] }]) {
      expect(() => coded.answer('change', [change])).toThrow('it changes records and nothing else')
    }
    expect(() => coded.answer('change', [])).toThrow('give at least one change')
    expect(() => coded.answer('change', ['delete everything'])).toThrow('a change is an object with an "op"')
    expect(JSON.stringify(readStructure(doc))).toBe(before)
  })

  it('changes nothing where its block only shows', () => {
    const { doc, id, uses } = orders()
    const coded = codedChannel(channelOf(doc), uses, { readOnly: true })
    expect(coded.structure().readOnly).toBe(true)
    expect(() => coded.answer('change', [{ op: 'set_values', record: id.soup, values: { cost: 9 } }])).toThrow('nothing can be changed from this block here')
    expect((coded.answer('read', { table: 'orders' }) as CodedRecord[])[0]!.values.cost).toBe(4.5)
  })
})

describe('a coded block deleting what users filled in', () => {
  it('is put to the person in front of it, whatever the script says, and goes only when they agree', () => {
    const { doc, id, uses } = orders()
    const asked: string[] = []
    let agree = false
    const coded = codedChannel(channelOf(doc), uses, {
      ask: (question) => {
        asked.push(question)
        return agree
      },
    })
    // The diner has an order that belongs to it, so deleting it takes the order too. A script's own word that it is meant counts for nothing.
    expect(() => coded.answer('change', [{ op: 'delete_record', record: id.diner, confirm: true }])).toThrow('nothing was changed')
    expect(asked).toEqual(['Delete “Diner”? 1 filled-in record that belongs to it, counted at every depth, is deleted too.'])
    expect(coded.answer('read', { table: 'places' })).toHaveLength(2)
    agree = true
    coded.answer('change', [{ op: 'delete_record', record: id.diner }])
    expect(asked).toHaveLength(2)
    expect((coded.answer('read', { table: 'places' }) as CodedRecord[]).map((record) => record.values.name)).toEqual(['Cafe'])
    expect(coded.answer('read', { table: 'orders' })).toEqual([])
  })

  it('asks once for the whole list a script sends, and makes none of it when the person says no', () => {
    const { doc, id, uses } = orders()
    const asked: string[] = []
    const coded = codedChannel(channelOf(doc), uses, { ask: (question) => asked.push(question) < 0 })
    expect(() => coded.answer('change', [{ op: 'set_values', record: id.cafe, values: { name: 'Café' } }, { op: 'delete_record', record: id.diner }])).toThrow('nothing was changed')
    expect(asked).toEqual(['Delete “Diner”? 1 filled-in record that belongs to it, counted at every depth, is deleted too.'])
    expect((coded.answer('read', { table: 'places' }) as CodedRecord[]).map((record) => record.values.name)).toEqual(['Diner', 'Cafe'])
  })

  it('goes unasked where nothing anyone filled in goes with it, and is refused where nobody is there to ask', () => {
    const { doc, id, uses } = orders()
    const asked: string[] = []
    const coded = codedChannel(channelOf(doc), uses, { ask: (question) => asked.push(question) > 0 })
    coded.answer('change', [{ op: 'delete_record', record: id.cafe }])
    expect(asked).toEqual([])
    expect(() => codedChannel(channelOf(doc), uses).answer('change', [{ op: 'delete_record', record: id.diner }])).toThrow('nothing was changed')
    expect(codedChannel(channelOf(doc), uses).answer('read', { table: 'places' })).toHaveLength(1)
  })
})
