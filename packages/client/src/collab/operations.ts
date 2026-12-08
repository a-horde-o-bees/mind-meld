import * as Y from 'yjs'
import { nextDue, parseSchedule, formatSchedule, type Outcome, type Schedule } from '../lib/schedule'
import { DEFAULT_LEVEL, LEVEL_LAYOUTS, parseLevel, type LevelSettings } from '../lib/level'
import { filtered, NO_SETTINGS, parseSettings, sorter, type ViewSettings } from '../lib/view'
import { listCollisions, settleCollision, type Collision } from './collisions'
import { readMarkdown, TextConflict, writeMarkdown } from './markdown'
import { parseScreen, SCREEN_KINDS, type Screen } from '../lib/screen'
import type { Limits } from '../lib/rules'
import * as records from './records'
import * as screens from './screens'
import { recordTitle } from './rows'
import { SchemaError, type Field, type FieldKind, type RecordItem, type Value } from './records'

/**
 * The typed layer as plain data: a document's shape and records read out as
 * JSON, and changes described as a list of named operations. An agent, or any
 * interface that is not this app's own code, works with a document only
 * through here, so everything it writes is something every view can read.
 */

export class OperationError extends Error {}

export interface FieldShape {
  id: string
  name: string
  kind: FieldKind
  hidden?: true
  unique?: true
  noLoops?: true
  calc?: records.Calculation
  choices?: { id: string; name: string }[]
  /** The fields of a list field's items, and the text field among them an item is named by. */
  fields?: FieldShape[]
  nameBy?: string
  /** On a reference field that has been pointed somewhere: the table whose records it holds one of, or null for the document's own. */
  target?: string | null
  /** On a reference field whose records are listed on the page of the record they point at. */
  listed?: true
  required?: true
  description?: string
  default?: records.Value
  limits?: Limits
}

export interface DocumentShape {
  fields: FieldShape[]
  views: { id: string; name: string; settings: ViewSettings }[]
  /** The text field the document's own records are named by, where they have one. */
  nameBy?: string
  /** How the items of each list field are shown on the record that holds them, where not as a plain table. */
  levels: { list: string; settings: LevelSettings }[]
  /** The tables the document keeps beside its own records, each with the text field its records are named by. */
  tables: { id: string; name: string; shown: boolean; nameBy?: string; fields: FieldShape[] }[]
  /** What the document shows: the screen it opens on and every screen by id. `stored` false means they are worked out from the levels, until one is set. */
  screens: { start: string | null; stored: boolean; byId: Record<string, Screen> }
  /** The document's named views, in the order they are offered, each with the screen it opens on. The document opens on the first. */
  lenses: { id: string; name: string; start: string | null }[]
  /** Names, settings and places that people set without seeing each other's change. `standing` is what holds until one is settled. */
  conflicts?: Collision[]
}

const conflictsOf = (doc: Y.Doc): { conflicts?: Collision[] } => {
  const found = listCollisions(doc)
  return found.length > 0 ? { conflicts: found } : {}
}

function shapeOf(doc: Y.Doc, field: Field): FieldShape {
  return {
    id: field.id,
    name: field.name,
    kind: field.kind,
    ...(field.hidden ? { hidden: true as const } : {}),
    ...(field.unique ? { unique: true as const } : {}),
    ...(field.noLoops ? { noLoops: true as const } : {}),
    ...(field.calc ? { calc: field.calc } : {}),
    ...(field.kind === 'choice' ? { choices: records.listChoices(doc, field.id).map(({ id, name }) => ({ id, name })) } : {}),
    ...(field.kind === 'list' ? { fields: shapesUnder(doc, field.id), ...namedBy(doc, field.id) } : {}),
    ...(field.target ? { target: field.target.level } : {}),
    ...(field.kind === 'reference' && field.listed ? { listed: true as const } : {}),
    ...(field.required ? { required: true as const } : {}),
    ...(field.description !== '' ? { description: field.description } : {}),
    ...(field.defaultValue !== null ? { default: field.defaultValue } : {}),
    ...(field.limits ? { limits: field.limits } : {}),
  }
}

function namedBy(doc: Y.Doc, level: string | null): { nameBy?: string } {
  const field = records.nameField(doc, level)
  return field ? { nameBy: field.id } : {}
}

function shapesUnder(doc: Y.Doc, parent: string | null): FieldShape[] {
  return records.listFields(doc, parent, { includeHidden: true }).map((field) => shapeOf(doc, field))
}

