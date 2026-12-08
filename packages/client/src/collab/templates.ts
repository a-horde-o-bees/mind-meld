import * as Y from 'yjs'
import { BASES, type Base } from '../lib/types'
import type { LevelSettings } from '../lib/level'
import { DEFAULT_ICONS, type SavedTemplate } from './collection-index'
import { THIS_RECORD, type Screen } from '../lib/screen'
import { keepLenses, putScreens, readScreens } from './screens'
import { addChoice, addField, addRecord, addTable, getRecord, inTable, listRecords, listTables, setFieldListed, setFieldOwned, setFieldTarget, setNameField, setTableShown, type FieldKind } from './records'

/**
 * Starting shapes for a document. A template adds fields and the pages that
 * show them; afterwards the document is reshaped like any other.
 * Each is one of the plain kinds or a customized version of one.
 *
 * Field and choice ids are fixed per template, so two people who pick the same
 * template for the same empty document while offline end up with one set of
 * fields, not two.
 */
interface TemplateField {
  id: string
  name: string
  kind: FieldKind
  choices?: string[]
  /** The list field of this template whose items, or the table whose records, the field describes. */
  parent?: string
  /** On a reference field: the table of this template it points into. */
  target?: string
  /** On a reference field: list its records on the page of the record they point at. */
  listed?: true
  /** On a reference field: its record belongs to the record it points at, and is deleted with it. */
  owned?: true
  /** On a text field that is not the first of its table: the one the table's records are named by. */
  names?: true
}

export interface Template {
  key: string
  /** The plain kind this is, or is a customized version of. */
  base: Base
  label: string
  /** What a new document of this shape is called until someone renames it. */
  title: string
  icon: string
  hint: string
  /** The tables the document keeps, for a shape with more than one kind of thing. */
  tables?: { id: string; name: string; shown?: false }[]
  fields: TemplateField[]
  /** How the items of its list fields are shown on the record that holds them, where not as a plain table. */
  lists?: Record<string, Partial<LevelSettings>>
  /** What the document shows, for a shape whose pages are not simply a table for each table. */
  screens?: { start: string; views: Record<string, Screen> }
  /** For a document that is one text: the formatted text field that is its whole body. */
  body?: { field: string; plain?: true }
}

/** The one record a text document keeps its text in. */
const BODY_RECORD = 'body'

/** The plain kinds, each just the one thing it is named for. */
export const BASIC: Template[] = [
  {
    key: 'text',
    base: 'text',
    title: 'New plain text',
    icon: '📃',
    label: 'Plain Text',
    hint: 'One page of text without formatting.',
    fields: [{ id: 'p-text', name: 'Text', kind: 'richtext' }],
    body: { field: 'p-text', plain: true },
  },
  {
    key: 'markdown',
    base: 'markdown',
    title: 'New markdown',
    icon: '📝',
    label: 'Markdown',
    hint: 'One page of formatted text.',
    fields: [{ id: 'm-text', name: 'Text', kind: 'richtext' }],
    body: { field: 'm-text' },
  },
  {
    key: 'list',
    base: 'list',
    title: 'New checklist',
    icon: '📋',
    label: 'Checklist',
    hint: 'Items to tick off.',
    tables: [{ id: 'l-items', name: 'Items' }],
    fields: [
      { id: 'l-item', name: 'Item', kind: 'text', parent: 'l-items' },
      { id: 'l-done', name: 'Done', kind: 'checkbox', parent: 'l-items' },
    ],
    screens: {
      start: 'items',
      views: {
        items: { kind: 'checklist', name: 'Items', of: 'l-items', tick: 'l-done', row: [{ field: 'l-item' }] },
      },
    },
  },
  {
    key: 'tree',
    base: 'tree',
    title: 'New outline',
    icon: '🌳',
    label: 'Outline',
    hint: 'Items that nest under each other.',
    tables: [{ id: 'e-items', name: 'Outline' }],
    fields: [{ id: 'e-item', name: 'Item', kind: 'text', parent: 'e-items' }],
    // An item is its line: there is nothing more of it to open.
    screens: { start: 'outline', views: { outline: { kind: 'table', name: 'Outline', of: 'e-items', columns: ['e-item'] } } },
  },
  {
    key: 'table',
    base: 'table',
    title: 'New table',
    icon: '📊',
    label: 'Table',
    hint: 'A name column to build on.',
    tables: [{ id: 'b-rows', name: 'Records' }],
    fields: [{ id: 'b-name', name: 'Name', kind: 'text', parent: 'b-rows' }],
  },
]

