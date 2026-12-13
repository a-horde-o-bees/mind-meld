import * as Y from 'yjs'
import { nextDue, parseSchedule, formatSchedule, type Outcome, type Schedule } from '../lib/schedule'
import { arrange, sorted } from '../lib/arrange'
import { nest } from '../lib/nest'
import { UNSETTLED, isUnsettled, unsettledIn } from '../lib/unsettled'
import { listPlaceConflicts, settlePlaceConflict, type PlaceConflict } from './place-conflicts'
import { fromMarkdown, readMarkdown, TextConflict, writeMarkdown } from './markdown'
import { handedOn, refined, rowMatches, type BlockConfig, type Passed } from '../lib/block'
import type { Limits } from '../lib/rules'
import { consequenceSaid } from '../lib/delete-prompt'
import { foresee, type Consequence } from './consequences'
import { CHANGE_TOO_LARGE, DOCUMENT_BACKSTOP, DOCUMENT_FULL, DOCUMENT_LIMIT, sizeOf } from './fullness'
import { attempt, type Place } from './rollback'
import * as records from './records'
import * as blocks from './blocks'
import * as saving from './saved-blocks'
import * as restoring from './restore'
import { applyTemplate, TEMPLATES } from './templates'
import { makeId } from '../lib/id'
import { frameIn, recordName, recordTitle, titleIn, type Names } from './rows'
import { RefusedChange, type Field, type FieldKind, type RecordItem, type Value } from './records'

/**
 * The typed layer as plain data: a document's structure and records read out as
 * JSON, and changes described as a list of named operations. An agent, or any
 * interface that is not this app's own code, works with a document only
 * through here, so everything it writes is something every block can read.
 */

export class OperationError extends Error {
  constructor(
    message: string,
    /** Why, without saying which change of a list it was: what a person is shown. */
    readonly reason = message,
  ) {
    super(message)
  }
}

/**
 * A list of changes refused, with nothing made, because some of them do more
 * than what they name: every such consequence of the whole list, for whoever
 * asked to put to a person in words of its own, or to read as data. The same
 * list sent again with `confirm` is made.
 */
export class NeedsAccepting extends OperationError {
  constructor(readonly consequences: Consequence[]) {
    const said = consequences.map((each) => `change ${each.change} (${each.op}), ${consequenceSaid(each)}`).join('. ')
    super(`nothing was changed, because these changes do more than they name. ${said}. Repeat the call with "confirm": true to make them all`, consequences.map(consequenceSaid).join('. '))
  }
}

export interface FieldStructure {
  id: string
  name: string
  kind: FieldKind
  hidden?: true
  unique?: true
  calc?: records.Calculation
  choices?: { id: string; name: string }[]
  /** On a reference field that has been pointed somewhere: the table whose records it holds one of. */
  target?: string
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
  /** The configuration in conflict, each part absent above as if it were not set, since none takes effect until it is settled: their candidates are under the document's `conflicts`. */
  unsettled?: records.FieldConfigPart[]
}

/** How a table's records are named: by the text field `nameBy`, or, while which one is in conflict, by none, with `unsettled` saying so. */
interface Naming {
  nameBy?: string
  unsettled?: records.TableConfigPart[]
}

export interface TableStructure extends Naming {
  id: string
  name: string
  fields: FieldStructure[]
}

export type BlockStructure = BlockConfig & {
  id: string
  in: string | null
  /** On a block wired to a table or field the document does not hold: what it lacks, in words. */
  lacks?: string[]
  /** On a block whose rows open a block the document does not hold, as combining people's changes can leave it. */
  opensMissing?: true
}

export interface DocumentStructure {
  /** The tables the document keeps its records in, each with the text field its records are named by. */
  tables: TableStructure[]
  /** The document's blocks, which are everything it shows, each straight before what it holds and the blocks in one holder in their order. */
  blocks: BlockStructure[]
  /** Names, configuration and places that people set without seeing each other's change. Configuration in conflict takes no effect until it is settled; at a name, a kind or a place `standing` is what holds meanwhile. */
  conflicts?: PlaceConflict[]
}

const conflictsOf = (doc: Y.Doc): { conflicts?: PlaceConflict[] } => {
  const found = listPlaceConflicts(doc)
  return found.length > 0 ? { conflicts: found } : {}
}

function fieldStructure(doc: Y.Doc, field: Field): FieldStructure {
  return {
    id: field.id,
    name: field.name,
    kind: field.kind,
    ...(field.hidden ? { hidden: true as const } : {}),
    ...(field.unique ? { unique: true as const } : {}),
    ...(field.calc ? { calc: field.calc } : {}),
    ...(field.kind === 'choice' ? { choices: records.listChoices(doc, field.id).map(({ id, name }) => ({ id, name })) } : {}),
    ...(field.target?.level ? { target: field.target.level } : {}),
    ...(field.kind === 'reference' && field.listed ? { listed: true as const } : {}),
    ...(field.owned ? { owned: true as const } : {}),
    ...(field.several ? { several: true as const } : {}),
    ...(field.required ? { required: true as const } : {}),
    ...(field.description !== '' ? { description: field.description } : {}),
    ...(field.defaultValue !== null ? { default: field.defaultValue } : {}),
    ...(field.limits ? { limits: field.limits } : {}),
    ...(field.unsettled ? { unsettled: field.unsettled } : {}),
  }
}

