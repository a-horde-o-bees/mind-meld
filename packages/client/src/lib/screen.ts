/**
 * What a document shows, written down. A screen is one view: a list, table or
 * checklist of one table's records, one record on its own, tabs holding
 * other screens, or one text that is the whole document. Screens are flat and refer to each other by id; each names
 * the fields it shows and the screen it opens, so nothing about what appears
 * where is left to be inferred from the data.
 *
 * People call these pages. The code says screen, because a "view" here is
 * already a saved set of filters over a table. What people call a view is a
 * lens: a named set of screens with one the document opens on.
 */

import { parseNumbering, type Numbering } from './numbering'
import { AGGREGATES, parseFilters, type Aggregate, type AggregateKind, type Filter, type Sort } from './view'

export const SCREEN_KINDS = ['list', 'table', 'checklist', 'record', 'tabs', 'text'] as const
export type ScreenKind = (typeof SCREEN_KINDS)[number]

export type ScreenValue = string | number | boolean | null

/** Values the records shown must hold, by field id. */
export type Narrow = Record<string, ScreenValue>

/** Stands in a record screen's `where` for the record the screen is showing. */
export const THIS_RECORD = { this: 'record' } as const
export type ThisRecord = typeof THIS_RECORD

/** One thing on a row: a field of the record, or on a row for a group, that field of every record in the group. */
export type RowItem = { field: string }

/** One thing on a record's screen: a field, or another screen narrowed to records that relate to this one. */
export type ShowItem = { field: string } | { view: string; where?: Record<string, ScreenValue | ThisRecord> }

interface Named {
  name: string
  /** The lens this screen belongs to: one of the document's named views. Left out, or naming none there is, the one the document started with. */
  lens?: string
}

/**
 * How a page narrows, orders and gathers records. A page placed inside another
 * (a tab, or a page shown on a record's page) starts from what the outer one
 * says and adds its own, as a query run on another's results. A page a row
 * opens is not inside the one the row is on, and takes nothing from it.
 */
export interface Passed {
  /** Tests the records shown must pass, each on one field. */
  filters?: Filter[]
  /** The order the records are always drawn in, first key first, in place of the order set by hand. */
  sort?: Sort[]
  /** The fields whose values gather the records: the first gathers, the next gathers within it, and so on. */
  groupBy?: string[]
}

/** Screens of many records: `of` is the table they come from, or null for the document's own records. */
interface Many extends Named, Passed {
  of: string | null
  where?: Narrow
  /** Whether the page only shows: nothing on it can be changed, and no record added. */
  readOnly?: true
  /** Whether a box above the records narrows them to those that hold what is typed. */
  search?: true
}

export interface ListScreen extends Many {
  kind: 'list'
  /** With `groupBy`, one row for each value of those fields together, in place of one for each record. */
  row: RowItem[]
  /** Whether a group keeps its row when the page's filters leave none of its records to show: the filters then say what a row shows, not which rows there are. */
  emptyGroups?: true
  /** The screen a row opens: a record screen, or for a grouped list a screen of the group's records. */
  open?: string
  /** The reference field, pointing at the records' own table, that each record is drawn under the one it points at by. Without it nothing nests. */
  nestBy?: string
}

export interface TableScreen extends Many {
  kind: 'table'
  /** With `groupBy`, the rows sit under a heading for each value. */
  columns: string[]
  /** The record screen a row opens, in place of the first one of its table. */
  open?: string
  /** How the rows are numbered, a style for each depth. Without it they carry no number. */
  numbering?: Numbering
  /** What is worked out from a field under each group and under everything shown: its sum, count, average, lowest or highest. */
  aggregates?: Aggregate[]
  /** The reference field, pointing at the records' own table, that each record is drawn under the one it points at by. Without it nothing nests. */
  nestBy?: string
}

export interface ChecklistScreen extends Omit<Many, 'groupBy'> {
  kind: 'checklist'
  /** The checkbox field ticked off. */
  tick?: string
  row: { field: string }[]
}

export interface RecordScreen extends Named, Passed {
  kind: 'record'
  of: string | null
  show: ShowItem[]
}

export interface TabsScreen extends Named, Passed {
  kind: 'tabs'
  views: string[]
}

/** One formatted text field of one of the document's own records, filling the page. */
export interface TextScreen extends Named {
  kind: 'text'
  record: string
  field: string
  /** Whether the text is typed and shown without formatting. */
  plain?: boolean
}

export type Screen = ListScreen | TableScreen | ChecklistScreen | RecordScreen | TabsScreen | TextScreen

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isValue = (value: unknown): value is ScreenValue => value === null || ['string', 'number', 'boolean'].includes(typeof value)
const isThis = (value: unknown): value is ThisRecord => isObject(value) && value.this === 'record'

