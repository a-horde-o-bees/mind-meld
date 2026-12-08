import { describe, expect, it } from 'vitest'
import { NO_SETTINGS, aggregate, filtered, grouped, matches, nested, parseSettings, sorter, total, type ViewField, type ViewRecord } from './view'

const fields: ViewField[] = [
  { id: 'title', kind: 'text' },
  { id: 'cost', kind: 'number' },
  { id: 'done', kind: 'checkbox' },
  { id: 'status', kind: 'choice' },
  { id: 'due', kind: 'date' },
]

let next = 0
const record = (values: ViewRecord['values'], under: string | null = null, id = `r${(next += 1)}`): ViewRecord => ({
  id,
  order: String(next).padStart(3, '0'),
  under,
  values,
})

const ids = (records: ViewRecord[]) => records.map((each) => each.id)

describe('filters', () => {
  it('tests each kind of value', () => {
    const item = record({ title: 'Book Flights', cost: 120, status: 'open', due: '2026-03-10' })
    const pass = (filter: Parameters<typeof matches>[1][number]) => matches(item, [filter], fields)
    expect(pass({ field: 'title', test: 'contains', value: ' flights ' })).toBe(true)
    expect(pass({ field: 'title', test: 'contains', value: 'hotel' })).toBe(false)
    expect(pass({ field: 'cost', test: 'above', value: 100 })).toBe(true)
    expect(pass({ field: 'cost', test: 'below', value: 100 })).toBe(false)
    expect(pass({ field: 'due', test: 'below', value: '2026-04-01' })).toBe(true)
    expect(pass({ field: 'status', test: 'is', value: 'open' })).toBe(true)
    expect(pass({ field: 'status', test: 'isNot', value: 'open' })).toBe(false)
  })

  it('treats an unticked checkbox and a missing value as empty', () => {
    const item = record({ title: 'x' })
    expect(matches(item, [{ field: 'done', test: 'is', value: false }], fields)).toBe(true)
    expect(matches(item, [{ field: 'done', test: 'is', value: true }], fields)).toBe(false)
    expect(matches(item, [{ field: 'cost', test: 'empty' }], fields)).toBe(true)
    expect(matches(item, [{ field: 'title', test: 'filled' }], fields)).toBe(true)
  })

  it('does not compare a number with a date', () => {
    const item = record({ cost: 5 })
    expect(matches(item, [{ field: 'cost', test: 'below', value: '2026-01-01' }], fields)).toBe(false)
  })

  it('ignores a filter whose field has been deleted', () => {
    const item = record({ title: 'x' })
    expect(matches(item, [{ field: 'gone', test: 'filled' }], fields)).toBe(true)
  })

  it('keeps the records above a match so it stays in its place in the tree', () => {
    const top = record({ title: 'Trip' })
    const middle = record({ title: 'Travel' }, top.id)
    const match = record({ title: 'Flights' }, middle.id)
    const other = record({ title: 'Hotel' }, top.id)
    const unrelated = record({ title: 'Garden' })
    const shown = filtered([top, middle, match, other, unrelated], [{ field: 'title', test: 'contains', value: 'flight' }], fields)
    expect(ids(shown)).toEqual([top.id, middle.id, match.id])
  })
})

describe('sorting', () => {
  it('sorts by several fields, with empty values last in both directions', () => {
    const a = record({ cost: 5, title: 'b' })
    const b = record({ cost: 5, title: 'a' })
    const c = record({ cost: 1 })
    const d = record({ title: 'z' })
    const sort = (descending: boolean) =>
      ids([a, b, c, d].sort(sorter([{ field: 'cost', descending }, { field: 'title', descending: false }])))
    expect(sort(false)).toEqual([c.id, b.id, a.id, d.id])
    expect(sort(true)).toEqual([b.id, a.id, c.id, d.id])
  })

  it('sorts choices in the order the field lists them', () => {
    const done = record({ status: 'done' })
    const open = record({ status: 'open' })
    const doing = record({ status: 'doing' })
    const sorted = [done, open, doing].sort(sorter([{ field: 'status', descending: false }], { status: ['open', 'doing', 'done'] }))
    expect(ids(sorted)).toEqual([open.id, doing.id, done.id])
  })

  it('keeps the hand-set order among equal records', () => {
    const first = record({ cost: 1 })
    const second = record({ cost: 1 })
    expect(ids([second, first].sort(sorter([{ field: 'cost', descending: true }])))).toEqual([first.id, second.id])
  })

  it('sorts text the way people read numbers in it', () => {
    const ten = record({ title: 'Item 10' })
    const two = record({ title: 'item 2' })
    expect(ids([ten, two].sort(sorter([{ field: 'title', descending: false }])))).toEqual([two.id, ten.id])
  })
})

