import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { THIS_RECORD, parseScreen } from '../lib/screen'
import { addField, addTable, addView, listViews, setFieldListed, setFieldTarget, setTableShown, setViewSettings } from './records'
import { MAIN_LENS, addLens, copyScreen, foldSavedViews, deleteLens, deleteScreen, deriveScreens, getScreen, lensOf, lensOn, listLenses, listPageOf, listScreens, missingScreens, moveLens, moveScreen, readScreens, recordScreenOf, renameLens, setScreen, setStart } from './screens'
import { NESTED } from './nested-shape'
import { TEMPLATES, applyTemplate } from './templates'

const template = (key: string) => TEMPLATES.find((each) => each.key === key)!

describe('a document without screens of its own', () => {
  it('shows its own records as a table of every field that is not hidden', () => {
    const doc = new Y.Doc()
    for (const [id, name, kind] of [['t-title', 'Task', 'text'], ['t-status', 'Status', 'choice'], ['t-assignee', 'Assigned to', 'person'], ['t-when', 'When', 'schedule'], ['t-notes', 'Notes', 'richtext']] as const) addField(doc, { id, name, kind })
    const { start, byId, stored } = readScreens(doc)
    expect(stored).toBe(false)
    expect(start).toBe('v-own')
    const fields = ['t-title', 't-status', 't-assignee', 't-when', 't-notes']
    expect(byId.get('v-own')).toEqual({ kind: 'table', name: 'Records', of: null, columns: fields, open: 'v-own-record' })
    expect(byId.get('v-own-record')).toEqual({ kind: 'record', name: 'One of Records', of: null, show: fields.map((field) => ({ field })) })
  })

  // What a document made before pages showed a list's items said on the list.
  const setLevel = (doc: Y.Doc, list: string, settings: unknown) => doc.getMap('levels').set(list, JSON.stringify(settings))

  it("carries numbering an older document set on a list into the table that shows its items", () => {
    const doc = new Y.Doc()
    applyTemplate(doc, NESTED)
    setLevel(doc, 'r-orders', { layout: 'table', group: null, numbering: [{ style: '1', joined: true }] })
    expect(getScreen(doc, 'v-r-orders')).toMatchObject({ kind: 'table', numbering: [{ style: '1', joined: true }] })
  })

  it("shows a list field's items through the first page stored for that list, and until there is one through a plain page worked out for it", () => {
    const doc = new Y.Doc()
    applyTemplate(doc, NESTED)
    expect(listPageOf(doc, 'o-items')).toBe('v-o-items')
    setScreen(doc, 'ticks', { kind: 'table', name: 'Items', of: 'o-items', columns: ['i-what'], numbering: [{ style: '1' }] })
    expect(listPageOf(doc, 'o-items')).toBe('ticks')
    // A record page of the list's items is not a page that lists them.
    setScreen(doc, 'one', { kind: 'record', name: 'Order', of: 'r-orders', show: [] })
    expect(listPageOf(doc, 'r-orders')).toBe('v-r-orders')
  })

  it('shows the same list a different way in each view that stores a page for it', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, NESTED)
    const second = addLens(doc, 'Kitchen')
    setScreen(doc, 'plain', { kind: 'table', name: 'Items', of: 'o-items', columns: ['i-what'] })
    setScreen(doc, 'ticked', { kind: 'checklist', name: 'Items', of: 'o-items', tick: 'i-active', row: [{ field: 'i-what' }], lens: second })
    expect(listPageOf(doc, 'o-items', second)).toBe('ticked')
    expect(listPageOf(doc, 'o-items', lensOf(doc, 'plain'))).toBe('plain')
  })

  it('shows each table plainly, with the records that point at one listed on its page', () => {
    const doc = new Y.Doc()
    const places = addTable(doc, 'Places', 'places')
    const orders = addTable(doc, 'Orders', 'orders')
    addField(doc, { id: 'p-name', name: 'Name', kind: 'text', parent: places.id })
    addField(doc, { id: 'p-phone', name: 'Phone', kind: 'text', parent: places.id })
    addField(doc, { id: 'o-place', name: 'Place', kind: 'reference', parent: orders.id })
    setFieldTarget(doc, 'o-place', places.id)
    setFieldListed(doc, 'o-place', true)
    addField(doc, { id: 'o-who', name: 'Who', kind: 'text', parent: orders.id })
    addField(doc, { id: 'o-what', name: 'Order', kind: 'text', parent: orders.id })
    addField(doc, { id: 'o-active', name: 'Active', kind: 'checkbox', parent: orders.id })
    setTableShown(doc, orders.id, false)

    const { start, byId } = deriveScreens(doc)
    expect(start).toBe('v-places')
    expect(byId.get('v-places')).toEqual({ kind: 'table', name: 'Places', of: 'places', columns: ['p-name', 'p-phone'], open: 'v-places-record' })
    expect(byId.get('v-places-record')).toMatchObject({ show: [{ field: 'p-name' }, { field: 'p-phone' }, { view: 'v-orders', where: { 'o-place': THIS_RECORD } }] })
    expect(byId.get('v-orders')).toEqual({ kind: 'table', name: 'Orders', of: 'orders', columns: ['o-place', 'o-who', 'o-what', 'o-active'], open: 'v-orders-record' })
  })

  it("turns each layout of a list field into the screens that show its items the same way", () => {
    const doc = new Y.Doc()
    applyTemplate(doc, NESTED)
    expect(getScreen(doc, 'v-r-orders')).toEqual({ kind: 'list', name: 'Orders', of: 'r-orders', row: [{ field: 'o-who' }, { field: 'o-items' }], open: 'v-r-orders-record' })
    expect(getScreen(doc, 'v-o-items')).toEqual({ kind: 'checklist', name: 'Orders', of: 'o-items', tick: 'i-active', row: [{ field: 'i-what' }] })
    setLevel(doc, 'o-items', { layout: 'groups', group: 'i-what' })
    // Every item is named, with no filter to the ticked ones: that would leave out a group with none ticked, and the way to tick one.
    expect(getScreen(doc, 'v-o-items')).toEqual({ kind: 'list', name: 'Orders', of: 'o-items', groupBy: ['i-what'], row: [{ field: 'i-what' }, { field: 'i-what' }], open: 'v-o-items-group' })
  })

  it('opens on tabs when more than one table is given a tab', () => {
    const doc = new Y.Doc()
    addTable(doc, 'One', 'one')
    addTable(doc, 'Two', 'two')
    const { start, byId } = deriveScreens(doc)
    expect(start).toBe('v-tabs')
    expect(byId.get('v-tabs')).toEqual({ kind: 'tabs', name: 'Tabs', views: ['v-one', 'v-two'] })
  })

  it("gives a list field's items screens of their own", () => {
    const doc = new Y.Doc()
    applyTemplate(doc, NESTED)
    expect(getScreen(doc, 'v-r-orders')).toMatchObject({ of: 'r-orders' })
    expect(recordScreenOf(doc, 'r-orders')).toBe('v-r-orders-record')
  })
})

