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

/** One thing on a row: a field of the record, or on a grouped row, one field of each record in the group that holds `where`. */
export type RowItem = { field: string } | { collect: string; where?: Narrow }

/** One thing on a record's screen: a field, or another screen narrowed to records that relate to this one. */
export type ShowItem = { field: string } | { view: string; where?: Record<string, ScreenValue | ThisRecord> }

interface Named {
  name: string
  /** The lens this screen belongs to: one of the document's named views. Left out, or naming none there is, the one the document started with. */
  lens?: string
}

/** Screens of many records: `of` is the table they come from, or null for the document's own records. */
interface Many extends Named {
  of: string | null
  where?: Narrow
  /** Tests the records shown must pass, each on one field. */
  filters?: Filter[]
  /** Whether the page only shows: nothing on it can be changed, and no record added. */
  readOnly?: true
  /** The order the records are always drawn in, first key first, in place of the order set by hand. */
  sort?: Sort[]
  /** Whether a box above the records narrows them to those that hold what is typed. */
  search?: true
}

export interface ListScreen extends Many {
  kind: 'list'
  /** One row for each value of these fields together, in place of one for each record: the first gathers, the next gathers within it, and so on. */
  groupBy?: string[]
  row: RowItem[]
  /** The screen a row opens: a record screen, or for a grouped list a screen of the group's records. */
  open?: string
}

export interface TableScreen extends Many {
  kind: 'table'
  columns: string[]
  /** The fields whose values gather the rows under headings: the first gathers, the next gathers within it, and so on. */
  groupBy?: string[]
  /** The record screen a row opens, in place of the first one of its table. */
  open?: string
  /** How the rows are numbered, a style for each depth. Without it they carry no number. */
  numbering?: Numbering
  /** What is worked out from a field under each group and under everything shown: its sum, count, average, lowest or highest. */
  aggregates?: Aggregate[]
}

export interface ChecklistScreen extends Many {
  kind: 'checklist'
  /** The checkbox field ticked off. */
  tick?: string
  row: { field: string }[]
}

export interface RecordScreen extends Named {
  kind: 'record'
  of: string | null
  show: ShowItem[]
}

export interface TabsScreen extends Named {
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

function rowItem(raw: unknown): RowItem | null {
  if (isObject(raw) && typeof raw.collect === 'string') {
    const where = narrow(raw.where)
    return { collect: raw.collect, ...(where ? { where } : {}) }
  }
  return fieldOf(raw)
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
  if (raw.kind === 'tabs') return { kind: 'tabs', name, views: items(raw.views, (each) => text(each) ?? null) }
  if (raw.kind === 'text') {
    const record = text(raw.record)
    const field = text(raw.field)
    return record && field ? { kind: 'text', name, record, field, ...(raw.plain === true ? { plain: true as const } : {}) } : null
  }
  const of = typeof raw.of === 'string' ? raw.of : null
  if (raw.kind === 'record') return { kind: 'record', name, of, show: items(raw.show, showItem) }
  const where = narrow(raw.where)
  // Before records could be gathered within a group, one field was named on its own.
  const gathered = [...new Set(typeof raw.groupBy === 'string' ? [raw.groupBy] : items(raw.groupBy, (each) => text(each) ?? null))].filter((field) => field !== '')
  const groupBy = gathered.length > 0 ? gathered : undefined
  const sort = items(raw.sort, (each): Sort | null => (isObject(each) && typeof each.field === 'string' && each.field !== '' ? { field: each.field, descending: each.descending === true } : null))
  const filters = parseFilters(raw.filters)
  const many = { name, of, ...(where ? { where } : {}), ...(filters.length > 0 ? { filters } : {}), ...(raw.readOnly === true ? { readOnly: true as const } : {}), ...(sort.length > 0 ? { sort } : {}), ...(raw.search === true ? { search: true as const } : {}) }
  if (raw.kind === 'table') {
    const numbering = parseNumbering(raw.numbering)
    // Before a field could be worked out in more than one way, the fields to add up were listed as totals.
    const listed = [
      ...items(raw.aggregates, (each): Aggregate | null => (isObject(each) && typeof each.field === 'string' && AGGREGATES.includes(each.kind as AggregateKind) ? { field: each.field, kind: each.kind as AggregateKind } : null)),
      ...items(raw.totals, (each): Aggregate | null => (text(each) ? { field: text(each)!, kind: 'sum' } : null)),
    ]
    const aggregates = listed.filter((each, at) => listed.findIndex((other) => other.field === each.field && other.kind === each.kind) === at)
    const opens = text(raw.open)
    return { kind: 'table', ...many, columns: items(raw.columns, (each) => text(each) ?? null), ...(groupBy ? { groupBy } : {}), ...(opens ? { open: opens } : {}), ...(numbering ? { numbering } : {}), ...(aggregates.length > 0 ? { aggregates } : {}) }
  }
  if (raw.kind === 'checklist') {
    const tick = text(raw.tick)
    return { kind: 'checklist', ...many, ...(tick ? { tick } : {}), row: items(raw.row, fieldOf) }
  }
  const open = text(raw.open)
  return { kind: 'list', ...many, ...(groupBy ? { groupBy } : {}), row: items(raw.row, rowItem), ...(open ? { open } : {}) }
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
  if (screen.kind === 'tabs') return []
  if (screen.kind === 'text') return [screen.field]
  if (screen.kind === 'record') return screen.show.flatMap((item) => ('field' in item ? [item.field] : Object.keys(item.where ?? {})))
  const narrowed = [...Object.keys(screen.where ?? {}), ...(screen.sort ?? []).map((sort) => sort.field), ...(screen.filters ?? []).map((filter) => filter.field)]
  if (screen.kind === 'table') return [...screen.columns, ...(screen.groupBy ?? []), ...(screen.aggregates ?? []).map((each) => each.field), ...narrowed]
  if (screen.kind === 'checklist') return [...screen.row.map((item) => item.field), ...(screen.tick ? [screen.tick] : []), ...narrowed]
  return [...screen.row.flatMap((item) => ('field' in item ? [item.field] : [item.collect, ...Object.keys(item.where ?? {})])), ...(screen.groupBy ?? []), ...narrowed]
}

/** Whether what a row says holds everything typed into a search box: each word, in any order and any case. */
export function rowMatches(said: string[], typed: string): boolean {
  const row = said.join(' ').toLowerCase()
  return typed.toLowerCase().split(/\s+/).every((word) => row.includes(word))
}