function namedBy(doc: Y.Doc, table: string): Naming {
  const field = records.nameField(doc, table)
  return isUnsettled(field) ? { unsettled: ['nameBy'] } : field ? { nameBy: field.id } : {}
}

function fieldStructures(doc: Y.Doc, table: string): FieldStructure[] {
  return records.listFields(doc, table, { includeHidden: true }).map((field) => fieldStructure(doc, field))
}

export function readStructure(doc: Y.Doc): DocumentStructure {
  const held = new Set(blocks.listBlocks(doc).map((block) => block.id))
  return {
    tables: records.listTables(doc).map(({ id, name }) => ({ id, name, ...namedBy(doc, id), fields: fieldStructures(doc, id) })),
    blocks: blocks.blocksTopToBottom(doc).map(({ order: _order, ...block }) => {
      const lacking = saving.lackingOf(doc, block.id)
      return {
        ...block,
        ...(lacking.length > 0 ? { lacks: lacking } : {}),
        ...(blocks.many(block) && block.opens && !held.has(block.opens) ? { opensMissing: true as const } : {}),
      }
    }),
    ...conflictsOf(doc),
  }
}

export interface FieldSummary {
  id: string
  name: string
  kind: FieldKind
  hidden?: true
  /** How many choices a choice field has. Their ids come with the full structure. */
  choices?: number
  target?: string
  /** The configuration in conflict, which takes no effect until it is settled. */
  unsettled?: records.FieldConfigPart[]
}

export interface TableSummary extends Naming {
  id: string
  name: string
  fields: FieldSummary[]
}

/** A block as the summary outlines it: what it is and where it sits, and nothing of its configuration. */
export interface BlockSummary {
  id: string
  kind: BlockConfig['kind']
  name?: string
  in: string | null
}

export interface DocumentSummary {
  tables: TableSummary[]
  /** From the top down, each block straight before what it holds; absent where it has none. */
  blocks?: BlockSummary[]
  conflicts?: PlaceConflict[]
}

function tableSummaryOf(doc: Y.Doc, table: string): Omit<TableSummary, 'id' | 'name'> {
  const fields = records.listFields(doc, table, { includeHidden: true })
  return {
    ...namedBy(doc, table),
    fields: fields.map((field) => ({
      id: field.id,
      name: field.name,
      kind: field.kind,
      ...(field.hidden ? { hidden: true as const } : {}),
      ...(field.kind === 'choice' ? { choices: records.listChoices(doc, field.id).length } : {}),
      ...(field.target?.level ? { target: field.target.level } : {}),
      ...(field.unsettled ? { unsettled: field.unsettled } : {}),
    })),
  }
}

const outlineOf = (doc: Y.Doc): { blocks?: BlockSummary[] } => {
  const outline = blocks.blocksTopToBottom(doc).map((block) => ({ id: block.id, kind: block.kind, ...(block.name ? { name: block.name } : {}), in: block.in }))
  return outline.length > 0 ? { blocks: outline } : {}
}

/**
 * A document's structure at a glance: each table's fields by id, name and kind,
 * the field its records are named by, and its blocks in outline. Enough to
 * find one's way around; choices, what each block shows and the rest come
 * with `readStructure`.
 */
export function readDocumentSummary(doc: Y.Doc): DocumentSummary {
  return {
    tables: records.listTables(doc).map(({ id, name }) => ({ id, name, ...tableSummaryOf(doc, id) })),
    ...outlineOf(doc),
    ...conflictsOf(doc),
  }
}

export type ReadValue = Value | string[] | Schedule

export interface ReadRecord {
  id: string
  /** By field id: what is stored under a field whose kind it does not fit, left by a change of kind until someone writes or clears the field. */
  unfit?: Record<string, Value>
  /** By field id: the values people set without seeing each other's, each with the writer the room recorded setting it, none of them the record's until the field is written. */
  conflicts?: Record<string, { value: Value; by: string }[]>
  /** The fields whose value is unsettled, which are absent from `values`: each field in `conflicts`, and each calculated field worked out from a value in conflict. */
  unsettled?: string[]
  /** By field id. Text is Markdown, a reference that holds several is the ids it points at, a schedule is its pattern. */
  values: Record<string, ReadValue>
  /** For each schedule field with a pattern: the next date that is neither done nor skipped, or null when it has run out. */
  due?: Record<string, string | null>
  /** For each schedule field: what has been recorded about its occurrences. */
  outcomes?: Record<string, Outcome[]>
}