export function readSchema(doc: Y.Doc): DocumentShape {
  const shown = screens.readScreens(doc)
  return {
    fields: shapesUnder(doc, null),
    ...namedBy(doc, null),
    views: records.listViews(doc).map(({ id, name, settings }) => ({ id, name, settings })),
    levels: records.listLevels(doc),
    tables: records.listTables(doc).map(({ id, name, shown }) => ({ id, name, shown, ...namedBy(doc, id), fields: shapesUnder(doc, id) })),
    screens: { start: shown.start, stored: shown.stored, byId: Object.fromEntries(shown.byId) },
    lenses: screens.listLenses(doc).map(({ id, name, start }) => ({ id, name, start })),
    ...conflictsOf(doc),
  }
}

export interface OutlineField {
  id: string
  name: string
  kind: FieldKind
  hidden?: true
  /** How many choices a choice field has. Their ids come with the full schema. */
  choices?: number
  /** A list field's own level. */
  level?: OutlineLevel
  target?: string | null
}

export interface OutlineLevel {
  /** The text field a record of this level is named by. */
  nameBy?: string
  fields: OutlineField[]
}

export interface DocumentOutline extends OutlineLevel {
  views: { id: string; name: string }[]
  tables?: ({ id: string; name: string } & OutlineLevel)[]
  conflicts?: Collision[]
}

function outlineOf(doc: Y.Doc, list: string | null): OutlineLevel {
  const fields = records.listFields(doc, list, { includeHidden: true })
  return {
    ...namedBy(doc, list),
    fields: fields.map((field) => ({
      id: field.id,
      name: field.name,
      kind: field.kind,
      ...(field.hidden ? { hidden: true as const } : {}),
      ...(field.kind === 'choice' ? { choices: records.listChoices(doc, field.id).length } : {}),
      ...(field.kind === 'list' ? { level: outlineOf(doc, field.id) } : {}),
      ...(field.target ? { target: field.target.level } : {}),
    })),
  }
}

/**
 * A document's shape at a glance: each level's fields by id, name and kind,
 * and the field its records are named by. Enough to find one's way around;
 * choices, pages and the rest come with `readSchema`.
 */
export function readOutline(doc: Y.Doc): DocumentOutline {
  const tables = records.listTables(doc).map(({ id, name }) => ({ id, name, ...outlineOf(doc, id) }))
  return { ...outlineOf(doc, null), views: records.listViews(doc).map(({ id, name }) => ({ id, name })), ...(tables.length > 0 ? { tables } : {}), ...conflictsOf(doc) }
}

export type ReadValue = Value | string[] | Schedule

export interface ReadRecord {
  id: string
  /** The record in the same list this one sits under. */
  under?: string
  flag?: 'loop' | 'orphan'
  /** By field id: what is stored under a field whose kind it does not fit, left by a change of kind until someone writes or clears the field. */
  unfit?: Record<string, Value>
  /** By field id: the values people set without seeing each other's, none of them the record's until the field is written. */
  conflicts?: Record<string, { value: Value; by?: string }[]>
  /** By field id. Text is Markdown, a relation is the ids it links to, a schedule is its pattern. */
  values: Record<string, ReadValue>
  /** For each schedule field with a pattern: the next date that is neither done nor skipped, or null when it has run out. */
  due?: Record<string, string | null>
  /** For each schedule field: what has been recorded about its occurrences. */
  outcomes?: Record<string, Outcome[]>
}

export interface RecordQuery {
  /** A list field of one record, to read its items. The document's own records when left out. */
  parent?: { record: string; field: string }
  /** A table, to read its records. */
  table?: string
  /** A saved view whose filters, sorts and hidden fields to apply. Top-level records only. */
  view?: string
  /** A page of many records, to read what it shows: its table's records that pass its filters, in its order, with the fields it names. */
  page?: string
  /** Read just this record, wherever it sits. */
  record?: string
}