/** Customized versions of the plain kinds that the app ships. */
export const SPECIAL: Template[] = [
  {
    key: 'tasks',
    base: 'tree',
    title: 'New task list',
    icon: '✅',
    label: 'Task list',
    hint: 'Tasks with a status, a schedule that can repeat, and notes.',
    tables: [{ id: 't-tasks', name: 'Tasks' }],
    fields: [
      { id: 't-title', name: 'Task', kind: 'text', parent: 't-tasks' },
      { id: 't-status', name: 'Status', kind: 'choice', choices: ['To do', 'Doing', 'Blocked', 'Done'], parent: 't-tasks' },
      { id: 't-assignee', name: 'Assigned to', kind: 'person', parent: 't-tasks' },
      { id: 't-when', name: 'When', kind: 'schedule', parent: 't-tasks' },
      { id: 't-notes', name: 'Notes', kind: 'richtext', parent: 't-tasks' },
    ],
  },
  {
    key: 'restaurants',
    base: 'list',
    title: 'New food orders',
    icon: '🍽️',
    label: 'Food orders',
    hint: 'Places to eat and what each person orders there, ticked for this time.',
    tables: [
      { id: 'f-restaurants', name: 'Restaurants' },
      { id: 'f-orders', name: 'Orders', shown: false },
    ],
    fields: [
      { id: 'r-name', name: 'Restaurant', kind: 'text', parent: 'f-restaurants' },
      { id: 'r-contact', name: 'Phone or rewards number', kind: 'text', parent: 'f-restaurants' },
      { id: 'r-notes', name: 'Notes', kind: 'text', parent: 'f-restaurants' },
      { id: 'o-restaurant', name: 'Restaurant', kind: 'reference', parent: 'f-orders', target: 'f-restaurants', listed: true, owned: true },
      { id: 'o-who', name: 'Who', kind: 'text', parent: 'f-orders' },
      { id: 'o-what', name: 'Order', kind: 'text', parent: 'f-orders', names: true },
      { id: 'o-active', name: 'Active', kind: 'checkbox', parent: 'f-orders' },
    ],
    screens: {
      start: 'restaurants',
      views: {
        restaurants: { kind: 'list', name: 'Restaurants', of: 'f-restaurants', search: true, sort: [{ field: 'r-name', descending: false }], row: [{ field: 'r-name' }], open: 'restaurant' },
        restaurant: {
          kind: 'record',
          name: 'Restaurant',
          of: 'f-restaurants',
          show: [{ field: 'r-name' }, { view: 'active-orders-by-person', where: { 'o-restaurant': THIS_RECORD } }, { field: 'r-contact' }, { field: 'r-notes' }],
        },
        'active-orders-by-person': {
          kind: 'list',
          name: 'Active orders by person',
          of: 'f-orders',
          groupBy: ['o-who'],
          filters: [{ field: 'o-active', test: 'filled' }],
          // Someone with nothing ticked keeps their row, or they would add themselves again.
          emptyGroups: true,
          sort: [{ field: 'o-what', descending: false }],
          row: [{ field: 'o-who' }, { field: 'o-what' }],
          open: 'orders-for-person',
        },
        'orders-for-person': { kind: 'checklist', name: 'Orders for one person', of: 'f-orders', sort: [{ field: 'o-what', descending: false }], tick: 'o-active', row: [{ field: 'o-what' }] },
      },
    },
  },
]

export const TEMPLATES: Template[] = [...BASIC, ...SPECIAL]

export const BASE_LABELS: Record<Base, string> = { text: 'Plain Text', markdown: 'Markdown', list: 'Checklist', tree: 'Outline', table: 'Table' }

