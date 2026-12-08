import * as Y from 'yjs'
import { nextDue, parseSchedule, formatSchedule, type Outcome, type Schedule } from '../lib/schedule'
import { filtered, NO_SETTINGS, parseSettings, sorter, type ViewSettings } from '../lib/view'
import { listCollisions, settleCollision, type Collision } from './collisions'
import { readMarkdown, TextConflict, writeMarkdown } from './markdown'
import type { BlockProps } from '../lib/block'
import { handedOn, parseScreen, refined, SCREEN_KINDS, type Passed, type Screen } from '../lib/screen'
import type { Limits } from '../lib/rules'
import { lossSummary } from '../lib/delete-prompt'
import * as records from './records'
import * as blocks from './blocks'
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
  calc?: records.Calculation
  choices?: { id: string; name: string }[]
  /** On a reference field that has been pointed somewhere: the table whose records it holds one of, or null for the document's own. */
  target?: string | null
  /** On a reference field whose records are listed on the page of the record they point at. */
  listed?: true
  /** On a reference field whose record belongs to the record it points at, and is deleted with it. */
  owned?: true
  /** On a reference field that holds any number of records, where it otherwise holds one. */
  several?: true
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
  /** The tables the document keeps beside its own records, each with the text field its records are named by. */
  tables: { id: string; name: string; shown: boolean; nameBy?: string; fields: FieldShape[] }[]
  /** What the document shows: the screen it opens on and every screen by id. `stored` false means they are worked out from the levels, until one is set. */
  screens: { start: string | null; stored: boolean; byId: Record<string, Screen> }
  /** The document's named views, in the order they are offered, each with the screen it opens on. The document opens on the first. */
  lenses: { id: string; name: string; start: string | null }[]
  /** The document's blocks, each straight before what it holds and the blocks in one holder in their order. Where there are any, they are what the document shows, and its screens and lenses are not drawn. */
  blocks: (BlockProps & { id: string; in: string | null })[]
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
    ...(field.calc ? { calc: field.calc } : {}),
    ...(field.kind === 'choice' ? { choices: records.listChoices(doc, field.id).map(({ id, name }) => ({ id, name })) } : {}),
    ...(field.target ? { target: field.target.level } : {}),
    ...(field.kind === 'reference' && field.listed ? { listed: true as const } : {}),
    ...(field.owned ? { owned: true as const } : {}),
    ...(field.several ? { several: true as const } : {}),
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
    tables: records.listTables(doc).map(({ id, name, shown }) => ({ id, name, shown, ...namedBy(doc, id), fields: shapesUnder(doc, id) })),
    screens: { start: shown.start, stored: shown.stored, byId: Object.fromEntries(shown.byId) },
    lenses: screens.listLenses(doc).map(({ id, name, start }) => ({ id, name, start })),
    blocks: blocks.outlineBlocks(doc).map(({ order: _order, ...block }) => block),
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

