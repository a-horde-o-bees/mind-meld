import * as Y from 'yjs'
import { BASES, type Base } from '../lib/types'
import { DEFAULT_ICONS, type SavedTemplate } from './collection-list'
import type { BlockConfig } from '../lib/block'
import { addBlock, openingOn } from './blocks'
import { addChoice, addField, addTable, setFieldListed, setFieldOwned, setFieldTarget, setNameField, type FieldKind } from './records'

/**
 * Templates for a document. A template adds fields and the blocks that
 * show them; afterwards the document's structure changes like any other.
 * Each is one of the plain kinds or a customized version of one.
 *
 * Field, choice and block ids are fixed per template, so two people who pick
 * the same template for the same empty document while offline end up with one
 * set of fields and blocks, not two.
 */
interface TemplateField {
  id: string
  name: string
  kind: FieldKind
  choices?: string[]
  /** The table of this template whose records the field describes. */
  parent: string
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
  /** What a new document of this template is called until someone renames it. */
  title: string
  icon: string
  hint: string
  /** The tables the document keeps, for a template with more than one kind of thing. */
  tables?: { id: string; name: string }[]
  fields: TemplateField[]
  /** What the document shows, from the top down: each block under the id it is known by, inside the block `in` names or at the top. */
  blocks: { id: string; in?: string; block: BlockConfig }[]
}

const fieldBlocks = (within: string, fields: string[]): Template['blocks'] => fields.map((field) => ({ id: `${within}-${field}`, in: within, block: { kind: 'field', field } }))

/** The plain kinds, each just the one thing it is named for. */
export const BASIC: Template[] = [
  {
    key: 'text',
    base: 'text',
    title: 'New plain text',
    icon: '📃',
    label: 'Plain Text',
    hint: 'One page of text without formatting.',
    fields: [],
    blocks: [{ id: 'text', block: { kind: 'text', editable: true, plain: true } }],
  },
  {
    key: 'markdown',
    base: 'markdown',
    title: 'New markdown',
    icon: '📝',
    label: 'Markdown',
    hint: 'One page of formatted text.',
    fields: [],
    blocks: [{ id: 'text', block: { kind: 'text', editable: true } }],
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
    blocks: [{ id: 'items', block: { kind: 'list', of: 'l-items', fields: ['l-item'], tick: 'l-done' } }],
  },
  {
    key: 'tree',
    base: 'tree',
    title: 'New outline',
    icon: '🌳',
    label: 'Outline',
    hint: 'Items that nest under each other.',
    tables: [{ id: 'e-items', name: 'Outline' }],
    fields: [
      { id: 'e-item', name: 'Item', kind: 'text', parent: 'e-items' },
      { id: 'e-under', name: 'Under', kind: 'reference', parent: 'e-items', target: 'e-items', owned: true },
    ],
    // An item is its line: there is nothing more of it to open.
    blocks: [{ id: 'outline', block: { kind: 'list', of: 'e-items', fields: ['e-item'], nestBy: 'e-under', numbering: [{ style: '1', joined: true }] } }],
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
    // Every field, so a field added to the table is a column here.
    blocks: [{ id: 'records', block: { kind: 'table', of: 'b-rows', fields: 'all' } }],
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
      { id: 't-part', name: 'Part of', kind: 'reference', parent: 't-tasks', target: 't-tasks', owned: true },
    ],
    blocks: [
      // The same tasks two ways, each opened on its own: every task under the one it is part of, and one level at a time with a column for each field.
      { id: 'tasks', block: { kind: 'list', of: 't-tasks', fields: ['t-title', 't-status', 't-assignee', 't-when'], nestBy: 't-part', opens: 'task' } },
      { id: 'tasks-table', block: { kind: 'table', name: 'Table', of: 't-tasks', fields: ['t-title', 't-status', 't-assignee', 't-when', 't-notes'], nestBy: 't-part', opens: 'task' } },
      { id: 'tasks-upcoming', block: { kind: 'upcoming', name: 'Upcoming', of: 't-tasks', field: 't-when', opens: 'task' } },
      { id: 'task', block: { kind: 'record', name: 'Task', of: 't-tasks' } },
      ...fieldBlocks('task', ['t-title', 't-status', 't-assignee', 't-when', 't-notes', 't-part']),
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
      { id: 'f-orders', name: 'Orders' },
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
    blocks: [
      { id: 'restaurants', block: { kind: 'list', of: 'f-restaurants', fields: ['r-name'], search: true, sort: [{ field: 'r-name', descending: false }], opens: 'restaurant' } },
      { id: 'restaurant', block: { kind: 'record', name: 'Restaurant', of: 'f-restaurants' } },
      ...fieldBlocks('restaurant', ['r-name']),
      {
        id: 'active-orders-by-person',
        in: 'restaurant',
        block: {
          kind: 'list',
          name: 'Active orders by person',
          of: 'f-orders',
          through: 'o-restaurant',
          fields: ['o-who', 'o-what'],
          groupBy: ['o-who'],
          filters: [{ field: 'o-active', test: 'filled' }],
          // Someone with nothing ticked keeps their line, or they would add themselves again.
          emptyGroups: true,
          sort: [{ field: 'o-what', descending: false }],
          opens: 'orders-for-person',
        },
      },
      ...fieldBlocks('restaurant', ['r-contact', 'r-notes']),
      { id: 'orders-for-person', block: { kind: 'list', name: 'Orders for one person', of: 'f-orders', fields: ['o-what'], tick: 'o-active', sort: [{ field: 'o-what', descending: false }] } },
    ],
  },
]