describe('stored screens', () => {
  it('keeps everything else as it was shown when the first one is changed', () => {
    const doc = new Y.Doc()
    addTable(doc, 'One', 'one')
    addTable(doc, 'Two', 'two')
    addField(doc, { id: 'a', name: 'A', kind: 'text', parent: 'one' })
    const before = deriveScreens(doc)
    setScreen(doc, 'v-one', { kind: 'checklist', name: 'One', of: 'one', row: [{ field: 'a' }] })
    const after = readScreens(doc)
    expect(after.stored).toBe(true)
    expect(after.start).toBe('v-tabs')
    expect(after.byId.get('v-two')).toEqual(before.byId.get('v-two'))
    expect(after.byId.get('v-one')).toMatchObject({ kind: 'checklist' })
  })

  it('no longer follow the levels once stored', () => {
    const doc = new Y.Doc()
    addTable(doc, 'One', 'one')
    setStart(doc, 'v-one')
    addTable(doc, 'Two', 'two')
    expect(readScreens(doc).start).toBe('v-one')
    expect(readScreens(doc).byId.has('v-two')).toBe(false)
  })

  it('refuses a field or a table the document does not have', () => {
    const doc = new Y.Doc()
    addTable(doc, 'One', 'one')
    expect(() => setScreen(doc, 'x', { kind: 'table', name: '', of: 'one', columns: ['nope'] })).toThrow('not a field')
    expect(() => setScreen(doc, 'x', { kind: 'table', name: '', of: 'nope', columns: [] })).toThrow('neither a table')
    expect(readScreens(doc).stored).toBe(false)
  })

  it('names the screens that point at one that is gone', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, template('restaurants'))
    expect(missingScreens(doc)).toEqual([])
    deleteScreen(doc, 'orders-for-person')
    expect(missingScreens(doc)).toEqual(['active-orders-by-person → orders-for-person'])
  })

  it('lists them from the start in the order one leads to the next', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, template('restaurants'))
    expect(listScreens(doc).map((each) => each.id)).toEqual(['restaurants', 'restaurant', 'active-orders-by-person', 'orders-for-person'])
  })

  it('merge whole: two people changing one screen at once keep one of the two, never a mix', () => {
    const a = new Y.Doc()
    applyTemplate(a, template('restaurants'))
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    setScreen(a, 'restaurants', { kind: 'list', name: 'A', of: 'f-restaurants', row: [{ field: 'r-name' }, { field: 'r-notes' }] })
    setScreen(b, 'restaurants', { kind: 'table', name: 'B', of: 'f-restaurants', columns: ['r-name'] })
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    expect(getScreen(a, 'restaurants')).toEqual(getScreen(b, 'restaurants'))
    expect(['A', 'B']).toContain(getScreen(a, 'restaurants')!.name)
  })
})