export interface RecordQuery {
  /** A table, to read its records. */
  table?: string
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
  const unsettled = record.unsettled?.filter((id) => fields.some((field) => field.id === id)) ?? []
  return {
    id: record.id,
    ...(record.unfit ? { unfit: record.unfit } : {}),
    ...(record.conflicts
      ? { conflicts: Object.fromEntries(Object.entries(record.conflicts).map(([field, candidates]) => [field, candidates.map(({ value, by }) => ({ value, by }))])) }
      : {}),
    ...(unsettled.length > 0 ? { unsettled } : {}),
    values,
    ...(Object.keys(due).length > 0 ? { due } : {}),
    ...(Object.keys(outcomes).length > 0 ? { outcomes } : {}),
  }
}

/** What a block shows, and apart the records it could not place because a value it reads to place them is unsettled. */
export interface BlockRead {
  records: ReadRecord[]
  unplaced: ReadRecord[]
}

// What a block shows: its table's records narrowed to those pointing at the record it is handed, passing its filters
// and those of every block it sits in, in its order, with the fields it shows. An upcoming block shows the records
// that have a schedule in its field, each with what it is called and that schedule: what is due is read from it.
// Apart, the records it could not place, as the app draws them apart: see `arrange`.
export function readBlock(doc: Y.Doc, id: string, handed?: string): BlockRead {
  const all = blocks.listBlocks(doc)
  const block = all.find((each) => each.id === id)
  if (!block) throw new OperationError(`no block ${id}`)
  if (!blocks.many(block)) throw new OperationError(`block ${id} is a ${block.kind} block, which lists no records`)
  const every = records.listFields(doc, block.of, { includeHidden: true })
  const through = block.through
  if (through) {
    if (handed === undefined) throw new OperationError(`block ${id} shows the records that point at the record it is handed: give that record as "record"`)
    if (!records.getRecord(doc, handed)) throw new OperationError(`no record ${handed}`)
  }
  const around: Passed[] = []
  for (let at = block.in === null ? undefined : all.find((each) => each.id === block.in); at; at = at.in === null ? undefined : all.find((each) => each.id === at!.in)) {
    if (at.kind === 'record' || at.kind === 'stack' || at.kind === 'tabs' || at.kind === 'columns') around.unshift(at)
  }
  const { filters, sort, groupBy } = refined(around.reduce<Passed | undefined>((outer, own) => handedOn(outer, own), undefined), block, (field) => every.some((each) => each.id === field))
  const choiceOrder = Object.fromEntries(every.filter((field) => field.kind === 'choice').map((field) => [field.id, records.listChoices(doc, field.id).map((choice) => choice.id)]))
  const nestBy = block.kind === 'upcoming' ? undefined : every.find((field) => field.id === block.nestBy && field.id !== through && records.nests(field))?.id
  // Nested, a record keeps the records above one that passes, and one set apart takes those under it along.
  const arranged = arrange(nest(records.listRecords(doc, records.inTable(block.of)), nestBy), {
    ...(through ? { through: (record: RecordItem) => records.holds(record, through, handed!) } : {}),
    filters,
    fields: every,
    sort,
    groupBy: block.kind === 'upcoming' ? [] : groupBy.filter((field) => field !== through),
    nestBy,
    ...(block.kind === 'upcoming' ? { schedule: block.field } : {}),
  })
  const placed = sorted(arranged.placed, sort, choiceOrder).placed
  const apart = arranged.unplaced
  if (block.kind === 'upcoming') {
    const named = records.nameField(doc, block.of)
    const called = isUnsettled(named) ? undefined : named?.id
    const shows = every.filter((field) => field.id === called || field.id === block.field)
    const field = block.field
    // Read first: a schedule that cannot be read is left out of a record's values, and is nothing coming.
    return { records: placed.map((record) => describe(doc, record, shows)).filter((read) => read.values[field] !== undefined), unplaced: apart.map((record) => describe(doc, record, shows)) }
  }
  const named = block.fields === 'all' ? every.filter((field) => !field.hidden).map((field) => field.id) : [...block.fields, ...(block.kind === 'list' && block.tick ? [block.tick] : [])]
  const shows = every.filter((field) => named.includes(field.id))
  return { records: placed.map((record) => describe(doc, record, shows)), unplaced: apart.map((record) => describe(doc, record, shows)) }
}

export function readRecords(doc: Y.Doc, query: RecordQuery = {}): ReadRecord[] {
  if (query.block !== undefined) {
    if (query.table !== undefined) throw new OperationError('give "block" on its own, or with the "record" it is handed')
    return readBlock(doc, query.block, query.record).records
  }
  if (query.record !== undefined) {
    const record = records.getRecord(doc, query.record)
    if (!record) throw new OperationError(`no record ${query.record}`)
    return [describe(doc, record, records.listFields(doc, record.parent?.field ?? null, { includeHidden: true }))]
  }
  if (query.table === undefined) throw new OperationError('give "table", "record" or "block": it says which records to read')
  if (!records.listTables(doc).some((table) => table.id === query.table)) throw new OperationError(`no table ${query.table}`)
  const fields = records.listFields(doc, query.table, { includeHidden: true })
  return records.listRecords(doc, records.inTable(query.table)).map((record) => describe(doc, record, fields))
}

