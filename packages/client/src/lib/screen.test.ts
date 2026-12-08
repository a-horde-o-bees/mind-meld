import { describe, expect, it } from 'vitest'
import { fieldsUsedBy, handedOn, parseScreen, refined, rowMatches, screensUsedBy, THIS_RECORD } from './screen'

describe('a screen read from storage', () => {
  it('reads each kind back as it was written', () => {
    const screens = [
      { kind: 'list', name: 'Restaurants', of: 'r', row: [{ field: 'name' }], open: 'restaurant' },
      { kind: 'list', name: 'Active', of: 'o', groupBy: ['who', 'when'], filters: [{ field: 'active', test: 'filled' }], row: [{ field: 'who' }, { field: 'what' }], open: 'person' },
      { kind: 'table', name: 'All', of: null, where: { done: false }, columns: ['a', 'b'], groupBy: ['a'], open: 'one' },
      { kind: 'checklist', name: 'Fixed', of: null, readOnly: true, search: true, row: [{ field: 'a' }] },
      { kind: 'checklist', name: 'Orders', of: 'o', tick: 'active', row: [{ field: 'what' }] },
      { kind: 'list', name: 'By name', of: 'r', sort: [{ field: 'name', descending: false }, { field: 'rating', descending: true }], row: [{ field: 'name' }] },
      { kind: 'record', name: 'Restaurant', of: 'r', show: [{ field: 'name' }, { view: 'active', where: { restaurant: THIS_RECORD } }] },
      { kind: 'text', name: 'Text', record: 'body', field: 'p-text', plain: true },
      { kind: 'tabs', name: 'Home', views: ['restaurants', 'all'] },
      { kind: 'tabs', name: 'Open work', views: ['mine', 'all'], filters: [{ field: 'done', test: 'empty' }], sort: [{ field: 'due', descending: false }], groupBy: ['owner'] },
      { kind: 'record', name: 'Person', of: 'p', show: [{ view: 'tasks' }], filters: [{ field: 'done', test: 'empty' }] },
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
      row: [{ field: 'a' }, { field: 'c' }],
    })
    expect(parseScreen({ kind: 'record', of: 'r', show: [{ view: 'v', where: { f: { this: 'page' }, g: 'x' } }] })).toMatchObject({ show: [{ view: 'v', where: { g: 'x' } }] })
  })

  it('names the screens and fields it refers to', () => {
    const record = parseScreen({ kind: 'record', of: 'r', show: [{ field: 'name' }, { view: 'active', where: { restaurant: THIS_RECORD } }] })!
    expect(screensUsedBy(record)).toEqual(['active'])
    expect(fieldsUsedBy(record)).toEqual(['name', 'restaurant'])
    const list = parseScreen({ kind: 'list', of: 'o', groupBy: 'who', filters: [{ field: 'active', test: 'filled' }], row: [{ field: 'who' }, { field: 'what' }], open: 'person' })!
    expect(screensUsedBy(list)).toEqual(['person'])
    expect(fieldsUsedBy(list).sort()).toEqual(['active', 'what', 'who', 'who'])
    expect(screensUsedBy(parseScreen({ kind: 'tabs', views: ['a', 'b'] })!)).toEqual(['a', 'b'])
    expect(fieldsUsedBy(parseScreen({ kind: 'tabs', views: [], sort: [{ field: 'due' }], groupBy: ['owner'] })!)).toEqual(['due', 'owner'])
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

describe('a row item that once chose which of its group it showed', () => {
  it('is read as the field alone, and what it chose by becomes a filter of the page', () => {
    expect(parseScreen({ kind: 'list', of: 'o', groupBy: ['who'], row: [{ field: 'who' }, { collect: 'what', where: { active: true } }] })).toEqual({
      kind: 'list',
      name: '',
      of: 'o',
      groupBy: ['who'],
      filters: [{ field: 'active', test: 'filled' }],
      emptyGroups: true,
      row: [{ field: 'who' }, { field: 'what' }],
    })
    expect(parseScreen({ kind: 'list', of: 'o', row: [{ collect: 'what', where: { status: 'open', done: false } }] })).toMatchObject({
      filters: [
        { field: 'status', test: 'is', value: 'open' },
        { field: 'done', test: 'empty' },
      ],
    })
  })

  it('adds nothing the page already says, and nothing when it chose from all of them', () => {
    const once = parseScreen({ kind: 'list', of: 'o', filters: [{ field: 'active', test: 'filled' }], row: [{ collect: 'what', where: { active: true } }, { collect: 'note', where: { active: true } }] })
    expect(once).toMatchObject({ filters: [{ field: 'active', test: 'filled' }] })
    expect(fieldsUsedBy(once!).filter((field) => field === 'active')).toHaveLength(1)
    expect(parseScreen({ kind: 'list', of: 'o', row: [{ collect: 'what' }] })).not.toHaveProperty('filters')
  })
})

describe('a grouped list whose filters leave a group nothing to show', () => {
  it('keeps the row of such a group only when it says so', () => {
    expect(parseScreen({ kind: 'list', of: 'o', groupBy: ['who'], row: [], emptyGroups: true })).toMatchObject({ emptyGroups: true })
    expect(parseScreen({ kind: 'list', of: 'o', groupBy: ['who'], row: [] })).not.toHaveProperty('emptyGroups')
    expect(parseScreen({ kind: 'list', of: 'o', groupBy: ['who'], row: [], emptyGroups: 'yes' })).not.toHaveProperty('emptyGroups')
  })

  it('says nothing of it without groups', () => {
    expect(parseScreen({ kind: 'list', of: 'o', row: [], emptyGroups: true })).not.toHaveProperty('emptyGroups')
  })
})

describe('a page placed inside another', () => {
  const outer = { filters: [{ field: 'done', test: 'empty' as const }], sort: [{ field: 'due', descending: false }], groupBy: ['owner'] }
  const all = () => true

  it('starts from what the outer page says and adds its own within it', () => {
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

  it('is ordered and gathered once by a field both name, as the outer page says', () => {
    expect(refined(outer, { sort: [{ field: 'due', descending: true }], groupBy: ['owner'] }, all)).toMatchObject({ sort: [{ field: 'due', descending: false }], groupBy: ['owner'] })
  })

  it('takes nothing said of a field its own records do not carry', () => {
    expect(refined(outer, {}, (field) => field === 'due')).toEqual({ filters: [], sort: [{ field: 'due', descending: false }], groupBy: [] })
  })

  it('is as it says itself when it stands alone, as a page a row opens does', () => {
    expect(refined(undefined, { groupBy: ['status'] }, all)).toEqual({ filters: [], sort: [], groupBy: ['status'] })
  })

  it('hands on to the pages inside it what it was handed and what it says, whichever fields they carry', () => {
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

  it.todo('a table shows one level of what it nests at a time, with a trail to step back up')

  it('keeps the field a list or a table nests by, counts it among the fields named, and no other kind does', () => {
    const table = parseScreen({ kind: 'table', of: 'tasks', columns: ['title'], nestBy: 'part' })!
    expect(table).toMatchObject({ nestBy: 'part' })
    expect(fieldsUsedBy(table)).toContain('part')
    expect(parseScreen({ kind: 'list', of: 'tasks', row: [], nestBy: 'part' })).toMatchObject({ nestBy: 'part' })
    expect(parseScreen({ kind: 'table', of: 'tasks', columns: [], nestBy: true })).not.toHaveProperty('nestBy')
    expect(parseScreen({ kind: 'checklist', of: 'tasks', row: [], nestBy: 'part' })).not.toHaveProperty('nestBy')
    expect(parseScreen({ kind: 'record', of: 'tasks', show: [], nestBy: 'part' })).not.toHaveProperty('nestBy')
  })
})
