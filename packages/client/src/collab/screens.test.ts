import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { DEFAULT_LEVEL } from '../lib/level'
import { THIS_RECORD } from '../lib/screen'
import { addField, addTable, getLevel, setFieldListed, setFieldTarget, setLevel, setTableShown } from './records'
import { deleteScreen, deriveScreens, getScreen, listScreens, missingScreens, readScreens, recordScreenOf, setScreen, setStart } from './screens'
import { NESTED } from './nested-shape'
import { TEMPLATES, applyTemplate } from './templates'

const template = (key: string) => TEMPLATES.find((each) => each.key === key)!

describe('a document without screens of its own', () => {
  it('shows its own records as a table of every field that is not hidden', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, template('tasks'))
    const { start, byId, stored } = readScreens(doc)
    expect(stored).toBe(false)
    expect(start).toBe('v-own')
    const fields = ['t-title', 't-status', 't-assignee', 't-when', 't-notes']
    expect(byId.get('v-own')).toEqual({ kind: 'table', name: 'Records', of: null, add: true, columns: fields })
    expect(byId.get('v-own-record')).toEqual({ kind: 'record', name: 'One of Records', of: null, show: fields.map((field) => ({ field })) })
  })

  it('carries numbering set on the level into the table that shows it', () => {
    const doc = new Y.Doc()
    applyTemplate(doc, template('tasks'))
    setLevel(doc, null, { ...getLevel(doc, null), numbering: [{ style: '1', joined: true }] })
    expect(readScreens(doc).byId.get('v-own')).toMatchObject({ kind: 'table', numbering: [{ style: '1', joined: true }] })
  })

  it('turns each layout into the screens that show the same thing', () => {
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
    setLevel(doc, places.id, { ...DEFAULT_LEVEL, layout: 'pages', summary: ['p-phone'] })
    setLevel(doc, orders.id, { ...DEFAULT_LEVEL, layout: 'groups', title: 'o-what', group: 'o-who' })
    setTableShown(doc, orders.id, false)

    const { start, byId } = deriveScreens(doc)
    expect(start).toBe('v-places')
    expect(byId.get('v-places')).toEqual({ kind: 'list', name: 'Places', of: 'places', add: true, row: [{ field: 'p-name' }, { field: 'p-phone' }], open: 'v-places-record' })
    expect(byId.get('v-places-record')).toMatchObject({ show: [{ field: 'p-name' }, { field: 'p-phone' }, { view: 'v-orders', where: { 'o-place': THIS_RECORD } }] })
    expect(byId.get('v-orders')).toEqual({
      kind: 'list',
      name: 'Orders',
      of: 'orders',
      add: true,
      groupBy: 'o-who',
      row: [{ field: 'o-who' }, { collect: 'o-what', where: { 'o-active': true } }],
      open: 'v-orders-group',
    })
    expect(byId.get('v-orders-group')).toMatchObject({ kind: 'checklist', of: 'orders', tick: 'o-active', row: [{ field: 'o-what' }] })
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
    expect(byId.get('active-orders-by-person')).toMatchObject({ groupBy: 'o-who', row: [{ field: 'o-who' }, { collect: 'o-what', where: { 'o-active': true } }], open: 'orders-for-person' })
    expect(byId.get('orders-for-person')).toMatchObject({ kind: 'checklist', tick: 'o-active', row: [{ field: 'o-what' }] })
  })
})
