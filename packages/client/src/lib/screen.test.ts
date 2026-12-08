import { describe, expect, it } from 'vitest'
import { fieldsUsedBy, parseScreen, rowMatches, screensUsedBy, THIS_RECORD } from './screen'

describe('a screen read from storage', () => {
  it('reads each kind back as it was written', () => {
    const screens = [
      { kind: 'list', name: 'Restaurants', of: 'r', row: [{ field: 'name' }], open: 'restaurant' },
      { kind: 'list', name: 'Active', of: 'o', groupBy: ['who', 'when'], row: [{ field: 'who' }, { collect: 'what', where: { active: true } }], open: 'person' },
      { kind: 'table', name: 'All', of: null, where: { done: false }, columns: ['a', 'b'], groupBy: ['a'], open: 'one' },
      { kind: 'checklist', name: 'Fixed', of: null, readOnly: true, search: true, row: [{ field: 'a' }] },
      { kind: 'checklist', name: 'Orders', of: 'o', tick: 'active', row: [{ field: 'what' }] },
      { kind: 'list', name: 'By name', of: 'r', sort: [{ field: 'name', descending: false }, { field: 'rating', descending: true }], row: [{ field: 'name' }] },
      { kind: 'record', name: 'Restaurant', of: 'r', show: [{ field: 'name' }, { view: 'active', where: { restaurant: THIS_RECORD } }] },
      { kind: 'text', name: 'Text', record: 'body', field: 'p-text', plain: true },
      { kind: 'tabs', name: 'Home', views: ['restaurants', 'all'] },
    ]
    for (const screen of screens) expect(parseScreen(JSON.stringify(screen))).toEqual(screen)
  })

  it('is nothing without a kind it knows, or when it is not JSON', () => {
    expect(parseScreen('{"kind":"kanban"}')).toBeNull()
    expect(parseScreen('not json')).toBeNull()
    expect(parseScreen(7)).toBeNull()
  })

  it('drops what it cannot read and keeps the rest', () => {
    expect(parseScreen({ kind: 'list', of: 'o', row: [{ field: 'a' }, { nonsense: 1 }, 'b', { collect: 'c', where: { x: [1] } }], open: 5, add: 'yes' })).toEqual({
      kind: 'list',
      name: '',
      of: 'o',
      row: [{ field: 'a' }, { collect: 'c' }],
    })
    expect(parseScreen({ kind: 'record', of: 'r', show: [{ view: 'v', where: { f: { this: 'page' }, g: 'x' } }] })).toMatchObject({ show: [{ view: 'v', where: { g: 'x' } }] })
  })

  it('names the screens and fields it refers to', () => {
    const record = parseScreen({ kind: 'record', of: 'r', show: [{ field: 'name' }, { view: 'active', where: { restaurant: THIS_RECORD } }] })!
    expect(screensUsedBy(record)).toEqual(['active'])
    expect(fieldsUsedBy(record)).toEqual(['name', 'restaurant'])
    const list = parseScreen({ kind: 'list', of: 'o', groupBy: 'who', row: [{ field: 'who' }, { collect: 'what', where: { active: true } }], open: 'person' })!
    expect(screensUsedBy(list)).toEqual(['person'])
    expect(fieldsUsedBy(list).sort()).toEqual(['active', 'what', 'who', 'who'])
    expect(screensUsedBy(parseScreen({ kind: 'tabs', views: ['a', 'b'] })!)).toEqual(['a', 'b'])
  })
})

describe('settings a page was stored with before they were reshaped', () => {
  it('reads one field to gather by as the first of several', () => {
    expect(parseScreen({ kind: 'table', of: null, columns: [], groupBy: 'a' })).toMatchObject({ groupBy: ['a'] })
    expect(parseScreen({ kind: 'list', of: null, row: [], groupBy: ['a', 'a', 3, 'b'] })).toMatchObject({ groupBy: ['a', 'b'] })
    expect(parseScreen({ kind: 'table', of: null, columns: [], groupBy: [] })).not.toHaveProperty('groupBy')
  })

  it('lets records be added and changed unless the page is read only, whatever it once said about adding', () => {
    expect(parseScreen({ kind: 'table', of: null, columns: [], add: true })).toEqual({ kind: 'table', name: '', of: null, columns: [] })
    expect(parseScreen({ kind: 'table', of: null, columns: [], readOnly: true })).toMatchObject({ readOnly: true })
    expect(parseScreen({ kind: 'table', of: null, columns: [], readOnly: 'yes' })).not.toHaveProperty('readOnly')
  })
})

describe('searching a list', () => {
  it('keeps the rows that hold every word typed, whatever the case or order', () => {
    expect(rowMatches(['Chick-fil-A', '555 0100'], 'chick')).toBe(true)
    expect(rowMatches(['Chick-fil-A', '555 0100'], '0100 FIL')).toBe(true)
    expect(rowMatches(['Chick-fil-A'], 'zax')).toBe(false)
    expect(rowMatches(['Chick-fil-A'], '  ')).toBe(true)
  })

  it('is kept on a list screen only when switched on', () => {
    expect(parseScreen({ kind: 'list', of: 't', row: [], search: true })).toMatchObject({ search: true })
    expect(parseScreen({ kind: 'list', of: 't', row: [], search: 'yes' })).not.toHaveProperty('search')
  })

  it('keeps a sort it can read and counts its fields among those the screen names', () => {
    const screen = parseScreen({ kind: 'table', name: 'All', of: null, columns: ['a'], sort: [{ field: 'b' }, { descending: true }, 'c'] })!
    expect(screen).toMatchObject({ sort: [{ field: 'b', descending: false }] })
    expect(fieldsUsedBy(screen)).toContain('b')
  })

  it('keeps how a table numbers its rows, and no other kind does', () => {
    const numbering = [{ style: '1', joined: true }]
    expect(parseScreen({ kind: 'table', of: null, columns: [], numbering })).toMatchObject({ numbering })
    expect(parseScreen({ kind: 'table', of: null, columns: [], numbering: 'yes' })).not.toHaveProperty('numbering')
    expect(parseScreen({ kind: 'checklist', of: null, row: [], numbering })).not.toHaveProperty('numbering')
  })
})