describe('the food orders shape', () => {
  it('opens on restaurants by name, each opening to its active orders by person, each of those to that person\'s checklist', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, template('restaurants'))
    const { start, byId, stored } = readScreens(doc)
    expect(stored).toBe(true)
    expect(start).toBe('restaurants')
    expect(byId.get('restaurants')).toMatchObject({ kind: 'list', row: [{ field: 'r-name' }], open: 'restaurant' })
    expect(byId.get('restaurant')).toMatchObject({ show: [{ field: 'r-name' }, { view: 'active-orders-by-person', where: { 'o-restaurant': THIS_RECORD } }, { field: 'r-contact' }, { field: 'r-notes' }] })
    expect(byId.get('active-orders-by-person')).toMatchObject({ groupBy: ['o-who'], filters: [{ field: 'o-active', test: 'filled' }], emptyGroups: true, row: [{ field: 'o-who' }, { field: 'o-what' }], open: 'orders-for-person' })
    expect(byId.get('orders-for-person')).toMatchObject({ kind: 'checklist', tick: 'o-active', row: [{ field: 'o-what' }] })
  })
})

describe("a document's lenses", () => {
  const tasks = () => {
    const doc = new Y.Doc()
    applyTemplate(doc, template('tasks'))
    return doc
  }

  it('has one that holds every screen until a second is added, stored from the start by a starting shape and not before', () => {
    const doc = tasks()
    expect(listLenses(doc)).toEqual([expect.objectContaining({ id: MAIN_LENS, name: 'Main view', start: 'v-own', stored: true })])
    expect(lensOf(doc, 'v-own-record')).toBe(MAIN_LENS)

    const bare = new Y.Doc()
    addField(bare, { name: 'Name', kind: 'text' })
    expect(listLenses(bare)).toEqual([expect.objectContaining({ id: MAIN_LENS, name: 'Main view', start: 'v-own', stored: false })])
    expect(bare.getMap('lenses').size).toBe(0)
  })

  it('keeps the first as it was when a second is added empty', () => {
    const doc = tasks()
    const second = addLens(doc, 'Mine')
    expect(listLenses(doc).map((lens) => [lens.id, lens.name, lens.start])).toEqual([
      [MAIN_LENS, 'Main view', 'v-own'],
      [second, 'Mine', null],
    ])
    expect(listScreens(doc, MAIN_LENS).map((each) => each.id).sort()).toEqual(['v-own', 'v-own-record'])
    expect(listScreens(doc, second)).toEqual([])
    expect(readScreens(doc).start).toBe('v-own')
  })

  it('copies every screen of the lens a new one is made from, each copy opening the copies', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, template('restaurants'))
    const before = listScreens(doc, MAIN_LENS)
    const second = addLens(doc, 'Copy', MAIN_LENS)
    const copies = listScreens(doc, second)
    expect(copies.map((each) => each.screen.name)).toEqual(before.map((each) => each.screen.name))
    const ids = new Set(copies.map((each) => each.id))
    expect(before.some((each) => ids.has(each.id))).toBe(false)
    for (const { screen } of copies) {
      const used = screen.kind === 'tabs' ? screen.views : screen.kind === 'record' ? screen.show.flatMap((item) => ('view' in item ? [item.view] : [])) : screen.kind === 'list' && screen.open ? [screen.open] : []
      for (const id of used) expect(ids.has(id)).toBe(true)
    }
    expect(ids.has(lensOn(doc, second).start!)).toBe(true)
    expect(missingScreens(doc)).toEqual([])
  })

  it('opens the document on the first lens, whichever that is after a move', () => {
    const doc = tasks()
    const second = addLens(doc, 'Mine', MAIN_LENS)
    moveLens(doc, second, 0)
    expect(listLenses(doc).map((lens) => lens.id)).toEqual([second, MAIN_LENS])
    expect(readScreens(doc).start).toBe(lensOn(doc, second).start)
    expect(lensOf(doc, 'v-own')).toBe(MAIN_LENS)
  })

  it('opens a lens on the screen set as its start, and leaves the other lenses where they opened', () => {
    const doc = tasks()
    const second = addLens(doc, 'Mine', MAIN_LENS)
    const record = listScreens(doc, second).find((each) => each.screen.kind === 'record')!.id
    setStart(doc, record)
    expect(lensOn(doc, second).start).toBe(record)
    expect(lensOn(doc, MAIN_LENS).start).toBe('v-own')
  })

  it('shows the first where the one chosen is gone', () => {
    const doc = tasks()
    const second = addLens(doc, 'Mine')
    expect(lensOn(doc, second).id).toBe(second)
    deleteLens(doc, second)
    expect(lensOn(doc, second).id).toBe(MAIN_LENS)
    expect(lensOn(doc, null).id).toBe(MAIN_LENS)
  })

  it('takes its screens with it when deleted, and the last one cannot be', () => {
    const doc = tasks()
    const second = addLens(doc, 'Mine', MAIN_LENS)
    const copies = listScreens(doc, second).map((each) => each.id)
    deleteLens(doc, second)
    for (const id of copies) expect(getScreen(doc, id)).toBeNull()
    expect(getScreen(doc, 'v-own')).not.toBeNull()
    expect(() => deleteLens(doc, MAIN_LENS)).toThrow(/at least one/)
  })

  it('renames the one a document started with', () => {
    const doc = tasks()
    renameLens(doc, MAIN_LENS, 'Everything')
    expect(listLenses(doc)).toEqual([expect.objectContaining({ id: MAIN_LENS, name: 'Everything', start: 'v-own', stored: true })])
  })

  it('moves a screen to another lens under the same id, and copies one under a new id', () => {
    const doc = tasks()
    const second = addLens(doc, 'Mine')
    moveScreen(doc, 'v-own-record', second)
    expect(lensOf(doc, 'v-own-record')).toBe(second)
    expect(lensOn(doc, second).start).toBe('v-own-record')
    const copy = copyScreen(doc, 'v-own', second)
    expect(copy).not.toBe('v-own')
    expect(lensOf(doc, copy)).toBe(second)
    expect(lensOf(doc, 'v-own')).toBe(MAIN_LENS)
    expect(getScreen(doc, copy)).toMatchObject({ kind: 'table', name: 'Records' })
  })

  it('opens a record on the record screen of the lens on show', () => {
    const doc = tasks()
    const second = addLens(doc, 'Mine', MAIN_LENS)
    const record = listScreens(doc, second).find((each) => each.screen.kind === 'record')!.id
    expect(recordScreenOf(doc, null, second)).toBe(record)
    expect(recordScreenOf(doc, null, MAIN_LENS)).toBe('v-own-record')
  })

  it('refuses a screen that names a lens the document does not have', () => {
    const doc = tasks()
    expect(() => setScreen(doc, 'mine', { kind: 'table', name: 'Mine', of: null, columns: [], lens: 'nowhere' })).toThrow(/no lens/)
  })

  it('made on two devices before either stored the first merge into one first lens and both new ones', () => {
    const a = tasks()
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    const one = addLens(a, 'One')
    const two = addLens(b, 'Two')
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    expect(listLenses(a).map((lens) => lens.id).sort()).toEqual([MAIN_LENS, one, two].sort())
    expect(listLenses(a)[0]!.id).toBe(MAIN_LENS)
    expect(listLenses(b)).toEqual(listLenses(a))
  })
})