function narrow(raw: unknown): Narrow | undefined {
  if (!isObject(raw)) return undefined
  const kept = Object.entries(raw).filter((entry): entry is [string, ScreenValue] => isValue(entry[1]))
  return kept.length > 0 ? Object.fromEntries(kept) : undefined
}

const text = (raw: unknown): string | undefined => (typeof raw === 'string' && raw !== '' ? raw : undefined)
const fieldOf = (raw: unknown): { field: string } | null => (isObject(raw) && typeof raw.field === 'string' ? { field: raw.field } : null)

// Before a page's own filter said which of a group's records a row shows, a row item gathered a field itself, as { collect, where }.
const rowItem = (raw: unknown): RowItem | null => (isObject(raw) && typeof raw.collect === 'string' ? { field: raw.collect } : fieldOf(raw))

/** The filters a row's own narrowing amounted to, from when each item on a row for a group chose which of the group's records it showed. */
function fromRows(raw: unknown): Filter[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item) =>
    isObject(item) && typeof item.collect === 'string'
      ? Object.entries(narrow(item.where) ?? {}).map(([field, value]): Filter => (value === true ? { field, test: 'filled' } : value === false || value === null ? { field, test: 'empty' } : { field, test: 'is', value: String(value) }))
      : [],
  )
}

function showItem(raw: unknown): ShowItem | null {
  if (isObject(raw) && typeof raw.view === 'string') {
    const where = isObject(raw.where) ? Object.fromEntries(Object.entries(raw.where).filter(([, value]) => isValue(value) || isThis(value)).map(([field, value]) => [field, isThis(value) ? THIS_RECORD : (value as ScreenValue)])) : {}
    return { view: raw.view, ...(Object.keys(where).length > 0 ? { where } : {}) }
  }
  return fieldOf(raw)
}

const items = <T>(raw: unknown, read: (each: unknown) => T | null): T[] => (Array.isArray(raw) ? raw.flatMap((each) => read(each) ?? []) : [])

/**
 * A screen read from storage or from someone's JSON, or null when it has no
 * kind this app knows. Anything else unreadable is dropped piece by piece, so
 * one bad entry never hides the rest of a screen.
 */
export function parseScreen(input: unknown): Screen | null {
  const screen = parseKind(input)
  if (!screen) return null
  const raw: unknown = typeof input === 'string' ? JSON.parse(input) : input
  const lens = isObject(raw) ? text(raw.lens) : undefined
  return lens ? { ...screen, lens } : screen
}

function parseKind(input: unknown): Screen | null {
  let raw: unknown = input
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input)
    } catch {
      return null
    }
  }
  if (!isObject(raw) || !SCREEN_KINDS.includes(raw.kind as ScreenKind)) return null
  const name = typeof raw.name === 'string' ? raw.name : ''
  // Before records could be gathered within a group, one field was named on its own.
  const gathered = [...new Set(typeof raw.groupBy === 'string' ? [raw.groupBy] : items(raw.groupBy, (each) => text(each) ?? null))]
  const groupBy = gathered.length > 0 ? gathered : undefined
  const sort = items(raw.sort, (each): Sort | null => (isObject(each) && typeof each.field === 'string' && each.field !== '' ? { field: each.field, descending: each.descending === true } : null))
  const stated = [...parseFilters(raw.filters), ...(raw.kind === 'list' ? fromRows(raw.row) : [])]
  const filters = stated.filter((each, at) => stated.findIndex((other) => JSON.stringify(other) === JSON.stringify(each)) === at)
  const passed = { ...(filters.length > 0 ? { filters } : {}), ...(sort.length > 0 ? { sort } : {}) }
  const outer = { ...passed, ...(groupBy ? { groupBy } : {}) }
  if (raw.kind === 'tabs') return { kind: 'tabs', name, views: items(raw.views, (each) => text(each) ?? null), ...outer }
  if (raw.kind === 'text') {
    const record = text(raw.record)
    const field = text(raw.field)
    return record && field ? { kind: 'text', name, record, field, ...(raw.plain === true ? { plain: true as const } : {}) } : null
  }
  const of = typeof raw.of === 'string' ? raw.of : null
  if (raw.kind === 'record') return { kind: 'record', name, of, show: items(raw.show, showItem), ...outer }
  const where = narrow(raw.where)
  const nestBy = text(raw.nestBy)
  const many = { name, of, ...(where ? { where } : {}), ...passed, ...(raw.readOnly === true ? { readOnly: true as const } : {}), ...(raw.search === true ? { search: true as const } : {}) }
  const nested = nestBy ? { nestBy } : {}
  if (raw.kind === 'table') {
    const numbering = parseNumbering(raw.numbering)
    // Before a field could be worked out in more than one way, the fields to add up were listed as totals.
    const listed = [
      ...items(raw.aggregates, (each): Aggregate | null => (isObject(each) && typeof each.field === 'string' && AGGREGATES.includes(each.kind as AggregateKind) ? { field: each.field, kind: each.kind as AggregateKind } : null)),
      ...items(raw.totals, (each): Aggregate | null => (text(each) ? { field: text(each)!, kind: 'sum' } : null)),
    ]
    const aggregates = listed.filter((each, at) => listed.findIndex((other) => other.field === each.field && other.kind === each.kind) === at)
    const opens = text(raw.open)
    return { kind: 'table', ...many, columns: items(raw.columns, (each) => text(each) ?? null), ...(groupBy ? { groupBy } : {}), ...(opens ? { open: opens } : {}), ...(numbering ? { numbering } : {}), ...(aggregates.length > 0 ? { aggregates } : {}), ...nested }
  }
  if (raw.kind === 'checklist') {
    const tick = text(raw.tick)
    return { kind: 'checklist', ...many, ...(tick ? { tick } : {}), row: items(raw.row, fieldOf) }
  }
  const open = text(raw.open)
  // A row item that chose which of its group it showed never hid the group's row, so a page read from one keeps every row.
  const emptyGroups = groupBy !== undefined && (raw.emptyGroups === true || fromRows(raw.row).length > 0)
  return { kind: 'list', ...many, ...(groupBy ? { groupBy } : {}), row: items(raw.row, rowItem), ...(emptyGroups ? { emptyGroups: true as const } : {}), ...(open ? { open } : {}), ...nested }
}

