import { describe, expect, it } from 'vitest'
import { aggregate, aggregateOver, arrange, counted, filtered, grouped, matches, nested, sorted, sorter, total, type BlockField, type BlockRecord } from './arrange'
import { UNSETTLED } from './unsettled'

const fields: BlockField[] = [
  { id: 'title', kind: 'text' },
  { id: 'cost', kind: 'number' },
  { id: 'done', kind: 'checkbox' },
  { id: 'status', kind: 'choice' },
  { id: 'due', kind: 'date' },
]

let next = 0
const record = (values: BlockRecord['values'], under: string | null = null, id = `r${(next += 1)}`): BlockRecord => ({
  id,
  order: String(next).padStart(3, '0'),
  under,
  values,
})

const ids = (records: BlockRecord[]) => records.map((each) => each.id)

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
    expect(ids(shown.placed)).toEqual([top.id, middle.id, match.id])
  })

  it('tests one level of a table on its own: a record there that fails is not kept for what is under it', () => {
    const top = record({ title: 'Trip' })
    const match = record({ title: 'Flights' }, top.id)
    const other = record({ title: 'Hotel' }, top.id)
    const flights = [{ field: 'title', test: 'contains' as const, value: 'flight' }]
    expect(ids(filtered([top], flights, fields).placed)).toEqual([])
    expect(ids(filtered([match, other], flights, fields).placed)).toEqual([match.id])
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
    expect(groups.groups.map((group) => [group.value, ids(group.records)])).toEqual([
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
    expect(nested([a, b, c, d, e], ['status', 'title'], { status: ['open', 'done'] }).nests.map((group) => [group.values, ids(group.records)])).toEqual([
      [['open', 'Alex'], [c.id]],
      [['open', 'Sam'], [a.id, d.id]],
      [['open', null], [e.id]],
      [['done', 'Sam'], [b.id]],
    ])
    expect(nested([a, b], [])).toEqual({ nests: [{ values: [], records: [a, b] }], unplaced: [] })
  })
})