export function applyTemplate(doc: Y.Doc, template: Template): void {
  doc.transact(() => {
    for (const table of template.tables ?? []) {
      addTable(doc, table.name, table.id)
      if (table.shown === false) setTableShown(doc, table.id, false)
    }
    for (const field of template.fields) {
      addField(doc, { id: field.id, name: field.name, kind: field.kind, parent: field.parent ?? null })
      if (field.target) setFieldTarget(doc, field.id, field.target)
      if (field.listed) setFieldListed(doc, field.id, true)
      if (field.owned) setFieldOwned(doc, field.id, true)
      field.choices?.forEach((name, index) => addChoice(doc, field.id, name, `${field.id}-${index}`))
      if (field.names) setNameField(doc, field.parent ?? null, field.id)
    }
    // Written as a document made before pages showed a list's items stored it, for the one shape that stands for such a document.
    for (const [list, settings] of Object.entries(template.lists ?? {})) doc.getMap('levels').set(list, JSON.stringify(settings))
    if (template.screens) putScreens(doc, template.screens.start, template.screens.views)
    if (template.body) {
      addRecord(doc, { id: BODY_RECORD })
      putScreens(doc, 'text', { text: { kind: 'text', name: 'Text', record: BODY_RECORD, field: template.body.field, ...(template.body.plain ? { plain: true } : {}) } })
    }
    keepLenses(doc)
  })
}

// Everything that says what a document is made of and how it is shown, and nothing anyone has put in it.
const SHAPE_ENTRIES = ['fields', 'choices', 'tables', 'views', 'lenses'] as const
const SHAPE_VALUES = ['levels', 'screens', 'own'] as const

/** Every customized starting shape, the app's and those saved in a collection, under the plain kind it is a version of. A kind with none is left out. */
export function groupTemplates(saved: SavedTemplate[]): { base: Base; label: string; built: Template[]; saved: SavedTemplate[] }[] {
  return BASES.map((base) => ({ base, label: BASE_LABELS[base], built: SPECIAL.filter((each) => each.base === base), saved: saved.filter((each) => each.base === base) })).filter(
    (group) => group.built.length + group.saved.length > 0,
  )
}

/** A document's structure without its content, as plain data that can be stored and applied to an empty document. */
export type Shape = Record<string, Record<string, unknown>>

export function readShape(doc: Y.Doc): Shape {
  return Object.fromEntries([...SHAPE_ENTRIES, ...SHAPE_VALUES].map((name) => [name, doc.getMap(name).toJSON()]))
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Give an empty document the structure another had. Ids are kept, so applying one shape twice merges into one. */
export function applyShape(doc: Y.Doc, shape: Shape): void {
  doc.transact(() => {
    for (const name of SHAPE_ENTRIES) {
      for (const [id, values] of Object.entries(isObject(shape[name]) ? shape[name] : {})) {
        if (!isObject(values)) continue
        const entry = new Y.Map<unknown>()
        for (const [key, value] of Object.entries(values)) entry.set(key, value)
        doc.getMap(name).set(id, entry)
      }
    }
    for (const name of SHAPE_VALUES) {
      for (const [id, value] of Object.entries(isObject(shape[name]) ? shape[name] : {})) doc.getMap(name).set(id, value)
    }
    // A text document's screen names the record its text is in, which is content and did not come along.
    for (const screen of readScreens(doc).byId.values()) {
      if (screen.kind === 'text' && !getRecord(doc, screen.record)) addRecord(doc, { id: screen.record })
    }
    keepLenses(doc)
  })
}

/** The plain kind a document made before kinds were recorded comes closest to. */
export function inferBase(doc: Y.Doc): Base {
  const screens = readScreens(doc)
  const start = screens.start ? screens.byId.get(screens.start) : undefined
  if (start?.kind === 'text') return start.plain ? 'text' : 'markdown'
  if (start?.kind === 'checklist' || start?.kind === 'list') return 'list'
  const nests = (parent: Parameters<typeof listRecords>[1]) => listRecords(doc, parent).some((record) => record.under !== null)
  return nests(null) || listTables(doc).some((table) => nests(inTable(table.id))) ? 'tree' : 'table'
}

/**
 * The icon a document has once it takes a shape: the shape's own, unless
 * someone has already picked one that no shape starts with.
 */
export function iconAfter(current: string, template: Template): string {
  const untouched = Object.values(DEFAULT_ICONS).includes(current) || TEMPLATES.some((each) => each.icon === current)
  return untouched ? template.icon : current
}