function describe(doc: Y.Doc, record: RecordItem, fields: Field[], linked: Map<string, records.Link[]>): ReadRecord {
  const values: Record<string, ReadValue> = {}
  const due: Record<string, string | null> = {}
  const outcomes: Record<string, Outcome[]> = {}
  for (const field of fields) {
    if (field.kind === 'richtext') {
      const markdown = readMarkdown(records.richText(doc, record.id, field.id))
      if (markdown !== '') values[field.id] = markdown
    } else if (field.kind === 'relation') {
      const targets = (linked.get(field.id) ?? []).filter((link) => link.from === record.id).map((link) => link.to)
      if (targets.length > 0) values[field.id] = targets
    } else if (field.kind === 'schedule') {
      const stored = record.values[field.id]
      const schedule = typeof stored === 'string' ? parseSchedule(stored) : null
      if (!schedule) continue
      values[field.id] = schedule
      const recorded = records.listOutcomes(doc, field.id, record.id)
      due[field.id] = nextDue(schedule, recorded)
      if (recorded.length > 0) outcomes[field.id] = recorded
    } else if (record.values[field.id] !== undefined) {
      values[field.id] = record.values[field.id]!
    }
  }
  return {
    id: record.id,
    ...(record.under === null ? {} : { under: record.under }),
    ...(record.flag ? { flag: record.flag } : {}),
    ...(record.unfit ? { unfit: record.unfit } : {}),
    ...(record.conflicts
      ? { conflicts: Object.fromEntries(Object.entries(record.conflicts).map(([field, candidates]) => [field, candidates.map(({ value, by }) => ({ value, ...(by === null ? {} : { by }) }))])) }
      : {}),
    values,
    ...(Object.keys(due).length > 0 ? { due } : {}),
    ...(Object.keys(outcomes).length > 0 ? { outcomes } : {}),
  }
}

export function readRecords(doc: Y.Doc, query: RecordQuery = {}): ReadRecord[] {
  if (query.page !== undefined && (query.record !== undefined || query.table !== undefined || query.parent || query.view !== undefined)) throw new OperationError('give "page" on its own: it says whose records to read')
  let parent: RecordItem['parent'] = null
  let listed: RecordItem[]
  if (query.record !== undefined) {
    const record = records.getRecord(doc, query.record)
    if (!record) throw new OperationError(`no record ${query.record}`)
    parent = record.parent
    listed = [record]
  } else {
    if (query.table !== undefined) {
      if (query.parent) throw new OperationError('give "table" or "parent", not both')
      if (!records.listTables(doc).some((table) => table.id === query.table)) throw new OperationError(`no table ${query.table}`)
      parent = records.inTable(query.table)
    } else if (query.parent) {
      if (!records.getRecord(doc, query.parent.record)) throw new OperationError(`no record ${query.parent.record}`)
      if (records.getField(doc, query.parent.field)?.kind !== 'list') throw new OperationError(`field ${query.parent.field} is not a list`)
      parent = query.parent
    }
    listed = records.listRecords(doc, parent)
  }

  let fields = records.listFields(doc, parent?.field ?? null, { includeHidden: true })
  if (query.view !== undefined) {
    if (parent !== null) throw new OperationError('a view arranges the top-level records only')
    const view = records.listViews(doc).find((each) => each.id === query.view)
    if (!view) throw new OperationError(`no view ${query.view}`)
    const choiceOrder = Object.fromEntries(
      fields.filter((field) => field.kind === 'choice').map((field) => [field.id, records.listChoices(doc, field.id).map((choice) => choice.id)]),
    )
    listed = filtered(listed, view.settings.filters, fields).sort(sorter(view.settings.sorts, choiceOrder))
    fields = fields.filter((field) => !view.settings.hide.includes(field.id))
  }

  if (query.page !== undefined) {
    const page = screens.readScreens(doc).byId.get(query.page)
    if (!page) throw new OperationError(`no page ${query.page}`)
    if (page.kind === 'tabs' || page.kind === 'record' || page.kind === 'text') throw new OperationError(`page ${query.page} is a ${page.kind} page, which lists no records`)
    listed = records.listRecords(doc, page.of === null ? null : records.inTable(page.of))
    fields = records.listFields(doc, page.of, { includeHidden: true })
    const choiceOrder = Object.fromEntries(
      fields.filter((field) => field.kind === 'choice').map((field) => [field.id, records.listChoices(doc, field.id).map((choice) => choice.id)]),
    )
    const held = Object.entries(page.where ?? {})
    listed = filtered(listed.filter((record) => held.every(([field, value]) => (record.values[field] ?? null) === value)), page.filters ?? [], fields)
    if (page.sort?.length) listed = [...listed].sort(sorter(page.sort, choiceOrder))
    const named = page.kind === 'table' ? page.columns : [...page.row.map((item) => ('field' in item ? item.field : item.collect)), ...(page.kind === 'checklist' && page.tick ? [page.tick] : [])]
    fields = fields.filter((field) => named.includes(field.id))
  }

  const linked = new Map(fields.filter((field) => field.kind === 'relation').map((field) => [field.id, records.listLinks(doc, field.id)]))
  return listed.map((record) => describe(doc, record, fields, linked))
}