function outlineOf(doc: Y.Doc, level: string | null): OutlineLevel {
  const fields = records.listFields(doc, level, { includeHidden: true })
  return {
    ...namedBy(doc, level),
    fields: fields.map((field) => ({
      id: field.id,
      name: field.name,
      kind: field.kind,
      ...(field.hidden ? { hidden: true as const } : {}),
      ...(field.kind === 'choice' ? { choices: records.listChoices(doc, field.id).length } : {}),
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
  /** By field id: what is stored under a field whose kind it does not fit, left by a change of kind until someone writes or clears the field. */
  unfit?: Record<string, Value>
  /** By field id: the values people set without seeing each other's, none of them the record's until the field is written. */
  conflicts?: Record<string, { value: Value; by?: string }[]>
  /** By field id. Text is Markdown, a reference that holds several is the ids it points at, a schedule is its pattern. */
  values: Record<string, ReadValue>
  /** For each schedule field with a pattern: the next date that is neither done nor skipped, or null when it has run out. */
  due?: Record<string, string | null>
  /** For each schedule field: what has been recorded about its occurrences. */
  outcomes?: Record<string, Outcome[]>
}

export interface RecordQuery {
  /** A table, to read its records. The document's own records when left out. */
  table?: string
  /** A saved view whose filters, sorts and hidden fields to apply. The document's own records only. */
  view?: string
  /** A page of many records, to read what it shows: its table's records that pass its filters, in its order, with the fields it names. */
  page?: string
  /** Read just this record, wherever it sits. With `block`, the record that block is handed. */
  record?: string
  /** A table or list block, to read what it shows: its table's records that pass its filters and those of the blocks around it, in its order, with the fields it shows. A text block reads as its words. */
  block?: string
}

function describe(doc: Y.Doc, record: RecordItem, fields: Field[]): ReadRecord {
  const values: Record<string, ReadValue> = {}
  const due: Record<string, string | null> = {}
  const outcomes: Record<string, Outcome[]> = {}
  for (const field of fields) {
    if (field.kind === 'richtext') {
      const markdown = readMarkdown(records.richText(doc, record.id, field.id))
      if (markdown !== '') values[field.id] = markdown
    } else if (field.several) {
      const targets = record.links?.[field.id]
      if (targets) values[field.id] = targets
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
    ...(record.unfit ? { unfit: record.unfit } : {}),
    ...(record.conflicts
      ? { conflicts: Object.fromEntries(Object.entries(record.conflicts).map(([field, candidates]) => [field, candidates.map(({ value, by }) => ({ value, ...(by === null ? {} : { by }) }))])) }
      : {}),
    values,
    ...(Object.keys(due).length > 0 ? { due } : {}),
    ...(Object.keys(outcomes).length > 0 ? { outcomes } : {}),
  }
}

// What a block shows: its table's records narrowed to those pointing at the record it is handed, passing its filters
// and those of every block it sits in, in its order, with the fields it shows.
function shownBy(doc: Y.Doc, id: string, handed: string | undefined): ReadRecord[] {
  const all = blocks.listBlocks(doc)
  const block = all.find((each) => each.id === id)
  if (!block) throw new OperationError(`no block ${id}`)
  if (block.kind !== 'table' && block.kind !== 'list') throw new OperationError(`block ${id} is a ${block.kind} block, which lists no records`)
  const every = records.listFields(doc, block.of, { includeHidden: true })
  let listed = records.listRecords(doc, records.inTable(block.of))
  if (block.through) {
    if (handed === undefined) throw new OperationError(`block ${id} shows the records that point at the record it is handed: give that record as "record"`)
    if (!records.getRecord(doc, handed)) throw new OperationError(`no record ${handed}`)
    listed = listed.filter((record) => records.holds(record, block.through!, handed))
  }
  const around: Passed[] = []
  for (let at = block.in === null ? undefined : all.find((each) => each.id === block.in); at; at = at.in === null ? undefined : all.find((each) => each.id === at!.in)) {
    if (at.kind === 'record' || at.kind === 'stack' || at.kind === 'tabs') around.unshift(at)
  }
  const { filters, sort } = refined(around.reduce<Passed | undefined>((outer, own) => handedOn(outer, own), undefined), block, (field) => every.some((each) => each.id === field))
  const choiceOrder = Object.fromEntries(every.filter((field) => field.kind === 'choice').map((field) => [field.id, records.listChoices(doc, field.id).map((choice) => choice.id)]))
  listed = filtered(listed, filters, every)
  if (sort.length > 0) listed = [...listed].sort(sorter(sort, choiceOrder))
  const named = block.fields === 'all' ? every.filter((field) => !field.hidden).map((field) => field.id) : [...block.fields, ...(block.kind === 'list' && block.tick ? [block.tick] : [])]
  return listed.map((record) => describe(doc, record, every.filter((field) => named.includes(field.id))))
}

export function readRecords(doc: Y.Doc, query: RecordQuery = {}): ReadRecord[] {
  if (query.page !== undefined && (query.record !== undefined || query.table !== undefined || query.view !== undefined)) throw new OperationError('give "page" on its own: it says whose records to read')
  if (query.block !== undefined) {
    if (query.page !== undefined || query.table !== undefined || query.view !== undefined) throw new OperationError('give "block" on its own, or with the "record" it is handed')
    return shownBy(doc, query.block, query.record)
  }
  let parent: RecordItem['parent'] = null
  let listed: RecordItem[]
  if (query.record !== undefined) {
    const record = records.getRecord(doc, query.record)
    if (!record) throw new OperationError(`no record ${query.record}`)
    parent = record.parent
    listed = [record]
  } else {
    if (query.table !== undefined) {
      if (!records.listTables(doc).some((table) => table.id === query.table)) throw new OperationError(`no table ${query.table}`)
      parent = records.inTable(query.table)
    }
    listed = records.listRecords(doc, parent)
  }

  let fields = records.listFields(doc, parent?.field ?? null, { includeHidden: true })
  if (query.view !== undefined) {
    if (parent !== null) throw new OperationError("a view arranges the document's own records only")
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
    listed = filtered(listed.filter((record) => held.every(([field, value]) => records.holds(record, field, value))), page.filters ?? [], fields)
    if (page.sort?.length) listed = [...listed].sort(sorter(page.sort, choiceOrder))
    const named = page.kind === 'table' ? page.columns : [...page.row.map((item) => item.field), ...(page.kind === 'checklist' && page.tick ? [page.tick] : [])]
    fields = fields.filter((field) => named.includes(field.id))
  }

  return listed.map((record) => describe(doc, record, fields))
}

/** A pointer to a record listed on another's page: what it is called and the id to read it by. */
export interface ReadRow {
  id: string
  name: string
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

/** One record opened: all its values, and the start of what points at it. */
export interface ReadPage extends ReadRecord {
  name: string
  /** The start of the records that point at this one, by the reference field they do it through. */
  referring?: Record<string, ReadList<ReadRow>>
}

/** The words of a text block, as Markdown. */
export interface ReadText {
  text: string
}

export const PAGE_DEFAULT = 50
export const PAGE_MOST = 200
/** How many of the records pointing at it a record's page starts with. */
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
  return { id: item.id, name: recordTitle(doc, item) }
}

/**
 * Read a document a page at a time. A table reads as its records in full, and
 * a page of a view as the records and fields that page shows. One record
 * reads with all its values and, for each field that points at it, the names
 * and ids of the first records there.
 */
export function readPaged(doc: Y.Doc, query: PageQuery = {}): ReadList<ReadRecord> | ReadPage | ReadText {
  const { limit, cursor, ...which } = query
  if (which.block !== undefined) {
    if (blocks.getBlock(doc, which.block)?.kind === 'text') return { text: readMarkdown(blocks.blockText(doc, which.block)) }
    return paged(readRecords(doc, which), { limit, cursor })
  }
  if (which.record !== undefined) {
    const [record] = readRecords(doc, which)
    const item = records.getRecord(doc, which.record)!
    const referring: NonNullable<ReadPage['referring']> = {}
    for (const field of records.referringFields(doc, item.parent?.field ?? null)) {
      referring[field.id] = paged(records.referrers(doc, field.id, item.id).map((each) => rowOf(doc, each)), {}, PAGE_LIST)
    }
    return { ...record!, name: recordTitle(doc, item), ...(Object.keys(referring).length > 0 ? { referring } : {}) }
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

// The text a change is made to: a text block's own words, or a record's formatted text field.
function wordsOf(doc: Y.Doc, args: Args): Y.XmlFragment {
  if (args.block !== undefined) return blocks.blockText(doc, text(args, 'block'))
  return records.richText(doc, text(args, 'record'), text(args, 'field'))
}

// Where a block is put: inside the block "in" names, at the top with null, and left out wherever the operation says.
function holderOf(args: Args): { in?: string | null } {
  if (args.in === null) return { in: null }
  return optionalText(args, 'in') === undefined ? {} : { in: text(args, 'in') }
}

function parentOf(args: Args): RecordItem['parent'] {
  const table = optionalText(args, 'table')
  return table === undefined ? null : records.inTable(table)
}

/** Store one value the way its field's kind is stored. */
function put(doc: Y.Doc, recordId: string, fieldId: string, value: unknown, context: Making): void {
  const field = records.getField(doc, fieldId)
  if (!field) throw new OperationError(`no field ${fieldId}`)
  switch (field.kind) {
    case 'reference':
      if (field.several) return putLinks(doc, recordId, fieldId, resolve(value, context.named))
      return records.setValue(doc, recordId, fieldId, resolve(value, context.named) as Value)
    case 'choice':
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
    case 'counter':
      throw new OperationError(`field ${fieldId} is a counter: use count`)
    case 'calculated':
      throw new OperationError(`field ${fieldId} is calculated and cannot be set`)
    default:
      return records.setValue(doc, recordId, fieldId, value as Value)
  }
}

/** Make a record point at exactly these records, in this order, through a reference field that holds several. */
function putLinks(doc: Y.Doc, recordId: string, fieldId: string, value: unknown): void {
  const wanted = value === null ? [] : value
  if (!Array.isArray(wanted) || wanted.some((id) => typeof id !== 'string')) throw new OperationError(`field ${fieldId} holds several records: give a list of record ids`)
  for (const link of records.listLinks(doc, fieldId)) if (link.from === recordId && !wanted.includes(link.to)) records.removeLink(doc, fieldId, recordId, link.to)
  ;(wanted as string[]).forEach((to, index) => {
    records.addLink(doc, fieldId, recordId, to)
    records.moveLink(doc, fieldId, recordId, to, index)
  })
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
      confirmed(doc, args, { table: text(args, 'table') })
      records.deleteTable(doc, text(args, 'table'))
      return null
    case 'name_records_by':
      records.setNameField(doc, nullableText(args, 'of') ?? null, text(args, 'field'))
      return null
    case 'add_field': {
      const field = records.addField(doc, { name: text(args, 'name'), kind: text(args, 'kind') as FieldKind, parent: optionalText(args, 'table') ?? null })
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
      confirmed(doc, args, { field: id })
      records.deleteField(doc, id)
      return null
    }
    case 'add_choice':
      return records.addChoice(doc, text(args, 'field'), text(args, 'name')).id
    case 'rename_choice':
      records.renameChoice(doc, text(args, 'choice'), text(args, 'name'))
      return null
    case 'delete_choice':
      confirmed(doc, args, { choice: text(args, 'choice') })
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
    case 'add_block':
      return blocks.addBlock(doc, object(args.block, '"block"'), { ...holderOf(args), ...(typeof args.index === 'number' ? { index: args.index } : {}), ...(optionalText(args, 'id') === undefined ? {} : { id: text(args, 'id') }) }).id
    case 'change_block':
      blocks.changeBlock(doc, text(args, 'block'), object(args.set, '"set"'))
      return null
    case 'move_block':
      blocks.moveBlock(doc, text(args, 'block'), { ...holderOf(args), ...(typeof args.index === 'number' ? { index: args.index } : {}) })
      return null
    case 'delete_block':
      blocks.deleteBlock(doc, text(args, 'block'))
      return null
    case 'add_record': {
      const record = records.addRecord(doc, { parent: parentOf(args) })
      if (args.values !== undefined) putAll(doc, record.id, args.values, context)
      return record.id
    }
    case 'set_values':
      if (!records.getRecord(doc, text(args, 'record'))) throw new OperationError(`no record ${text(args, 'record')}`)
      putAll(doc, text(args, 'record'), args.values, context)
      return null
    case 'move_record': {
      const id = text(args, 'record')
      const index = optionalIndex(args, 'index')
      if (index === undefined) throw new OperationError('"index" must be a position counted from 0')
      records.moveRecord(doc, id, index)
      return null
    }
    case 'delete_record': {
      const id = text(args, 'record')
      if (!records.getRecord(doc, id)) throw new OperationError(`no record ${id}`)
      confirmed(doc, args, { record: id })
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
      writeMarkdown(wordsOf(doc, args), text(args, 'markdown'), optionalText(args, 'base'))
      return null
    case 'edit_text': {
      const fragment = wordsOf(doc, args)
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

// A removal that takes what someone filled in is made only when the change says it knows, as a person is asked
// before theirs. The record a delete names is its own to lose and is not counted.
function confirmed(doc: Y.Doc, args: Args, removal: records.Removal): void {
  const loss = records.lossOf(doc, removal)
  const lost = 'trim' in removal ? (loss.values === 0 ? null : `records that keep only the first they point at: ${loss.values}`) : lossSummary(loss)
  if (lost !== null && optionalFlag(args, 'confirm') !== true) throw new OperationError(`it would lose what people filled in (${lost}); repeat it with "confirm": true to go ahead`)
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
  const listed = optionalFlag(args, 'listed')
  if (listed !== undefined) records.setFieldListed(doc, id, listed)
  const owned = optionalFlag(args, 'owned')
  if (owned !== undefined) records.setFieldOwned(doc, id, owned)
  const target = nullableText(args, 'target')
  if (target !== undefined) records.setFieldTarget(doc, id, target)
  const several = optionalFlag(args, 'several')
  if (several === false) confirmed(doc, args, { trim: id })
  if (several !== undefined) records.setFieldSeveral(doc, id, several)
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
 * Inside `values` only the field ids are swapped here: whether a value is an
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
    // Blocks too: one a row opens may be added after the block whose rows open it.
    const unopened = blocks.missingBlocks(draft)
    if (unopened.length > 0 && changes.some((raw) => ['add_block', 'change_block', 'delete_block'].includes((raw as Args).op as string))) {
      throw new OperationError(`a block's rows open one that does not exist: ${unopened.join(', ')}`)
    }
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(draft, Y.encodeStateVector(doc)))
  } finally {
    draft.destroy()
  }
  return created
}