/** A pointer to a record listed on another's page: what it is called and the id to read it by. */
export interface ReadRow {
  id: string
  name: string
  /** On a record whose name is unsettled, where `name` stands in for one. */
  nameUnsettled?: true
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
  /** The records it could not place because a value it reads to place them is unsettled, all of them on every page. */
  unplaced?: T[]
}

/** One record opened: all its values, and the start of what points at it. */
export interface ReadPage extends ReadRecord {
  name: string
  /** On a record whose name is unsettled, where `name` stands in for one. */
  nameUnsettled?: true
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

function nameOf(doc: Y.Doc, record: RecordItem): { name: string; nameUnsettled?: true } {
  return { name: recordTitle(doc, record), ...(recordName(doc, record) === UNSETTLED ? { nameUnsettled: true as const } : {}) }
}

function rowOf(doc: Y.Doc, record: RecordItem): ReadRow {
  return { id: record.id, ...nameOf(doc, record) }
}

function withUnplaced<T>(list: ReadList<T>, unplaced: T[]): ReadList<T> {
  return unplaced.length > 0 ? { ...list, unplaced } : list
}

/**
 * Read a document a page at a time. A table reads as its records in full, and
 * a block as the records and fields it shows. One record
 * reads with all its values and, for each field that points at it, the names
 * and ids of the first records there.
 */
export function readPaged(doc: Y.Doc, query: PageQuery = {}): ReadList<ReadRecord> | ReadPage | ReadText {
  const { limit, cursor, ...which } = query
  if (which.block !== undefined) {
    if (blocks.getBlock(doc, which.block)?.kind === 'text') return { text: readMarkdown(blocks.blockText(doc, which.block)) }
    if (which.table !== undefined) throw new OperationError('give "block" on its own, or with the "record" it is handed')
    const read = readBlock(doc, which.block, which.record)
    return withUnplaced(paged(read.records, { limit, cursor }), read.unplaced)
  }
  if (which.record !== undefined) {
    const [record] = readRecords(doc, which)
    const item = records.getRecord(doc, which.record)!
    const referring: NonNullable<ReadPage['referring']> = {}
    for (const field of records.referringFields(doc, item.parent?.field ?? null)) {
      const pointing = records.referrers(doc, field.id, item.id)
      referring[field.id] = withUnplaced(paged(pointing.placed.map((each) => rowOf(doc, each)), {}, PAGE_LIST), pointing.unplaced.map((each) => rowOf(doc, each)))
    }
    return { ...record!, ...nameOf(doc, item), ...(Object.keys(referring).length > 0 ? { referring } : {}) }
  }
  return paged(readRecords(doc, which), { limit, cursor })
}

export interface RecordSearch {
  /** What to look for: each word, in any order and any case, somewhere among a record's values. */
  words: string
  limit?: number
  cursor?: string
}

/** A record that holds every word looked for, with the fields any of them was found in. */
export interface FoundRecord {
  id: string
  table: string
  name: string
  matched: string[]
}

// A box, a schedule's pattern and a document's address show no words of their own.
const WORDLESS = new Set<FieldKind>(['checkbox', 'schedule', 'document'])

/**
 * The records that hold every word looked for, a page at a time, table by
 * table in the tables' order and each table's records in theirs. A value
 * is looked through as the app shows it: a choice, a person and a record
 * referred to by name, formatted text as its words. A value in conflict has
 * none, and a hidden field is looked through like any other.
 */
export function searchRecords(doc: Y.Doc, query: RecordSearch, context: Pick<ChangeContext, 'people'> = {}): ReadList<FoundRecord> {
  const words = typeof query.words === 'string' ? query.words.trim() : ''
  if (words === '') throw new OperationError('give "words": what to look for')
  const sought = words.toLowerCase().split(/\s+/)
  const tables = records.listTables(doc)
  const held = new Map(tables.map((table) => [table.id, records.listRecords(doc, records.inTable(table.id))]))
  const byId = new Map([...held.values()].flat().map((record) => [record.id, record]))
  const choices = new Map<string, records.Choice[]>()
  const names: Names = {
    record: (id) => byId.get(id) ?? null,
    choices: (field) => {
      if (!choices.has(field)) choices.set(field, records.listChoices(doc, field))
      return choices.get(field)!
    },
    nameField: (table) => records.nameField(doc, table),
  }
  const person = (id: string) => context.people?.[id] ?? records.rememberedName(doc, id) ?? 'Former member'
  const shown = (field: Field, record: RecordItem): string[] => {
    if (WORDLESS.has(field.kind) || unsettledIn(record, field.id)) return []
    if (field.kind === 'richtext') {
      const said: string[] = []
      fromMarkdown(readMarkdown(records.richText(doc, record.id, field.id))).forEach((node) => said.push(node.textContent))
      return said
    }
    return frameIn(names, field, record, person)?.parts ?? []
  }
  const found: FoundRecord[] = []
  for (const table of tables) {
    const fields = records.listFields(doc, table.id, { includeHidden: true })
    for (const record of held.get(table.id)!) {
      const said = fields.map((field) => [field.id, shown(field, record)] as const)
      if (!rowMatches(said.flatMap(([, parts]) => parts), words)) continue
      const matched = said.filter(([, parts]) => sought.some((word) => parts.join(' ').toLowerCase().includes(word))).map(([id]) => id)
      found.push({ id: record.id, table: table.id, name: titleIn(names, record), matched })
    }
  }
  return paged(found, query)
}

/** The document as it stood at a version of its history: after the step of that number, or the oldest state history keeps. */
export interface Past {
  /** The version, or only what the restores of one list read of it (`takenFrom`). */
  doc: Y.Doc
  /** When the step was made. Null for the oldest state history keeps, which no step made. */
  at: number | null
  /** Where only part of the version is held: what each record brought back takes with it. */
  belongings?: Map<string, Set<string>>
  /** Where only part of the version is held and it is restored whole: the whole of it, taken apart. */
  whole?: restoring.InParts
}

export interface ChangeContext {
  /** The people a person field may name, by account id, with the name to remember them by. */
  people?: Record<string, string>
  /** The versions a restore may read from, by number. A document cannot travel inside a change, so the caller holds them. */
  past?: (version: number) => Past | undefined
  /** Why the document's collection takes only removals, while it stores all it may. Only whoever holds the collection's figures knows. */
  collectionFull?: string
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

function pastOf(args: Args, context: Making): Past {
  const version = args.version
  if (typeof version !== 'number' || !Number.isSafeInteger(version)) throw new OperationError('"version" must be the number of a version in history')
  if (!context.past) throw new OperationError('no version of this document can be restored from here')
  const found = context.past(version)
  if (!found) throw new OperationError(`there is no version ${version} to restore from`)
  return found
}

function unblocked(why: string | null): void {
  if (why !== null) throw new OperationError(why)
}

// Every field and record belongs to a table, so a change that makes one says which.
function tableOf(args: Args, what: string): string {
  if (args.table === undefined) throw new OperationError(`give "table": ${what} belongs to one`)
  return text(args, 'table')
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
      // Someone who has left the collection keeps the name the document remembers them by.
      const name = typeof value === 'string' ? (context.people?.[value] ?? records.rememberedName(doc, value) ?? undefined) : undefined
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
    case 'add_table':
      return records.addTable(doc, text(args, 'name')).id
    case 'change_table':
      records.renameTable(doc, text(args, 'table'), text(args, 'name'))
      return null
    case 'delete_table':
      records.deleteTable(doc, text(args, 'table'))
      return null
    case 'name_records_by':
      records.setNameField(doc, text(args, 'of'), text(args, 'field'))
      return null
    case 'add_field': {
      const field = records.addField(doc, { name: text(args, 'name'), kind: text(args, 'kind') as FieldKind, parent: tableOf(args, 'a field') })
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
    case 'settle_conflict': {
      if (args.record !== undefined) {
        const [record, field] = [text(args, 'record'), text(args, 'field')]
        const open = records.listConflicts(doc).find((each) => each.record.id === record && each.field.id === field)
        if (!open) throw new OperationError('no conflict is open there')
        const kept = open.candidates.find((each) => JSON.stringify(each.value) === JSON.stringify(args.value ?? null))
        if (!kept) throw new OperationError('"value" must be one of the conflict\'s candidates')
        records.setValue(doc, record, field, kept.value)
        return null
      }
      const place = { map: text(args, 'map'), id: text(args, 'id'), key: text(args, 'key') }
      const open = listPlaceConflicts(doc).find((each) => each.map === place.map && each.id === place.id && each.key === place.key)
      if (!open) throw new OperationError('no conflict is open there')
      const kept = open.candidates.find((each) => JSON.stringify(each.value) === JSON.stringify(args.value ?? null))
      if (!kept) throw new OperationError('"value" must be one of the conflict\'s candidates')
      settlePlaceConflict(doc, place, kept.value)
      return null
    }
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
    case 'duplicate_block': {
      const block = blocks.getBlock(doc, text(args, 'block'))
      if (!block) throw new OperationError(`no block ${text(args, 'block')}`)
      const { saved, wired } = saving.liftBlock(doc, block.id)
      return saving.placeBlock(doc, saved, wired, { in: block.in, index: blocks.blocksIn(doc, block.in).findIndex((each) => each.id === block.id) + 1 })[0]!
    }
    case 'set_origin': {
      const origin = saving.readOrigin(args.origin)
      if (!origin) throw new OperationError('"origin" must be { collection, block, version, filling, pieces }: three strings, an object and a list')
      saving.setOrigin(doc, text(args, 'block'), origin)
      return null
    }
    case 'place_block': {
      const saved = saving.readSaved(args.saved)
      if (!saved) throw new OperationError('"saved" must be the id of a saved block, as read with a collection and saved lists them')
      const texts = (value: unknown, what: string): Record<string, string> => {
        const given = value === undefined ? {} : object(value, what)
        if (!Object.values(given).every((each) => typeof each === 'string')) throw new OperationError(`${what} must hold only strings`)
        return given as Record<string, string>
      }
      const make = args.make === undefined ? [] : Array.isArray(args.make) && args.make.every((each) => typeof each === 'string') ? (args.make as string[]) : null
      if (make === null) throw new OperationError('"make" must be a list of slot ids')
      // Who saved it, as an earlier app or agent said it, is no part of where a copy came from.
      const { by: _by, ...whence } = args.from === undefined ? ({} as Args) : object(args.from, '"from"')
      const { collection, block, version } = texts(whence, '"from"')
      const from = collection !== undefined && block !== undefined && version !== undefined ? { collection, block, version } : undefined
      const replace = optionalText(args, 'replace')
      const unwired = args.unwired === true
      // What the document fills by name, then what filled the copy being replaced, then what the change says.
      const filling = { ...saving.matchSlots(doc, saved), ...(replace === undefined ? {} : saving.originOf(doc, replace)?.filling), ...texts(args.filling, '"filling"') }
      if (replace === undefined) return saving.placeBlock(doc, saved, filling, { ...holderOf(args), ...(typeof args.index === 'number' ? { index: args.index } : {}), ...(from ? { from } : {}), make, unwired })[0]!
      if (!from) throw new OperationError('"replace" is for a copy placed from a saved block, with the newer version of that block')
      return saving.replaceCopy(doc, replace, saved, filling, from, make, unwired)[0]!
    }
    case 'add_record': {
      const record = records.addRecord(doc, { parent: records.inTable(tableOf(args, 'a record')) })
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
      const nestBy = optionalText(args, 'nestBy')
      if (args.among === undefined) {
        if (nestBy !== undefined) throw new OperationError('"nestBy" goes with "among": the rows the record is moved among, top to bottom')
        records.moveRecord(doc, id, index)
        return null
      }
      if (!Array.isArray(args.among) || args.among.some((each) => typeof each !== 'string')) throw new OperationError('"among" must be a list of record ids')
      if (nestBy === undefined) records.moveShown(doc, id, args.among as string[], index)
      else records.moveInOutline(doc, id, args.among as string[], index, nestBy)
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
    case 'apply_template': {
      const key = text(args, 'template')
      const template = TEMPLATES.find((each) => each.key === key)
      if (!template) throw new OperationError(`no template "${key}"`)
      if (blocks.hasStructure(doc)) throw new OperationError('a template is applied only to a document that has no tables, fields or blocks yet')
      applyTemplate(doc, template)
      return null
    }
    case 'restore_version': {
      const past = pastOf(args, context)
      if (past.at === null) throw new OperationError(`version ${String(args.version)} is the oldest state history keeps, which no change made: only the version a change made can be restored whole`)
      restoring.restoreInto(doc, past.whole ?? past.doc, { id: makeId(), of: past.at })
      return null
    }
    case 'restore_record': {
      const past = pastOf(args, context)
      const record = text(args, 'record')
      unblocked(restoring.recordBlocked(doc, past.doc, record))
      restoring.restoreRecord(doc, past.doc, record, past.belongings?.get(record))
      return null
    }
    case 'restore_field': {
      const past = pastOf(args, context)
      const [record, field] = [text(args, 'record'), text(args, 'field')]
      unblocked(restoring.fieldBlocked(doc, past.doc, record, field))
      restoring.restoreField(doc, past.doc, record, field)
      return null
    }
    case 'restore_removed_field': {
      const past = pastOf(args, context)
      const field = text(args, 'field')
      unblocked(restoring.removedFieldBlocked(doc, past.doc, field))
      restoring.restoreRemovedField(doc, past.doc, field)
      return null
    }
    default:
      throw new OperationError(`unknown operation "${op}"`)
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
  const listed = optionalFlag(args, 'listed')
  if (listed !== undefined) records.setFieldListed(doc, id, listed)
  const owned = optionalFlag(args, 'owned')
  if (owned !== undefined) records.setFieldOwned(doc, id, owned)
  const target = optionalText(args, 'target')
  if (target !== undefined) records.setFieldTarget(doc, id, target)
  const several = optionalFlag(args, 'several')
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
      return [key, WRITTEN.has(key) ? each : resolve(each, named)]
    }),
  )
}

const MOST_CHANGES = 500

const RESTORES = new Set(['restore_version', 'restore_record', 'restore_field', 'restore_removed_field'])

function restoredFrom(changes: unknown[]): number[] {
  const named = changes.flatMap((raw) => {
    const change = typeof raw === 'object' && raw !== null ? (raw as Args) : {}
    return RESTORES.has(change.op as string) && Number.isSafeInteger(change.version) ? [change.version as number] : []
  })
  return [...new Set(named)]
}

/** The versions a list of changes restores from, for whoever holds the history to find before the list is made. None for a list that will be refused for its length. */
export function versionsNamed(changes: unknown): number[] {
  if (!Array.isArray(changes) || changes.length > MOST_CHANGES) return []
  return restoredFrom(changes)
}

/**
 * What the restores of a list of changes read of `past`, the version
 * `version`, taken from it so the version can be let go before the list is
 * made: given in its place, the list does exactly what it would with the
 * version itself.
 */
export function takenFrom(past: Past, version: number, changes: unknown, partBytes?: number): Past {
  const wanted: restoring.Wanted[] = []
  const named = (args: Args, key: string) => (typeof args[key] === 'string' ? (args[key] as string) : null)
  for (const raw of Array.isArray(changes) ? changes : []) {
    const args = typeof raw === 'object' && raw !== null ? (raw as Args) : {}
    if (args.version !== version) continue
    const [record, field] = [named(args, 'record'), named(args, 'field')]
    if (args.op === 'restore_version') wanted.push({ kind: 'whole' })
    else if (args.op === 'restore_record' && record !== null) wanted.push({ kind: 'record', record })
    else if (args.op === 'restore_field' && record !== null && field !== null) wanted.push({ kind: 'field', record, field })
    else if (args.op === 'restore_removed_field' && field !== null) wanted.push({ kind: 'removed', field })
  }
  const taken = restoring.take(past.doc, wanted, partBytes)
  return { doc: taken.doc, at: past.at, belongings: taken.belongings, ...(taken.whole ? { whole: taken.whole } : {}) }
}

/** A change refused because the document or its collection has no room for it. Nothing of its list is made. */
export class NoRoom extends OperationError {}

const REMOVALS = new Set(['delete_record', 'delete_field', 'delete_table', 'delete_block', 'delete_choice', 'remove_link', 'clear_outcome'])

const cleared = (value: unknown) => value === null || value === '' || (Array.isArray(value) && value.length === 0)

/**
 * Whether a change only takes something away: deletes a record, field, table,
 * block, choice, link or schedule outcome, clears values, or clears or cuts
 * text. Only such changes are made while a document or its collection is
 * full. Moving and renaming take nothing away.
 */
export function isRemoval(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) return false
  const change = raw as Args
  if (REMOVALS.has(change.op as string)) return true
  switch (change.op) {
    case 'set_values':
      return typeof change.values === 'object' && change.values !== null && Object.values(change.values).every(cleared)
    case 'write_text':
      return change.markdown === ''
    case 'edit_text':
      return change.replace === ''
    default:
      return false
  }
}