/** A pointer to a record listed on another's page: what it is called and the id to read it by. */
export interface ReadRow {
  id: string
  name: string
  under?: string
}

export interface PageQuery extends RecordQuery {
  limit?: number
  /** Where the page before this one stopped. */
  cursor?: string
}

export interface ReadList<T> {
  records: T[]
  /** How many records there are in all. */
  total: number
  /** Pass as `cursor` for the records after these. Absent on the last page. */
  next?: string
}

/** One record opened: all its values, and the start of each of its lists. */
export interface ReadPage extends ReadRecord {
  name: string
  lists: Record<string, ReadList<ReadRow>>
  /** The start of the records that point at this one, by the reference field they do it through. */
  referring?: Record<string, ReadList<ReadRow>>
}

export const PAGE_DEFAULT = 50
export const PAGE_MOST = 200
/** How many items of each list a record's page starts with. */
const PAGE_LIST = 20

function paged<T>(all: T[], query: { limit?: number; cursor?: string }, most = PAGE_MOST): ReadList<T> {
  const limit = query.limit ?? Math.min(PAGE_DEFAULT, most)
  if (!Number.isInteger(limit) || limit < 1 || limit > most) throw new OperationError(`"limit" is a whole number from 1 to ${most}`)
  const start = query.cursor === undefined ? 0 : Number(query.cursor)
  if (!Number.isInteger(start) || start < 0) throw new OperationError('"cursor" is not one this document gave')
  const end = start + limit
  return { records: all.slice(start, end), total: all.length, ...(end < all.length ? { next: String(end) } : {}) }
}

function rowOf(doc: Y.Doc, record: { id: string }): ReadRow {
  const item = records.getRecord(doc, record.id)!
  return { id: item.id, name: recordTitle(doc, item), ...(item.under === null ? {} : { under: item.under }) }
}

/**
 * Read a document a page at a time. A table reads as its records in full, and
 * a page of a view as the records and fields that page shows. One record
 * reads with all its values and, for each of its lists and each field that
 * points at it, the names and ids of the first records there.
 */
export function readPaged(doc: Y.Doc, query: PageQuery = {}): ReadList<ReadRecord> | ReadPage {
  const { limit, cursor, ...which } = query
  if (which.record !== undefined) {
    const [record] = readRecords(doc, which)
    const item = records.getRecord(doc, which.record)!
    const lists: ReadPage['lists'] = {}
    for (const field of records.listFields(doc, item.parent?.field ?? null, { includeHidden: true })) {
      if (field.kind !== 'list') continue
      lists[field.id] = paged(records.listRecords(doc, { record: item.id, field: field.id }).map((each) => rowOf(doc, each)), {}, PAGE_LIST)
    }
    const referring: NonNullable<ReadPage['referring']> = {}
    for (const field of records.referringFields(doc, item.parent?.field ?? null)) {
      referring[field.id] = paged(records.referrers(doc, field.id, item.id).map((each) => rowOf(doc, each)), {}, PAGE_LIST)
    }
    return { ...record!, name: recordTitle(doc, item), lists, ...(Object.keys(referring).length > 0 ? { referring } : {}) }
  }
  return paged(readRecords(doc, which), { limit, cursor })
}

export interface ChangeContext {
  /** The people a person field may name, by account id, with the name to remember them by. */
  people?: Record<string, string>
}

export interface Created {
  /** The position in the list of changes of the one that made this. */
  change: number
  as?: string
  id: string
}

type Args = Record<string, unknown>

/** What a list of changes carries from one change to the next. */
interface Making extends ChangeContext {
  /** The ids created so far under the names their changes gave them. */
  named: Map<string, string>
}

function text(args: Args, key: string): string {
  const value = args[key]
  if (typeof value !== 'string') throw new OperationError(`"${key}" must be a string`)
  return value
}

function optionalText(args: Args, key: string): string | undefined {
  return args[key] === undefined ? undefined : text(args, key)
}

function nullableText(args: Args, key: string): string | null | undefined {
  return args[key] === null ? null : optionalText(args, key)
}

function optionalFlag(args: Args, key: string): boolean | undefined {
  const value = args[key]
  if (value !== undefined && typeof value !== 'boolean') throw new OperationError(`"${key}" must be true or false`)
  return value
}

