import type * as Y from 'yjs'
import { DEFAULT_LEVEL, type LevelSettings } from '../lib/level'
import { DEFAULT_ICONS } from './collection-index'
import { THIS_RECORD, type Screen } from '../lib/screen'
import { putScreens } from './screens'
import { addChoice, addField, addTable, setFieldListed, setFieldTarget, setLevel, setTableShown, type FieldKind } from './records'

/**
 * Starting shapes for a document. A template adds fields and says how each
 * level is presented; afterwards the document is reshaped like any other.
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
}

export interface Template {
  key: string
  label: string
  /** What a new document of this shape is called until someone renames it. */
  title: string
  icon: string
  hint: string
  /** The tables the document keeps, for a shape with more than one kind of thing. */
  tables?: { id: string; name: string; shown?: false }[]
  fields: TemplateField[]
  /** How the document's own records (`top`) and the items of its list fields or records of its tables (`lists`) are presented, where not as a plain table. */
  levels?: { top?: Partial<LevelSettings>; lists?: Record<string, Partial<LevelSettings>> }
  /** What the document shows, for a shape whose screens are not simply one for each table. */
  screens?: { start: string; views: Record<string, Screen> }
}

export const TEMPLATES: Template[] = [
  {
    key: 'tasks',
    title: 'New task list',
    icon: '✅',
    label: 'Task list',
    hint: 'Tasks with a status, a schedule that can repeat, and notes.',
    fields: [
      { id: 't-title', name: 'Task', kind: 'text' },
      { id: 't-status', name: 'Status', kind: 'choice', choices: ['To do', 'Doing', 'Blocked', 'Done'] },
      { id: 't-assignee', name: 'Assigned to', kind: 'person' },
      { id: 't-when', name: 'When', kind: 'schedule' },
      { id: 't-notes', name: 'Notes', kind: 'richtext' },
    ],
  },
  {
    key: 'list',
    title: 'New list',
    icon: '📋',
    label: 'List',
    hint: 'Items to tick off.',
    fields: [
      { id: 'l-item', name: 'Item', kind: 'text' },
      { id: 'l-done', name: 'Done', kind: 'checkbox' },
    ],
  },
  {
    key: 'table',
    title: 'New table',
    icon: '📊',
    label: 'Table',
    hint: 'A name column to build on.',
    fields: [{ id: 'b-name', name: 'Name', kind: 'text' }],
  },
  {
    key: 'notes',
    title: 'New notes',
    icon: '📝',
    label: 'Notes',
    hint: 'Titled pages of formatted text.',
    fields: [
      { id: 'n-title', name: 'Title', kind: 'text' },
      { id: 'n-body', name: 'Text', kind: 'richtext' },
    ],
  },
  {
    key: 'restaurants',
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
      { id: 'o-restaurant', name: 'Restaurant', kind: 'reference', parent: 'f-orders', target: 'f-restaurants', listed: true },
      { id: 'o-who', name: 'Who', kind: 'text', parent: 'f-orders' },
      { id: 'o-what', name: 'Order', kind: 'text', parent: 'f-orders' },
      { id: 'o-active', name: 'Active', kind: 'checkbox', parent: 'f-orders' },
    ],
    levels: {
      lists: {
        'f-restaurants': { layout: 'pages', title: 'r-name', summary: [] },
        'f-orders': { layout: 'groups', title: 'o-what', group: 'o-who' },
      },
    },
    screens: {
      start: 'restaurants',
      views: {
        restaurants: { kind: 'list', name: 'Restaurants', of: 'f-restaurants', add: true, search: true, row: [{ field: 'r-name' }], open: 'restaurant' },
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
          add: true,
          groupBy: 'o-who',
          row: [{ field: 'o-who' }, { collect: 'o-what', where: { 'o-active': true } }],
          open: 'orders-for-person',
        },
        'orders-for-person': { kind: 'checklist', name: 'Orders for one person', of: 'f-orders', add: true, tick: 'o-active', row: [{ field: 'o-what' }] },
      },
    },
  },
  {
    key: 'blank',
    title: 'New document',
    icon: '📄',
    label: 'Blank',
    hint: 'One short text field, and you take it from there.',
    fields: [{ id: 'x-name', name: 'Name', kind: 'text' }],
  },
]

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
      field.choices?.forEach((name, index) => addChoice(doc, field.id, name, `${field.id}-${index}`))
    }
    if (template.levels?.top) setLevel(doc, null, { ...DEFAULT_LEVEL, ...template.levels.top })
    for (const [list, settings] of Object.entries(template.levels?.lists ?? {})) setLevel(doc, list, { ...DEFAULT_LEVEL, ...settings })
    if (template.screens) putScreens(doc, template.screens.start, template.screens.views)
  })
}

/**
 * The icon a document has once it takes a shape: the shape's own, unless
 * someone has already picked one that no shape starts with.
 */
export function iconAfter(current: string, template: Template): string {
  const untouched = Object.values(DEFAULT_ICONS).includes(current) || TEMPLATES.some((each) => each.icon === current)
  return untouched ? template.icon : current
}