export const TEMPLATES: Template[] = [...BASIC, ...SPECIAL]

export const BASE_LABELS: Record<Base, string> = { text: 'Plain Text', markdown: 'Markdown', list: 'Checklist', tree: 'Outline', table: 'Table' }

export function applyTemplate(doc: Y.Doc, template: Template): void {
  doc.transact(() => {
    for (const table of template.tables ?? []) {
      addTable(doc, table.name, table.id)
    }
    for (const field of template.fields) {
      addField(doc, { id: field.id, name: field.name, kind: field.kind, parent: field.parent })
      if (field.target) setFieldTarget(doc, field.id, field.target)
      if (field.listed) setFieldListed(doc, field.id, true)
      if (field.owned) setFieldOwned(doc, field.id, true)
      field.choices?.forEach((name, index) => addChoice(doc, field.id, name, `${field.id}-${index}`))
      if (field.names) setNameField(doc, field.parent, field.id)
    }
    for (const { id, in: within, block } of template.blocks) addBlock(doc, block, { id, ...(within ? { in: within } : {}) })
  })
}

// Everything that says what a document is made of and how it is shown, and nothing anyone has put in it.
const STRUCTURE_ENTRIES = ['fields', 'choices', 'tables', 'blocks'] as const
const STRUCTURE_VALUES = ['own'] as const

/** Every customized template, the app's and those saved in a collection, under the plain kind it is a version of. A kind with none is left out. */
export function groupTemplates(saved: SavedTemplate[]): { base: Base; label: string; built: Template[]; saved: SavedTemplate[] }[] {
  return BASES.map((base) => ({ base, label: BASE_LABELS[base], built: SPECIAL.filter((each) => each.base === base), saved: saved.filter((each) => each.base === base) })).filter(
    (group) => group.built.length + group.saved.length > 0,
  )
}

/** A document's structure and blocks, without its data, as plain data that can be stored and applied to an empty document. */
export type TemplateStructure = Record<string, Record<string, unknown>>

export function readTemplateStructure(doc: Y.Doc): TemplateStructure {
  return Object.fromEntries([...STRUCTURE_ENTRIES, ...STRUCTURE_VALUES].map((name) => [name, doc.getMap(name).toJSON()]))
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Give an empty document the structure another had. Ids are kept, so applying one structure twice combines into one. */
export function applyTemplateStructure(doc: Y.Doc, structure: TemplateStructure): void {
  doc.transact(() => {
    for (const name of STRUCTURE_ENTRIES) {
      for (const [id, values] of Object.entries(isObject(structure[name]) ? structure[name] : {})) {
        if (!isObject(values)) continue
        const entry = new Y.Map<unknown>()
        for (const [key, value] of Object.entries(values)) entry.set(key, value)
        doc.getMap(name).set(id, entry)
      }
    }
    for (const name of STRUCTURE_VALUES) {
      for (const [id, value] of Object.entries(isObject(structure[name]) ? structure[name] : {})) doc.getMap(name).set(id, value)
    }
  })
}

/** Fill a new, empty document with everything a copied one held. The two share no room, so they never sync again. */
export function seedCopy(contents: Uint8Array, target: Y.Doc): void {
  Y.applyUpdate(target, contents)
}

/** The plain kind a document made before kinds were recorded comes closest to. */
export function inferBase(doc: Y.Doc): Base {
  const opening = openingOn(doc, null)
  if (opening?.kind === 'text') return opening.plain ? 'text' : 'markdown'
  // A list is a checklist unless it nests with no box to tick, which is an outline.
  if (opening?.kind === 'list') return opening.nestBy && !opening.tick ? 'tree' : 'list'
  return opening?.kind === 'table' && opening.nestBy ? 'tree' : 'table'
}

/**
 * The icon a document has once it takes a template: the template's own, unless
 * someone has already picked one that no template starts with.
 */
export function iconAfter(current: string, template: Template): string {
  const untouched = Object.values(DEFAULT_ICONS).includes(current) || TEMPLATES.some((each) => each.icon === current)
  return untouched ? template.icon : current
}