function optionalIndex(args: Args, key: string): number | undefined {
  const value = args[key]
  if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < 0)) {
    throw new OperationError(`"${key}" must be a position counted from 0`)
  }
  return value as number | undefined
}

function object(value: unknown, what: string): Args {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new OperationError(`${what} must be an object`)
  return value as Args
}

function settingsFrom(raw: unknown): ViewSettings {
  const given = object(raw, '"settings"')
  const parsed = parseSettings(JSON.stringify({ ...NO_SETTINGS, ...given }))
  const count = (list: unknown) => (Array.isArray(list) ? list.length : 0)
  if (parsed.filters.length !== count(given.filters) || parsed.sorts.length !== count(given.sorts)) {
    throw new OperationError('a filter or sort in "settings" is not one a view understands')
  }
  return parsed
}

function parentOf(args: Args): RecordItem['parent'] {
  const table = optionalText(args, 'table')
  if (table !== undefined) {
    if (args.parent !== undefined && args.parent !== null) throw new OperationError('give "table" or "parent", not both')
    return records.inTable(table)
  }
  if (args.parent === undefined || args.parent === null) return null
  const parent = object(args.parent, '"parent"')
  return { record: text(parent, 'record'), field: text(parent, 'field') }
}

/** Store one value the way its field's kind is stored. */
function put(doc: Y.Doc, recordId: string, fieldId: string, value: unknown, context: Making): void {
  const field = records.getField(doc, fieldId)
  if (!field) throw new OperationError(`no field ${fieldId}`)
  switch (field.kind) {
    case 'choice':
    case 'reference':
      return records.setValue(doc, recordId, fieldId, resolve(value, context.named) as Value)
    case 'richtext':
      if (value !== null && typeof value !== 'string') throw new OperationError(`field ${fieldId} takes Markdown`)
      writeMarkdown(records.richText(doc, recordId, fieldId), value ?? '')
      return
    case 'person': {
      if (value === null) return records.setPerson(doc, recordId, fieldId, null)
      const name = typeof value === 'string' ? context.people?.[value] : undefined
      if (name === undefined) throw new OperationError(`field ${fieldId} takes the account id of a member of this collection`)
      return records.setPerson(doc, recordId, fieldId, { id: value as string, name })
    }
    case 'schedule': {
      if (value === null) return records.setValue(doc, recordId, fieldId, null)
      const schedule = parseSchedule(JSON.stringify(value))
      if (!schedule) throw new OperationError(`field ${fieldId} takes a schedule: { start, repeat, until?, time?, zone? }`)
      return records.setValue(doc, recordId, fieldId, formatSchedule(schedule))
    }
    case 'relation':
      throw new OperationError(`field ${fieldId} is a relation: use add_link and remove_link`)
    case 'list':
      throw new OperationError(`field ${fieldId} is a list: use add_record with "parent"`)
    case 'counter':
      throw new OperationError(`field ${fieldId} is a counter: use count`)
    case 'calculated':
      throw new OperationError(`field ${fieldId} is calculated and cannot be set`)
    default:
      return records.setValue(doc, recordId, fieldId, value as Value)
  }
}

function putAll(doc: Y.Doc, recordId: string, values: unknown, context: Making): void {
  for (const [fieldId, value] of Object.entries(object(values, '"values"'))) put(doc, recordId, fieldId, value, context)
}

