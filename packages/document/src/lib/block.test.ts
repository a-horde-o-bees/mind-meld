import { describe, expect, it } from 'vitest'
import { fieldsNamedBy, parseBlock, renamed, settle, handedOn, refined, rowMatches, rowActions, topOf, wireName, type BlockConfig } from './block'

describe('a block read from storage', () => {
  it('reads each kind back with what it is wired to and how it is set up', () => {
    const blocks = [
      { kind: 'table', name: 'Restaurants', of: 'restaurants', fields: 'all', search: true, opens: 'restaurant', sort: [{ field: 'name', descending: false }], nestBy: 'part', children: 'Contents', aggregates: [{ field: 'cost', kind: 'sum' }] },
      { kind: 'list', name: 'By person', of: 'orders', through: 'restaurant', fields: ['who', 'what'], groupBy: ['who'], emptyGroups: true, filters: [{ field: 'active', test: 'filled' }], tick: 'active', numbering: [{ style: '1', joined: true }], readOnly: true },
      { kind: 'upcoming', name: 'Upcoming', of: 'tasks', field: 'when', through: 'project', days: 14, filters: [{ field: 'active', test: 'filled' }], readOnly: true, opens: 'task' },
      { kind: 'record', name: 'Restaurant', of: 'restaurants' },
      { kind: 'field', name: '', field: 'name', readOnly: true },
      { kind: 'text', name: 'Intro', editable: true, plain: true },
      { kind: 'stack', name: 'Page', heading: 'This week' },
      { kind: 'tabs', name: 'Tabs', filters: [{ field: 'active', test: 'filled' }] },
      { kind: 'columns', name: 'Side by side', heading: 'Today', sort: [{ field: 'name', descending: true }] },
    ]
    for (const block of blocks) expect(parseBlock(block)).toEqual(block)
  })

  it('is nothing without a kind it knows or without what its kind is wired to', () => {
    expect(parseBlock({ kind: 'chart' })).toBeNull()
    expect(parseBlock('table')).toBeNull()
    expect(parseBlock({ kind: 'table', fields: 'all' })).toBeNull()
    expect(parseBlock({ kind: 'record' })).toBeNull()
    expect(parseBlock({ kind: 'field' })).toBeNull()
    expect(parseBlock({ kind: 'upcoming', of: 'tasks' })).toBeNull()
    expect(parseBlock({ kind: 'upcoming', field: 'when' })).toBeNull()
  })

  it('drops what it cannot read and keeps the rest', () => {
    expect(parseBlock({ kind: 'table', of: 't', fields: ['a', 7, 'a', ''], sort: [{ field: 'a' }, 'b'], search: 'yes', aggregates: [{ field: 'a', kind: 'sum' }, { field: 'a', kind: 'sum' }, { field: 'a', kind: 'median' }], tick: 'done' })).toEqual({
      kind: 'table',
      of: 't',
      fields: ['a'],
      sort: [{ field: 'a', descending: false }],
      aggregates: [{ field: 'a', kind: 'sum' }],
    })
  })

  it('reads a coded block with the tables it is wired to, leaving out a name its script could not write', () => {
    expect(
      parseBlock({
        kind: 'code',
        name: 'Spend',
        html: '<svg id="chart"></svg>',
        script: 'render("x")',
        readOnly: true,
        uses: { orders: { table: 't1', fields: { cost: 'f1', 'not a name': 'f2', who: 7 } }, 'two words': { table: 't2' }, places: { fields: { name: 'f3' } }, people: { table: 't3' } },
      }),
    ).toEqual({ kind: 'code', name: 'Spend', html: '<svg id="chart"></svg>', script: 'render("x")', readOnly: true, uses: { orders: { table: 't1', fields: { cost: 'f1' } }, people: { table: 't3' } } })
    // One with nothing in it yet is still a block: it is written after it is placed.
    expect(parseBlock({ kind: 'code', uses: 'orders', html: 7 })).toEqual({ kind: 'code' })
  })

  it('looks ahead a whole number of days, and where the number given is not one, as far as it does unasked', () => {
    const upcoming = { kind: 'upcoming', of: 'tasks', field: 'when' }
    expect(parseBlock({ ...upcoming, days: 7 })).toEqual({ ...upcoming, days: 7 })
    for (const days of [0, -3, 1.5, '7', 100_000]) expect(parseBlock({ ...upcoming, days })).toEqual(upcoming)
  })

  it('names for an upcoming block its schedule field and the fields it narrows by', () => {
    expect(fieldsNamedBy({ kind: 'upcoming', of: 'tasks', field: 'when', through: 'project', filters: [{ field: 'active', test: 'filled' }] })).toEqual(['when', 'project', 'active'])
  })

  it('shows no field until some are named or all are asked for', () => {
    expect(parseBlock({ kind: 'list', of: 't' })).toMatchObject({ fields: [] })
    expect(parseBlock({ kind: 'list', of: 't', fields: 'all' })).toMatchObject({ fields: 'all' })
  })

  it('keeps groups with nothing to show only on a list that groups', () => {
    expect(parseBlock({ kind: 'list', of: 't', emptyGroups: true })).not.toHaveProperty('emptyGroups')
    expect(parseBlock({ kind: 'list', of: 't', groupBy: ['who'], emptyGroups: true })).toMatchObject({ emptyGroups: true })
  })

  it('names every field it refers to', () => {
    expect(fieldsNamedBy(parseBlock({ kind: 'table', of: 't', fields: ['a'], through: 'b', nestBy: 'c', sort: [{ field: 'd' }], filters: [{ field: 'e', test: 'filled' }], groupBy: ['f'], aggregates: [{ field: 'g', kind: 'count' }] })!).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
    expect(fieldsNamedBy(parseBlock({ kind: 'list', of: 't', fields: 'all', tick: 'done' })!)).toEqual(['done'])
    expect(fieldsNamedBy(parseBlock({ kind: 'field', field: 'a' })!)).toEqual(['a'])
    expect(fieldsNamedBy(parseBlock({ kind: 'stack', groupBy: ['a'] })!)).toEqual(['a'])
    expect(fieldsNamedBy(parseBlock({ kind: 'text' })!)).toEqual([])
    expect(fieldsNamedBy(parseBlock({ kind: 'code', uses: { orders: { table: 't', fields: { cost: 'a', who: 'b' } }, places: { table: 'u', fields: { name: 'c' } }, people: { table: 'v' } } })!)).toEqual(['a', 'b', 'c'])
  })
})

describe('where blocks stand', () => {
  const standing = (blocks: Record<string, string | null>, holders: string[]) => Object.fromEntries(settle(Object.entries(blocks).map(([id, within]) => ({ id, in: within })), (id) => holders.includes(id)).map((block) => [block.id, block.in]))

  it('leaves a block in the block that holds it', () => {
    expect(standing({ page: null, tabs: 'page', list: 'tabs' }, ['page', 'tabs'])).toEqual({ page: null, tabs: 'page', list: 'tabs' })
  })

  it('stands a block at the top when its holder is gone or holds nothing', () => {
    expect(standing({ list: 'gone', text: 'table', table: null }, [])).toEqual({ list: null, text: null, table: null })
  })

  it('stands the first by id at the top when blocks were moved into each other', () => {
    expect(standing({ b: 'a', a: 'b', inner: 'a' }, ['a', 'b'])).toEqual({ a: null, b: 'a', inner: 'a' })
  })

  it('changes nothing it was given', () => {
    const given = [{ id: 'a', in: 'gone' }]
    settle(given, () => true)
    expect(given).toEqual([{ id: 'a', in: 'gone' }])
  })
})

describe('a block inside another', () => {
  const outer = { filters: [{ field: 'done', test: 'empty' as const }], sort: [{ field: 'due', descending: false }], groupBy: ['owner'] }
  const all = () => true

  it('starts from what the outer block says and adds its own within it', () => {
    expect(refined(outer, { filters: [{ field: 'title', test: 'contains', value: 'x' }], sort: [{ field: 'title', descending: true }], groupBy: ['status'] }, all)).toEqual({
      filters: [
        { field: 'done', test: 'empty' },
        { field: 'title', test: 'contains', value: 'x' },
      ],
      sort: [
        { field: 'due', descending: false },
        { field: 'title', descending: true },
      ],
      groupBy: ['owner', 'status'],
    })
  })

  it('is ordered and gathered once by a field both name, as the outer block says', () => {
    expect(refined(outer, { sort: [{ field: 'due', descending: true }], groupBy: ['owner'] }, all)).toMatchObject({ sort: [{ field: 'due', descending: false }], groupBy: ['owner'] })
  })

  it('takes nothing said of a field its own records do not carry', () => {
    expect(refined(outer, {}, (field) => field === 'due')).toEqual({ filters: [], sort: [{ field: 'due', descending: false }], groupBy: [] })
  })

  it('is as it says itself when it stands alone, as a block a row opens does', () => {
    expect(refined(undefined, { groupBy: ['status'] }, all)).toEqual({ filters: [], sort: [], groupBy: ['status'] })
  })

  it('hands on to the blocks inside it what it was handed and what it says, whichever fields they carry', () => {
    expect(handedOn(outer, { filters: [{ field: 'kind', test: 'filled' }] })).toMatchObject({ filters: [{ field: 'done', test: 'empty' }, { field: 'kind', test: 'filled' }], groupBy: ['owner'] })
  })
})

describe('searching a list', () => {
  it('keeps the rows that hold every word typed, whatever the case or order', () => {
    expect(rowMatches(['Chick-fil-A', '555 0100'], 'chick')).toBe(true)
    expect(rowMatches(['Chick-fil-A', '555 0100'], '0100 FIL')).toBe(true)
    expect(rowMatches(['Chick-fil-A'], 'zax')).toBe(false)
    expect(rowMatches(['Chick-fil-A'], '  ')).toBe(true)
  })
})

describe('the buttons on a row', () => {
  it('adds a button to open the row where its block says what a row opens, on a list and on a table alike', () => {
    expect(rowActions({ kind: 'list', nests: false })).toEqual([])
    expect(rowActions({ kind: 'list', nests: false, opens: 'page' })).toEqual(['open'])
    expect(rowActions({ kind: 'table', nests: false, opens: 'page' })).toEqual(['open'])
  })

  it('leads from every row of a table that nests to the records under it, with no column needed', () => {
    expect(rowActions({ kind: 'table', nests: true })).toEqual(['under'])
    expect(rowActions({ kind: 'table', nests: true, opens: 'page' })).toEqual(['under', 'open'])
  })

  it('leaves that to the children column where the table has one', () => {
    expect(rowActions({ kind: 'table', nests: true, children: 'Subtasks', opens: 'page' })).toEqual(['open'])
  })

  it('has no such button on a list, which shows everything under a line already', () => {
    expect(rowActions({ kind: 'list', nests: true, opens: 'page' })).toEqual(['open'])
  })
})

describe('the block at the top that a block sits in', () => {
  const blocks = [
    { id: 'page', in: null },
    { id: 'tabs', in: 'page' },
    { id: 'orders', in: 'tabs' },
    { id: 'alone', in: null },
  ]

  it('is the block itself at the top, and otherwise the outermost block around it', () => {
    expect(topOf(blocks, 'alone')).toBe('alone')
    expect(topOf(blocks, 'tabs')).toBe('page')
    expect(topOf(blocks, 'orders')).toBe('page')
  })

  it('stops at a block whose holder is gone, and never walks a circle twice', () => {
    expect(topOf([{ id: 'lost', in: 'nowhere' }], 'lost')).toBe('lost')
    expect(['a', 'b']).toContain(topOf([{ id: 'a', in: 'b' }, { id: 'b', in: 'a' }], 'a'))
  })
})

describe('renaming what a block names', () => {
  const blocks: BlockConfig[] = [
    {
      kind: 'table',
      of: 'orders',
      through: 'at',
      fields: ['who', 'order'],
      nestBy: 'part',
      opens: 'page',
      filters: [{ field: 'active', test: 'is', value: true }],
      sort: [{ field: 'who', descending: true }],
      groupBy: ['who'],
      aggregates: [{ field: 'cost', kind: 'sum' }],
    },
    { kind: 'list', of: 'orders', through: 'at', fields: ['order'], nestBy: 'part', tick: 'active', opens: 'page', filters: [{ field: 'who', test: 'filled' }], sort: [{ field: 'order', descending: false }], groupBy: ['who'] },
    { kind: 'upcoming', of: 'orders', field: 'when', through: 'at', opens: 'page', filters: [{ field: 'active', test: 'is', value: true }] },
    { kind: 'record', of: 'orders', filters: [{ field: 'active', test: 'is', value: true }], sort: [{ field: 'who', descending: false }], groupBy: ['who'] },
    { kind: 'field', field: 'who' },
    { kind: 'text', editable: true },
    { kind: 'stack', heading: 'Both', groupBy: ['who'] },
    { kind: 'code', script: 'render("x")', uses: { orders: { table: 'orders', fields: { cost: 'cost', who: 'who' } }, places: { table: 'places' } } },
  ]
  const prefixed = { table: (id: string) => `t:${id}`, field: (id: string) => `f:${id}`, block: (id: string) => `b:${id}` }

  it('renames every field a block names, whatever it names it for, and its table and the block its rows open', () => {
    for (const block of blocks) {
      const copy = renamed(block, prefixed)!
      expect(fieldsNamedBy(copy)).toEqual(fieldsNamedBy(block).map((id) => `f:${id}`))
      if ('of' in block) expect(copy).toMatchObject({ of: `t:${block.of}` })
      if ('opens' in block) expect(copy).toMatchObject({ opens: `b:${block.opens}` })
    }
    expect(blocks[0]).toMatchObject({ of: 'orders', fields: ['who', 'order'] })
    expect(renamed(blocks[7]!, prefixed)).toEqual({ kind: 'code', script: 'render("x")', uses: { orders: { table: 't:orders', fields: { cost: 'f:cost', who: 'f:who' } }, places: { table: 't:places' } } })
  })

  it('leaves out a name the copy cannot keep where the block stands without it', () => {
    const only = (kept: string[]) => ({ ...prefixed, field: (id: string) => (kept.includes(id) ? id : null), block: () => null })
    expect(renamed(blocks[1]!, only(['order']))).toEqual({ kind: 'list', of: 't:orders', fields: ['order'], sort: [{ field: 'order', descending: false }] })
    expect(renamed(blocks[0]!, { ...prefixed, filter: () => null })).not.toHaveProperty('filters')
    // A coded block keeps the names that are still wired, and stands with none.
    expect(renamed(blocks[7]!, { ...prefixed, table: (id) => (id === 'places' ? null : id), field: (id) => (id === 'who' ? null : id) })).toEqual({ kind: 'code', script: 'render("x")', uses: { orders: { table: 'orders', fields: { cost: 'cost' } } } })
    expect(renamed(blocks[7]!, { ...prefixed, table: () => null })).toEqual({ kind: 'code', script: 'render("x")' })
  })

  it('is nothing for a block left without its table, or a field or upcoming block without its field', () => {
    expect(renamed(blocks[0]!, { ...prefixed, table: () => null })).toBeNull()
    expect(renamed(blocks[4]!, { ...prefixed, field: () => null })).toBeNull()
    expect(renamed(blocks[2]!, { ...prefixed, field: (id) => (id === 'when' ? null : id) })).toBeNull()
    expect(renamed(blocks[5]!, { table: () => null, field: () => null, block: () => null })).toEqual({ kind: 'text', editable: true })
  })
})

describe('what a script calls a table or field', () => {
  it('runs the words of its name together', () => {
    expect(wireName('Food orders')).toBe('foodOrders')
    expect(wireName('Due date (UTC)')).toBe('dueDateUtc')
    expect(wireName('Café')).toBe('cafe')
  })

  it('is always something a script can write after a dot', () => {
    expect(wireName('2024 totals')).toBe('_2024Totals')
    expect(wireName('', [], 'table')).toBe('table')
    expect(wireName('日本語', [], 'field')).toBe('field')
    expect(wireName('x'.repeat(80)).length).toBeLessThanOrEqual(40)
  })

  it('takes a number where the name is taken', () => {
    expect(wireName('Name', ['name'])).toBe('name2')
    expect(wireName('Name', ['name', 'name2'])).toBe('name3')
  })

  it('makes names a coded block keeps', () => {
    for (const name of ['Food orders', '2024 totals', '', 'x'.repeat(80)]) {
      const called = wireName(name, ['it'])
      expect(parseBlock({ kind: 'code', uses: { [called]: { table: 't', fields: { [called]: 'f' } } } })).toEqual({ kind: 'code', uses: { [called]: { table: 't', fields: { [called]: 'f' } } } })
    }
  })
})
