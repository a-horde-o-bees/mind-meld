import { describe, expect, it } from 'vitest'
import { fieldsNamedBy, parseBlock, settle } from './block'

describe('a block read from storage', () => {
  it('reads each kind back with what it is wired to and how it is set up', () => {
    const blocks = [
      { kind: 'table', name: 'Restaurants', of: 'restaurants', fields: 'all', search: true, opens: 'restaurant', sort: [{ field: 'name', descending: false }], nestBy: 'part', children: 'Contents', aggregates: [{ field: 'cost', kind: 'sum' }] },
      { kind: 'list', name: 'By person', of: 'orders', through: 'restaurant', fields: ['who', 'what'], groupBy: ['who'], emptyGroups: true, filters: [{ field: 'active', test: 'filled' }], tick: 'active', numbering: [{ style: '1', joined: true }], readOnly: true },
      { kind: 'record', name: 'Restaurant', of: 'restaurants' },
      { kind: 'field', name: '', field: 'name', readOnly: true },
      { kind: 'text', name: 'Intro', editable: true, plain: true },
      { kind: 'stack', name: 'Page', heading: 'This week' },
      { kind: 'tabs', name: 'Tabs', filters: [{ field: 'active', test: 'filled' }] },
    ]
    for (const block of blocks) expect(parseBlock(block)).toEqual(block)
  })

  it('is nothing without a kind it knows or without what its kind is wired to', () => {
    expect(parseBlock({ kind: 'chart' })).toBeNull()
    expect(parseBlock('table')).toBeNull()
    expect(parseBlock({ kind: 'table', fields: 'all' })).toBeNull()
    expect(parseBlock({ kind: 'record' })).toBeNull()
    expect(parseBlock({ kind: 'field' })).toBeNull()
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