/** Make one change, returning the id of what it created, if anything. */
function make(doc: Y.Doc, op: string, args: Args, context: Making): string | null {
  switch (op) {
    case 'add_table': {
      const table = records.addTable(doc, text(args, 'name'))
      if (optionalFlag(args, 'shown') === false) records.setTableShown(doc, table.id, false)
      return table.id
    }
    case 'change_table': {
      const id = text(args, 'table')
      const name = optionalText(args, 'name')
      if (name !== undefined) records.renameTable(doc, id, name)
      const shown = optionalFlag(args, 'shown')
      if (shown !== undefined) records.setTableShown(doc, id, shown)
      if (name === undefined && shown === undefined) throw new OperationError('give "name", "shown" or both')
      return null
    }
    case 'delete_table':
      records.deleteTable(doc, text(args, 'table'))
      return null
    case 'name_records_by':
      records.setNameField(doc, nullableText(args, 'of') ?? null, text(args, 'field'))
      return null
    case 'add_field': {
      if (args.table !== undefined && args.parent !== undefined) throw new OperationError('give "table" or "parent", not both')
      const field = records.addField(doc, { name: text(args, 'name'), kind: text(args, 'kind') as FieldKind, parent: optionalText(args, 'table') ?? nullableText(args, 'parent') ?? null })
      if (args.choices !== undefined) {
        if (!Array.isArray(args.choices) || args.choices.some((name) => typeof name !== 'string')) throw new OperationError('"choices" must be a list of names')
        for (const name of args.choices as string[]) records.addChoice(doc, field.id, name)
      }
      changeField(doc, field.id, args)
      return field.id
    }
    case 'change_field': {
      const id = text(args, 'field')
      const name = optionalText(args, 'name')
      if (name !== undefined) records.renameField(doc, id, name)
      const index = optionalIndex(args, 'index')
      if (index !== undefined) records.moveField(doc, id, index)
      changeField(doc, id, args)
      return null
    }
    case 'delete_field': {
      const id = text(args, 'field')
      if (!records.getField(doc, id)) throw new OperationError(`no field ${id}`)
      records.deleteField(doc, id)
      return null
    }
    case 'add_choice':
      return records.addChoice(doc, text(args, 'field'), text(args, 'name')).id
    case 'rename_choice':
      records.renameChoice(doc, text(args, 'choice'), text(args, 'name'))
      return null
    case 'delete_choice':
      records.deleteChoice(doc, text(args, 'choice'))
      return null
    case 'add_view': {
      const view = records.addView(doc, text(args, 'name'))
      if (args.settings !== undefined) records.setViewSettings(doc, view.id, settingsFrom(args.settings))
      return view.id
    }
    case 'change_view': {
      const id = text(args, 'view')
      const name = optionalText(args, 'name')
      if (name !== undefined) records.renameView(doc, id, name)
      if (args.settings !== undefined) records.setViewSettings(doc, id, settingsFrom(args.settings))
      return null
    }
    case 'delete_view':
      records.deleteView(doc, text(args, 'view'))
      return null
    case 'settle_conflict': {
      const place = { map: text(args, 'map'), id: text(args, 'id'), key: text(args, 'key') }
      const open = listCollisions(doc).find((each) => each.map === place.map && each.id === place.id && each.key === place.key)
      if (!open) throw new OperationError('no conflict is open there')
      const kept = open.candidates.find((each) => JSON.stringify(each.value) === JSON.stringify(args.value ?? null))
      if (!kept) throw new OperationError('"value" must be one of the conflict\'s candidates')
      settleCollision(doc, place, kept.value)
      return null
    }
    case 'set_screen': {
      const screen = parseScreen(object(args.screen, '"screen"'))
      if (!screen) throw new OperationError(`"screen" needs a "kind", one of ${SCREEN_KINDS.join(', ')}`)
      screens.setScreen(doc, text(args, 'id'), screen)
      return null
    }
    case 'delete_screen':
      screens.deleteScreen(doc, text(args, 'id'))
      return null
    case 'add_lens':
      return screens.addLens(doc, text(args, 'name'), optionalText(args, 'copyOf'))
    case 'change_lens': {
      const id = text(args, 'lens')
      const name = optionalText(args, 'name')
      if (name !== undefined) screens.renameLens(doc, id, name)
      if (typeof args.index === 'number') screens.moveLens(doc, id, args.index)
      return null
    }
    case 'delete_lens':
      screens.deleteLens(doc, text(args, 'lens'))
      return null
    case 'set_start':
      screens.setStart(doc, text(args, 'screen'))
      return null
    case 'set_level': {
      const list = text(args, 'list')
      const given = object(args.settings, '"settings"')
      if (given.layout !== undefined && !LEVEL_LAYOUTS.includes(given.layout as LevelSettings['layout'])) throw new OperationError(`"layout" is one of ${LEVEL_LAYOUTS.join(', ')}`)
      records.setLevel(doc, list, parseLevel(JSON.stringify({ ...DEFAULT_LEVEL, ...records.getLevel(doc, list), ...given })))
      return null
    }
    case 'add_record': {
      const record = records.addRecord(doc, { parent: parentOf(args), under: nullableText(args, 'under') ?? null })
      if (args.values !== undefined) putAll(doc, record.id, args.values, context)
      if (args.items !== undefined) addItems(doc, record.id, args.items, context)
      return record.id
    }
    case 'set_values':
      if (!records.getRecord(doc, text(args, 'record'))) throw new OperationError(`no record ${text(args, 'record')}`)
      putAll(doc, text(args, 'record'), args.values, context)
      return null
    case 'move_record': {
      const id = text(args, 'record')
      const under = nullableText(args, 'under')
      if (under !== undefined) records.moveUnder(doc, id, under)
      const index = optionalIndex(args, 'index')
      if (index !== undefined) records.moveRecord(doc, id, index)
      if (under === undefined && index === undefined) throw new OperationError('give "under", "index" or both')
      return null
    }
    case 'delete_record': {
      const id = text(args, 'record')
      if (!records.getRecord(doc, id)) throw new OperationError(`no record ${id}`)
      records.deleteRecord(doc, id)
      return null
    }
    case 'count':
      records.countBy(doc, text(args, 'record'), text(args, 'field'), args.by as number)
      return null
    case 'add_link': {
      const [field, from, to] = [text(args, 'field'), text(args, 'from'), text(args, 'to')]
      records.addLink(doc, field, from, to)
      const index = optionalIndex(args, 'index')
      if (index !== undefined) records.moveLink(doc, field, from, to, index)
      return null
    }
    case 'move_link': {
      const index = optionalIndex(args, 'index')
      if (index === undefined) throw new OperationError('"index" must be a position counted from 0')
      records.moveLink(doc, text(args, 'field'), text(args, 'from'), text(args, 'to'), index)
      return null
    }
    case 'remove_link':
      records.removeLink(doc, text(args, 'field'), text(args, 'from'), text(args, 'to'))
      return null
    case 'set_outcome': {
      const state = text(args, 'state')
      if (state !== 'done' && state !== 'skipped' && state !== 'open') throw new OperationError('"state" is done, skipped or open')
      const on = optionalText(args, 'on')
      const movedTo = optionalText(args, 'movedTo')
      records.setOutcome(doc, text(args, 'field'), text(args, 'record'), {
        scheduled: text(args, 'scheduled'),
        state,
        ...(on === undefined ? {} : { on }),
        ...(movedTo === undefined ? {} : { movedTo }),
      })
      return null
    }
    case 'clear_outcome':
      records.clearOutcome(doc, text(args, 'field'), text(args, 'record'), text(args, 'scheduled'))
      return null
    case 'write_text':
      writeMarkdown(records.richText(doc, text(args, 'record'), text(args, 'field')), text(args, 'markdown'), optionalText(args, 'base'))
      return null
    case 'edit_text': {
      const fragment = records.richText(doc, text(args, 'record'), text(args, 'field'))
      const current = readMarkdown(fragment)
      const find = text(args, 'find')
      const found = find === '' ? 0 : current.split(find).length - 1
      if (found !== 1) throw new OperationError(`"find" must match exactly one place in the text, and it matches ${found}`)
      writeMarkdown(fragment, current.replace(find, () => text(args, 'replace')), current)
      return null
    }
    default:
      throw new OperationError(`unknown operation "${op}"`)
  }
}