describe('what a block shows of each record', () => {
  it('adds up a field over the records given, skipping those without a number', () => {
    const record = (id: string, amount?: number | string): BlockRecord => ({ id, order: id, under: null, values: amount === undefined ? {} : { amount } })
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

// A record whose value in each field named is in conflict between the candidates given, as a read answers it: in none of its values.
const disputed = (values: BlockRecord['values'], conflicts: Record<string, BlockRecord['values'][string][]>, under: string | null = null): BlockRecord => ({
  ...record(values, under),
  conflicts: Object.fromEntries(Object.entries(conflicts).map(([field, candidates]) => [field, candidates.map((value) => ({ value }))])),
  unsettled: Object.keys(conflicts),
})

describe('a value in conflict, read by a block', () => {
  it('passes a filter that every candidate passes, fails one that none does, and is unsettled where they disagree', () => {
    const both = disputed({}, { cost: [5, 8] })
    expect(matches(both, [{ field: 'cost', test: 'above', value: 1 }], fields)).toBe(true)
    expect(matches(both, [{ field: 'cost', test: 'above', value: 10 }], fields)).toBe(false)
    expect(matches(both, [{ field: 'cost', test: 'above', value: 6 }], fields)).toBe(UNSETTLED)
  })

  it('tries a clearing as a candidate like any other', () => {
    const cleared = disputed({}, { title: ['Flights', null] })
    expect(matches(cleared, [{ field: 'title', test: 'empty' }], fields)).toBe(UNSETTLED)
    expect(matches(cleared, [{ field: 'title', test: 'contains', value: 'hotel' }], fields)).toBe(false)
  })

  it('fails a record that any filter fails, and is otherwise unsettled where any filter is', () => {
    const item = disputed({ title: 'Flights' }, { cost: [5, 8] })
    const unsure = { field: 'cost', test: 'above' as const, value: 6 }
    expect(matches(item, [unsure, { field: 'title', test: 'contains', value: 'hotel' }], fields)).toBe(false)
    expect(matches(item, [unsure, { field: 'title', test: 'contains', value: 'flight' }], fields)).toBe(UNSETTLED)
  })

  it('leaves a filter on another field as settled as ever', () => {
    const item = disputed({ title: 'Flights' }, { cost: [5, 8] })
    expect(matches(item, [{ field: 'title', test: 'contains', value: 'flight' }], fields)).toBe(true)
  })

  it('is unsettled for any filter on a value that is unsettled with no candidates known, as one worked out from a conflict', () => {
    const item: BlockRecord = { ...record({}), unsettled: ['cost'] }
    expect(matches(item, [{ field: 'cost', test: 'empty' }], fields)).toBe(UNSETTLED)
  })

  it('sets apart the records whose filters are unsettled, unless they are shown above a match', () => {
    const unsure = disputed({}, { cost: [5, 8] })
    const above = disputed({}, { cost: [5, 8] })
    const match = record({ cost: 9 }, above.id)
    const out = record({ cost: 1 })
    const shown = filtered([unsure, above, match, out], [{ field: 'cost', test: 'above', value: 6 }], fields)
    expect(ids(shown.placed)).toEqual([above.id, match.id])
    expect(ids(shown.unplaced)).toEqual([unsure.id])
  })

  it('sorts apart the records whose value in a field sorted by is unsettled, neither first nor last among the rest', () => {
    const a = record({ cost: 3 })
    const unsure = disputed({}, { cost: [1, 9] })
    const b = record({ cost: 1 })
    const empty = record({})
    const order = sorted([a, unsure, b, empty], [{ field: 'cost', descending: false }])
    expect(ids(order.placed)).toEqual([b.id, a.id, empty.id])
    expect(ids(order.unplaced)).toEqual([unsure.id])
    expect(ids(sorted([a, unsure], [{ field: 'title', descending: false }]).placed)).toEqual([a.id, unsure.id])
  })

  it('gathers a record whose value is unsettled into no group, the empty one included, with what is under it', () => {
    const open = record({ status: 'open' })
    const unsure = disputed({}, { status: ['open', 'done'] })
    const child = record({ status: 'open' }, unsure.id)
    const none = record({})
    const { groups, unplaced } = grouped([open, unsure, child, none], 'status', ['open', 'done'])
    expect(groups.map((group) => [group.value, ids(group.records)])).toEqual([
      ['open', [open.id]],
      [null, [none.id]],
    ])
    expect(ids(unplaced)).toEqual([unsure.id, child.id])
  })

  it('sets apart a record whose value in any field it is gathered by is unsettled', () => {
    const a = record({ status: 'open', title: 'Sam' })
    const deep = disputed({ status: 'open' }, { title: ['Sam', 'Alex'] })
    const { nests, unplaced } = nested([a, deep], ['status', 'title'], { status: ['open', 'done'] })
    expect(nests.map((group) => [group.values, ids(group.records)])).toEqual([[['open', 'Sam'], [a.id]]])
    expect(ids(unplaced)).toEqual([deep.id])
  })

  it('answers a total unsettled where the field is unsettled on any record it covers, and a number where it is not', () => {
    const rows = [record({ cost: 2 }), disputed({}, { cost: [5, 8] })]
    for (const kind of ['sum', 'count', 'average', 'min', 'max'] as const) expect(aggregate(rows, 'cost', kind)).toBe(UNSETTLED)
    expect(total(rows, 'cost')).toBe(UNSETTLED)
    expect(aggregate(rows, 'title', 'count')).toBe(0)
    expect(aggregate([rows[0]!], 'cost', 'sum')).toBe(2)
  })

  it('answers a total over what filters let through unsettled while whether a record passes them is', () => {
    const rows = [record({ cost: 2 }), disputed({ title: 'x' }, { cost: [5, 8] })]
    const shown = filtered(rows, [{ field: 'cost', test: 'above', value: 6 }], fields)
    expect(aggregateOver(shown, 'title', 'count')).toBe(UNSETTLED)
    expect(aggregateOver(filtered(rows, [{ field: 'cost', test: 'above', value: 10 }], fields), 'cost', 'sum')).toBe(0)
  })
})

describe('what a block places, and what it sets apart', () => {
  const placing = (records: BlockRecord[], how: Omit<Parameters<typeof arrange<BlockRecord>>[1], 'fields'>) => {
    const { placed, unplaced, doubtful } = arrange(records, { fields, ...how })
    return { placed: ids(placed), unplaced: ids(unplaced), doubtful: ids(doubtful) }
  }
  const cheap = [{ field: 'cost', test: 'below' as const, value: 10 }]

  it('sets apart a record whose candidates disagree about its filters, and places or leaves out one whose candidates agree', () => {
    const unsure = disputed({}, { cost: [4, 50] })
    const passes = disputed({}, { cost: [4, 5] })
    const fails = disputed({}, { cost: [40, 50] })
    const plain = record({ cost: 1 })
    expect(placing([unsure, passes, fails, plain], { filters: cheap })).toEqual({ placed: [passes.id, plain.id], unplaced: [unsure.id], doubtful: [unsure.id] })
  })

  it('sets apart a record whose value in a field it sorts by is unsettled, which may still count', () => {
    const unsure = disputed({}, { cost: [4, 5] })
    const plain = record({ cost: 1 })
    expect(placing([unsure, plain], { filters: cheap, sort: [{ field: 'cost', descending: false }] })).toEqual({ placed: [plain.id], unplaced: [unsure.id], doubtful: [] })
  })

  it('sets apart a record whose value in a field it gathers by is unsettled', () => {
    const unsure = disputed({}, { status: ['open', 'done'] })
    const plain = record({ status: 'open' })
    expect(placing([plain, unsure], { groupBy: ['status'] })).toEqual({ placed: [plain.id], unplaced: [unsure.id], doubtful: [] })
  })

  it('sets apart a record whose reference it nests by is unsettled, with what stands under it', () => {
    const top = record({}, null, 'top')
    const unsure = { ...disputed({}, { parent: ['top', null] }), under: null }
    const child = record({}, unsure.id)
    const grandchild = record({}, child.id)
    expect(placing([top, unsure, child, grandchild], { nestBy: 'parent' })).toEqual({ placed: [top.id], unplaced: [unsure.id, child.id, grandchild.id], doubtful: [unsure.id] })
  })

  it('sets apart a record that could point at what the block is handed, and leaves out one that cannot', () => {
    const could = record({ title: 'could' })
    const does = record({ title: 'does' })
    const not = record({ title: 'not' })
    const through = (each: BlockRecord) => (each === could ? UNSETTLED : each === does)
    expect(placing([could, does, not], { through })).toEqual({ placed: [does.id], unplaced: [could.id], doubtful: [could.id] })
    // One that could point there and fails its filters whichever value stands is not shown at all.
    expect(placing([{ ...could, values: { cost: 50 } }], { through: () => UNSETTLED, filters: cheap })).toEqual({ placed: [], unplaced: [], doubtful: [] })
  })

  it('sets apart a record whose schedule is unsettled, for an upcoming block', () => {
    const unsure = disputed({}, { due: ['2026-01-01', null] })
    const plain = record({ due: '2026-02-01' })
    expect(placing([unsure, plain], { schedule: 'due' })).toEqual({ placed: [plain.id], unplaced: [unsure.id], doubtful: [] })
  })

  it('sets a record apart once, whatever about it is unsettled, in the order given', () => {
    const first = disputed({}, { cost: [4, 50], status: ['open', 'done'] })
    const plain = record({ cost: 1, status: 'open' })
    const last = disputed({ cost: 2 }, { status: ['open', 'done'] })
    const how = { filters: cheap, sort: [{ field: 'status', descending: false }], groupBy: ['status'] }
    expect(placing([first, plain, last], how)).toEqual({ placed: [plain.id], unplaced: [first.id, last.id], doubtful: [first.id] })
  })

  it('sets nothing apart where nothing it reads is unsettled', () => {
    const rows = [record({ cost: 1, status: 'open' }), disputed({ cost: 2, status: 'open' }, { title: ['a', 'b'] })]
    expect(placing(rows, { filters: cheap, sort: [{ field: 'cost', descending: true }], groupBy: ['status'] }).unplaced).toEqual([])
  })

  it('works a group out over its placed rows, and the whole over every row that counts, unsettled while one may or may not', () => {
    const unsure = disputed({}, { cost: [4, 50] })
    const unordered = disputed({ cost: 3 }, { status: ['open', 'done'] })
    const plain = record({ cost: 1, status: 'open' })
    const arranged = arrange([unsure, unordered, plain], { fields, filters: cheap, groupBy: ['status'] })
    expect(aggregate(arranged.placed, 'cost', 'sum')).toBe(1)
    expect(aggregateOver(counted(arranged), 'cost', 'sum')).toBe(UNSETTLED)
    const settled = arrange([unordered, plain], { fields, filters: cheap, groupBy: ['status'] })
    expect(aggregateOver(counted(settled), 'cost', 'sum')).toBe(4)
    expect(aggregateOver(counted(settled), 'status', 'count')).toBe(UNSETTLED)
  })
})