/** Whether the call accepts every consequence its changes have. */
export interface Accepting {
  confirm?: boolean
}

/**
 * What a list of changes would come to, answered without making it: refused,
 * with what the refusal of `applyChanges` would carry; held until what it does
 * beyond what it names is accepted; valid and leaving the document as it is;
 * or made, with what it would create.
 */
export type WhatIf =
  | { would: 'refuse'; message: string; reason: string }
  | { would: 'need_accepting'; message: string; reason: string; consequences: Consequence[] }
  | { would: 'change_nothing' }
  | { would: 'go_through'; created: Created[] }

function listOf(changes: unknown): unknown[] {
  if (!Array.isArray(changes) || changes.length === 0) throw new OperationError('give at least one change')
  if (changes.length > MOST_CHANGES) throw new OperationError(`at most ${MOST_CHANGES} changes at a time`)
  return changes
}

/** Make every change of a list in `into`, in one transaction the caller opens, finding the consequence of each when given somewhere to put them. */
export function makeAll(into: Y.Doc, changes: unknown[], context: ChangeContext, found?: Consequence[]): Created[] {
  const dangling = new Set(blocks.missingBlocks(into))
  const named = new Map<string, string>()
  const created: Created[] = []
  changes.forEach((raw, change) => {
    let op = '?'
    try {
      const args = resolve(object(raw, 'a change'), named) as Args
      op = text(args, 'op')
      const as = optionalText(args, 'as')
      const measured = found ? foresee(into, op, args) : null
      const id = make(into, op, args, { ...context, named })
      const consequence = measured?.()
      if (consequence) found!.push({ change, op, ...consequence })
      if (id !== null) created.push({ change, ...(as === undefined ? {} : { as }), id })
      if (id !== null && as !== undefined) named.set(as, id)
    } catch (err) {
      if (err instanceof OperationError || err instanceof RefusedChange || err instanceof TextConflict) {
        throw new OperationError(`change ${change} (${op}): ${err.message}`, err instanceof OperationError ? err.reason : err.message)
      }
      throw err
    }
  })
  // Blocks may be added in any order, so the ones their rows open are checked once they are all in. A row left
  // opening nothing by combining people's changes was already so, and stays for someone to settle.
  const unopened = blocks.missingBlocks(into).filter((each) => !dangling.has(each))
  if (unopened.length > 0 && changes.some((raw) => ['add_block', 'change_block', 'delete_block'].includes((raw as Args).op as string))) {
    throw new OperationError(`a block's rows open one that does not exist: ${unopened.join(', ')}`)
  }
  return created
}