/** Fill a new record's lists: `items` is { list field id: [{ values?, items? }] }, to any depth. */
function addItems(doc: Y.Doc, recordId: string, items: unknown, context: Making): void {
  for (const [field, list] of Object.entries(object(items, '"items"'))) {
    if (!Array.isArray(list)) throw new OperationError(`"items" gives a list of records for field ${field}`)
    for (const raw of list) {
      const item = object(raw, 'an item')
      const record = records.addRecord(doc, { parent: { record: recordId, field } })
      if (item.values !== undefined) putAll(doc, record.id, item.values, context)
      if (item.items !== undefined) addItems(doc, record.id, item.items, context)
    }
  }
}

function changeField(doc: Y.Doc, id: string, args: Args): void {
  const kind = optionalText(args, 'kind')
  if (kind !== undefined && kind !== records.getField(doc, id)?.kind) records.setFieldKind(doc, id, kind as FieldKind)
  const hidden = optionalFlag(args, 'hidden')
  if (hidden !== undefined) records.setFieldHidden(doc, id, hidden)
  const unique = optionalFlag(args, 'unique')
  if (unique !== undefined) records.setFieldUnique(doc, id, unique)
  const required = optionalFlag(args, 'required')
  const description = optionalText(args, 'description')
  const preset = args.default as records.Value | undefined
  if (preset !== undefined && preset !== null && !['string', 'number', 'boolean'].includes(typeof preset)) throw new OperationError('"default" must be a value or null')
  const limits = args.limits === undefined ? undefined : args.limits === null ? null : (object(args.limits, '"limits"') as Limits)
  if (required !== undefined || description !== undefined || preset !== undefined || limits !== undefined) {
    records.setFieldRules(doc, id, { ...(required !== undefined ? { required } : {}), ...(description !== undefined ? { description } : {}), ...(preset !== undefined ? { defaultValue: preset } : {}), ...(limits !== undefined ? { limits } : {}) })
  }
  const noLoops = optionalFlag(args, 'noLoops')
  if (noLoops !== undefined) records.setFieldNoLoops(doc, id, noLoops)
  const listed = optionalFlag(args, 'listed')
  if (listed !== undefined) records.setFieldListed(doc, id, listed)
  const target = nullableText(args, 'target')
  if (target !== undefined) records.setFieldTarget(doc, id, target)
  if (args.calc !== undefined) {
    const calc = object(args.calc, '"calc"')
    records.setCalculation(doc, id, { over: text(calc, 'over'), sum: nullableText(calc, 'sum') ?? null })
  }
}