describe('grouping', () => {
  it('gathers top-level records by value and takes what is under them along', () => {
    const open = record({ status: 'open' })
    const child = record({ status: 'done' }, open.id)
    const done = record({ status: 'done' })
    const none = record({})
    const groups = grouped([open, child, done, none], 'status', ['open', 'done'])
    expect(groups.map((group) => [group.value, ids(group.records)])).toEqual([
      ['open', [open.id, child.id]],
      ['done', [done.id]],
      [null, [none.id]],
    ])
  })

  it('gathers within each group by the next field, one entry for each innermost group in the order the groups stand', () => {
    const a = record({ status: 'open', title: 'Sam' })
    const b = record({ status: 'done', title: 'Sam' })
    const c = record({ status: 'open', title: 'Alex' })
    const d = record({ status: 'open', title: 'Sam' })
    const e = record({ status: 'open' })
    expect(nested([a, b, c, d, e], ['status', 'title'], { status: ['open', 'done'] }).map((group) => [group.values, ids(group.records)])).toEqual([
      [['open', 'Alex'], [c.id]],
      [['open', 'Sam'], [a.id, d.id]],
      [['open', null], [e.id]],
      [['done', 'Sam'], [b.id]],
    ])
    expect(nested([a, b], [])).toEqual([{ values: [], records: [a, b] }])
  })
})

describe('stored settings', () => {
  it('reads back what was written', () => {
    const settings = {
      filters: [{ field: 'cost', test: 'above' as const, value: 3 }, { field: 'done', test: 'empty' as const }],
      sorts: [{ field: 'title', descending: true }],
      group: 'status',
      hide: ['notes'],
      totals: ['cost'],
    }
    expect(parseSettings(JSON.stringify(settings))).toEqual(settings)
  })

  it('drops only the pieces it cannot read', () => {
    const text = JSON.stringify({
      filters: [{ field: 'cost', test: 'roughly', value: 3 }, { field: 'title', test: 'contains', value: 'a' }, 'junk'],
      sorts: [{ field: 'title' }, null],
      group: 7,
    })
    expect(parseSettings(text)).toEqual({ ...NO_SETTINGS, filters: [{ field: 'title', test: 'contains', value: 'a' }] })
    expect(parseSettings('not json')).toEqual(NO_SETTINGS)
    expect(parseSettings(undefined)).toEqual(NO_SETTINGS)
  })
})

describe('what a view shows of each record', () => {
  it('reads hidden fields and totals, dropping anything that is not an id', () => {
    const settings = parseSettings(JSON.stringify({ hide: ['a', 'a', 3, null], totals: ['n', {}] }))
    expect(settings.hide).toEqual(['a'])
    expect(settings.totals).toEqual(['n'])
  })

  it('hides and totals nothing in settings saved before either existed', () => {
    expect(parseSettings(JSON.stringify({ filters: [], sorts: [], group: null }))).toEqual(NO_SETTINGS)
  })

  it('adds up a field over the records given, skipping those without a number', () => {
    const record = (id: string, amount?: number | string): ViewRecord => ({ id, order: id, under: null, values: amount === undefined ? {} : { amount } })
    expect(total([record('a', 0.1), record('b', 0.2), record('c'), record('d', 'x')], 'amount')).toBe(0.3)
    expect(total([], 'amount')).toBe(0)
  })
})

describe('a field worked out over records', () => {
  const rows = [3, 1.5, null, 'x', 6].map((cost, at) => ({ id: `r${at}`, order: `a${at}`, under: null, values: { cost } }))

  it('adds, averages and finds the lowest and highest of the numbers alone', () => {
    expect(aggregate(rows, 'cost', 'sum')).toBe(10.5)
    expect(aggregate(rows, 'cost', 'average')).toBe(3.5)
    expect(aggregate(rows, 'cost', 'min')).toBe(1.5)
    expect(aggregate(rows, 'cost', 'max')).toBe(6)
  })

  it('counts the records that hold anything in the field, a number or not', () => {
    expect(aggregate(rows, 'cost', 'count')).toBe(4)
  })

  it('has no average, lowest or highest where no record holds a number, and adds up to nothing', () => {
    const none = rows.filter((row) => typeof row.values.cost !== 'number')
    expect(aggregate(none, 'cost', 'average')).toBeNull()
    expect(aggregate(none, 'cost', 'min')).toBeNull()
    expect(aggregate(none, 'cost', 'max')).toBeNull()
    expect(aggregate(none, 'cost', 'sum')).toBe(0)
    expect(aggregate([], 'cost', 'count')).toBe(0)
  })
})