// A value read so that the same values read the same however they were written: keys sorted, text as its markup.
function settled(value: unknown): unknown {
  if (value instanceof Y.XmlFragment || value instanceof Y.Text) return value.toString()
  if (value instanceof Y.AbstractType) return settled(value.toJSON())
  if (Array.isArray(value)) return value.map(settled)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, settled((value as Args)[key])]))
}

/** What stands at each place, as `settled` reads it. */
function valuesAt(places: Place[]): string {
  return JSON.stringify(
    places.map(([type, key]) => {
      if (key === null) return settled(type)
      const item = type._map.get(key)
      return item && !item.deleted ? settled(item.content.getContent()[item.length - 1]) : undefined
    }),
  )
}

interface Attempt {
  /** Whether the list is kept when nothing of it is refused and it has no consequence to accept. */
  keep: boolean
  /** Whether its consequences are found. */
  consequences: boolean
  /** Whether to find out if it leaves every value as it found it. */
  unchanged?: boolean
}

interface Attempted {
  created: Created[]
  consequences: Consequence[]
  unchanged?: boolean
}

/**
 * Make a list of changes in the document itself, in one transaction, and keep
 * it only as `wanted` says; a list refused, held for its consequences or only
 * asked about is taken back before the transaction ends (`rollback.ts`), so
 * nothing of it is held, sent, recorded or heard. Answers with what it
 * creates and every consequence, or throws the refusal of the first change
 * that cannot be made.
 */