// What a person wrote stays as written even when it happens to look like a
// name given earlier in the same list of changes.
const WRITTEN = new Set(['name', 'markdown', 'base', 'find', 'replace', 'as', 'choices'])

/**
 * Swap each `@name` for the id an earlier change created under that name.
 * In `items` the list field ids are swapped too. Inside `values` only the field ids are swapped here: whether a value is an
 * id or someone's words depends on its field, so `put` decides.
 */
function resolve(value: unknown, named: Map<string, string>): unknown {
  if (typeof value === 'string') return (value.startsWith('@') && named.get(value.slice(1))) || value
  if (Array.isArray(value)) return value.map((each) => resolve(each, named))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => {
      if (key === 'values' && typeof each === 'object' && each !== null) {
        return [key, Object.fromEntries(Object.entries(each).map(([field, held]) => [resolve(field, named), held]))]
      }
      // What a screen narrows by is keyed by field id too, and may hold a record's id.
      if (key === 'where' && typeof each === 'object' && each !== null && !Array.isArray(each)) {
        return [key, Object.fromEntries(Object.entries(each).map(([field, held]) => [resolve(field, named), resolve(held, named)]))]
      }
      if (key === 'items' && typeof each === 'object' && each !== null && !Array.isArray(each)) {
        return [key, Object.fromEntries(Object.entries(each).map(([list, items]) => [resolve(list, named), resolve(items, named)]))]
      }
      return [key, WRITTEN.has(key) ? each : resolve(each, named)]
    }),
  )
}

const MOST_CHANGES = 500

/**
 * Make a list of changes to a document, all of them or none. Each is checked
 * as the app's own edits are; the first that cannot be made stops the list and
 * leaves the document as it was. A change that creates something may name it
 * with `as`, and later changes in the list refer to it as `@name`.
 */
export function applyChanges(doc: Y.Doc, changes: unknown, context: ChangeContext = {}): Created[] {
  if (!Array.isArray(changes) || changes.length === 0) throw new OperationError('give at least one change')
  if (changes.length > MOST_CHANGES) throw new OperationError(`at most ${MOST_CHANGES} changes at a time`)

  // Yjs cannot roll a document back, so the changes are made to a copy and
  // only what the copy gained is carried over.
  const draft = new Y.Doc()
  Y.applyUpdate(draft, Y.encodeStateAsUpdate(doc))
  const named = new Map<string, string>()
  const created: Created[] = []
  try {
    changes.forEach((raw, change) => {
      let op = '?'
      try {
        const args = resolve(object(raw, 'a change'), named) as Args
        op = text(args, 'op')
        const as = optionalText(args, 'as')
        const id = draft.transact(() => make(draft, op, args, { ...context, named }))
        if (id !== null) created.push({ change, ...(as === undefined ? {} : { as }), id })
        if (id !== null && as !== undefined) named.set(as, id)
      } catch (err) {
        if (err instanceof OperationError || err instanceof SchemaError || err instanceof TextConflict) {
          throw new OperationError(`change ${change} (${op}): ${err.message}`)
        }
        throw err
      }
    })
    // Screens may be set in any order, so what they name is checked once they are all in.
    const missing = screens.readScreens(draft).stored ? screens.missingScreens(draft) : []
    if (missing.length > 0 && changes.some((raw) => ['set_screen', 'delete_screen'].includes((raw as Args).op as string))) {
      throw new OperationError(`a screen names one that does not exist: ${missing.join(', ')}`)
    }
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(draft, Y.encodeStateVector(doc)))
  } finally {
    draft.destroy()
  }
  return created
}