describe('a page copied to another lens', () => {
  it('brings every page it opens along, and the copies open each other', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, template('restaurants'))
    const second = addLens(doc, 'Mine')
    const start = readScreens(doc).start!
    const copy = copyScreen(doc, start, second)
    const copies = listScreens(doc, second)
    expect(copies[0]!.id).toBe(copy)
    expect(copies.length).toBe(listScreens(doc, MAIN_LENS).length)
    const ids = new Set(copies.map((each) => each.id))
    for (const { screen } of copies) {
      if (screen.kind === 'list' && screen.open) expect(ids.has(screen.open)).toBe(true)
    }
  })
})

describe('saved filters from before lenses', () => {
  const saved = () => {
    const doc = new Y.Doc()
    applyTemplate(doc, template('tasks'))
    const view = addView(doc, 'Open')
    setViewSettings(doc, view.id, { filters: [{ field: 't-status', test: 'filled' }], sorts: [{ field: 't-title', descending: true }], group: 't-status', hide: ['t-notes'], totals: [] })
    return { doc, view }
  }

  it('each become a lens whose table is narrowed, ordered and gathered as the filters said, and the first lens is as it was', () => {
    const { doc, view } = saved()
    foldSavedViews(doc)
    expect(listViews(doc)).toEqual([])
    expect(listLenses(doc).map((lens) => lens.name)).toEqual(['Main view', 'Open'])
    const lens = listLenses(doc)[1]!
    expect(getScreen(doc, lens.start!)).toMatchObject({
      kind: 'table',
      filters: [{ field: 't-status', test: 'filled' }],
      sort: [{ field: 't-title', descending: true }],
      groupBy: ['t-status'],
      columns: ['t-title', 't-status', 't-assignee', 't-when'],
    })
    expect(lens.start).toBe(`v-own-${view.id}`)
    expect(getScreen(doc, 'v-own')).toEqual({ kind: 'table', name: 'Records', of: null, columns: ['t-title', 't-status', 't-assignee', 't-when', 't-notes'], open: 'v-own-record' })
  })

  it('done on two devices at once leave one lens for each, not two', () => {
    const { doc: a } = saved()
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    foldSavedViews(a)
    foldSavedViews(b)
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    expect(listLenses(a).map((lens) => lens.name)).toEqual(['Main view', 'Open'])
    expect(listLenses(b)).toEqual(listLenses(a))
    expect(listScreens(a, listLenses(a)[1]!.id).length).toBe(2)
    foldSavedViews(a)
    expect(listLenses(a).length).toBe(2)
  })
})