function attemptList(doc: Y.Doc, changes: unknown[], context: ChangeContext, wanted: Attempt): Attempted {
  const removing = changes.every(isRemoval)
  if (!removing && context.collectionFull !== undefined) throw new NoRoom(context.collectionFull)
  const size = sizeOf(doc)
  if (!removing && size.reaches(DOCUMENT_LIMIT)) throw new NoRoom(DOCUMENT_FULL)
  const backstopped = removing && size.reaches(DOCUMENT_BACKSTOP)
  for (;;) {
    const consequences: Consequence[] = []
    let places: Place[] = []
    let after = ''
    // What the list adds, when with it the size last measured, now out of date, would pass the limit. The document
    // is encoded only once the list has been taken back, and the list made again against that exact measure.
    let unmeasured: number | null = null
    const created = attempt(
      doc,
      () => makeAll(doc, changes, context, wanted.consequences ? consequences : undefined),
      (_, made) => {
        if (!removing) {
          // What the list adds is the update it sends, as a room counts what a device sends it.
          const added = made.bytes()
          if (size.bound() + added > DOCUMENT_LIMIT) {
            if (size.known() !== null) throw new NoRoom(CHANGE_TOO_LARGE)
            unmeasured = added
            return false
          }
        }
        // A room taking only removals drops an update that carries any item, so a removal that writes one would be
        // shown here and never kept: clearing a value to '' rather than null, or cutting words that join two paragraphs.
        if (made.wrote() && context.collectionFull !== undefined) throw new NoRoom(context.collectionFull)
        if (made.wrote() && backstopped) throw new NoRoom(DOCUMENT_FULL)
        if (wanted.unchanged) {
          places = made.places()
          after = valuesAt(places)
        }
        return wanted.keep && consequences.length === 0
      },
    )
    if (unmeasured !== null) {
      if (size.exact() + unmeasured > DOCUMENT_LIMIT) throw new NoRoom(CHANGE_TOO_LARGE)
      continue
    }
    return { created, consequences, ...(wanted.unchanged ? { unchanged: valuesAt(places) === after } : {}) }
  }
}