/** Every screen a screen refers to: what it opens, embeds or holds as a tab. */
export function screensUsedBy(screen: Screen): string[] {
  if (screen.kind === 'tabs') return screen.views
  if (screen.kind === 'text') return []
  if (screen.kind === 'record') return screen.show.flatMap((item) => ('view' in item ? [item.view] : []))
  return (screen.kind === 'list' || screen.kind === 'table') && screen.open ? [screen.open] : []
}

/** Every field a screen names. */
export function fieldsUsedBy(screen: Screen): string[] {
  if (screen.kind === 'text') return [screen.field]
  const passed = [...(screen.sort ?? []).map((sort) => sort.field), ...(screen.filters ?? []).map((filter) => filter.field), ...(screen.kind === 'checklist' ? [] : (screen.groupBy ?? []))]
  if (screen.kind === 'tabs') return passed
  if (screen.kind === 'record') return [...screen.show.flatMap((item) => ('field' in item ? [item.field] : Object.keys(item.where ?? {}))), ...passed]
  const narrowed = [...Object.keys(screen.where ?? {}), ...passed, ...(screen.kind !== 'checklist' && screen.nestBy ? [screen.nestBy] : [])]
  if (screen.kind === 'table') return [...screen.columns, ...(screen.aggregates ?? []).map((each) => each.field), ...narrowed]
  if (screen.kind === 'checklist') return [...screen.row.map((item) => item.field), ...(screen.tick ? [screen.tick] : []), ...narrowed]
  return [...screen.row.map((item) => item.field), ...narrowed]
}

/**
 * What a page placed inside another works with: the outer page's filters,
 * order and grouping first, then its own. `has` says which fields the inner
 * page's records carry, since an outer page may hold pages of several tables
 * and a rule on a field of one says nothing of another's records.
 */
export function refined(outer: Passed | undefined, own: Passed, has: (field: string) => boolean): Required<Passed> {
  const reach = { filters: (outer?.filters ?? []).filter((each) => has(each.field)), sort: (outer?.sort ?? []).filter((each) => has(each.field)), groupBy: (outer?.groupBy ?? []).filter(has) }
  const sort = [...reach.sort, ...(own.sort ?? [])]
  return {
    filters: [...reach.filters, ...(own.filters ?? [])],
    sort: sort.filter((each, at) => sort.findIndex((other) => other.field === each.field) === at),
    groupBy: [...new Set([...reach.groupBy, ...(own.groupBy ?? [])])],
  }
}

/** What a page hands to the pages inside it: what it was handed, then what it says itself. */
export function handedOn(outer: Passed | undefined, own: Passed): Passed {
  return refined(outer, own, () => true)
}

/** Whether what a row says holds everything typed into a search box: each word, in any order and any case. */
export function rowMatches(said: string[], typed: string): boolean {
  const row = said.join(' ').toLowerCase()
  return typed.toLowerCase().split(/\s+/).every((word) => row.includes(word))
}