describe('a page with filters', () => {
  it('keeps the tests it can read and refuses one on a field of another table', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, template('tasks'))
    setScreen(doc, 'open', { kind: 'checklist', name: 'Open', of: null, row: [{ field: 't-title' }], filters: [{ field: 't-status', test: 'filled' }] })
    expect(getScreen(doc, 'open')).toMatchObject({ filters: [{ field: 't-status', test: 'filled' }] })
    expect(() => setScreen(doc, 'bad', { kind: 'table', name: 'Bad', of: null, columns: [], filters: [{ field: 'nowhere', test: 'empty' }] })).toThrow(/not a field/)
    expect(() => setScreen(doc, 'bad', { kind: 'table', name: 'Bad', of: null, columns: [], aggregates: [{ field: 'nowhere', kind: 'sum' }] })).toThrow(/not a field/)
  })

  it('reads the fields once listed to be added up as sums, beside what else is worked out, each once', () => {
    expect(parseScreen({ kind: 'table', name: 'T', of: null, columns: ['a'], totals: ['a', 'b'], aggregates: [{ field: 'a', kind: 'average' }, { field: 'a', kind: 'sum' }, { field: 'a', kind: 'median' }] })).toMatchObject({
      aggregates: [{ field: 'a', kind: 'average' }, { field: 'a', kind: 'sum' }, { field: 'b', kind: 'sum' }],
    })
  })
})