/**
 * Make a list of changes to a document, all of them or none. Each is checked
 * as the app's own edits are; the first that cannot be made stops the list and
 * leaves the document as it was. A change that creates something may name it
 * with `as`, and later changes in the list refer to it as `@name`. A list in
 * which any change has a consequence is refused with all of them, each
 * measured after the changes before it, unless the call carries `confirm`.
 * While the document or its collection is full, a list is made only if every
 * change in it is a removal, and a list that would take the document past its
 * limit is refused whole.
 */
export function applyChanges(doc: Y.Doc, changes: unknown, context: ChangeContext = {}, accepting: Accepting = {}): Created[] {
  const { created, consequences } = attemptList(doc, listOf(changes), context, { keep: true, consequences: accepting.confirm !== true })
  if (consequences.length > 0) throw new NeedsAccepting(consequences)
  return created
}

/**
 * What `applyChanges` would do with the same list and context, made the same
 * way and taken back, with nothing left in the document. A refusal is answered, not
 * thrown; anything else thrown is a fault.
 */
export function whatIf(doc: Y.Doc, changes: unknown, context: ChangeContext = {}): WhatIf {
  try {
    const { created, consequences, unchanged } = attemptList(doc, listOf(changes), context, { keep: false, consequences: true, unchanged: true })
    if (consequences.length > 0) {
      const held = new NeedsAccepting(consequences)
      return { would: 'need_accepting', message: held.message, reason: held.reason, consequences }
    }
    return unchanged ? { would: 'change_nothing' } : { would: 'go_through', created }
  } catch (err) {
    if (err instanceof OperationError) return { would: 'refuse', message: err.message, reason: err.reason }
    throw err
  }
}
