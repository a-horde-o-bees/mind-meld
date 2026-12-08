/**
 * A view is saved settings over a document's records: which to show, in what
 * order, gathered how. It never changes what is stored.
 *
 * A block may nest its records, so a filter keeps the records above one that
 * matches, and sorting reorders records among those under the same one.
 */

export type ViewValue = string | number | boolean | null

export interface ViewRecord {
  id: string
  order: string
  /** The record this one is drawn under, where the block showing it nests its records. */
  under?: string | null
  values: Record<string, ViewValue>
}

export interface ViewField {
  id: string
  kind: string
}

export type FilterTest =
  | { test: 'empty' }
  | { test: 'filled' }
  /** Text and links: the value contains this, ignoring case. */
  | { test: 'contains'; value: string }
  /** Choices and checkboxes: the value is exactly this. */
  | { test: 'is'; value: string | boolean }
  | { test: 'isNot'; value: string | boolean }
  /** Numbers and dates. */
  | { test: 'below'; value: number | string }
  | { test: 'above'; value: number | string }

export type Filter = { field: string } & FilterTest

export interface Sort {
  field: string
  descending: boolean
}

export interface ViewSettings {
  filters: Filter[]
  sorts: Sort[]
  /** The field whose values gather the top-level records into groups. */
  group: string | null
  /** Fields this view leaves out. Listing what is hidden means a field added later shows in every view. */
  hide: string[]
  /** Number fields added up for each group, and for everything shown. */
  totals: string[]
}

export const NO_SETTINGS: ViewSettings = { filters: [], sorts: [], group: null, hide: [], totals: [] }

function isEmpty(value: ViewValue | undefined): boolean {
  return value === undefined || value === null || value === '' || value === false
}

function passes(value: ViewValue | undefined, filter: FilterTest): boolean {
  switch (filter.test) {
    case 'empty':
      return isEmpty(value)
    case 'filled':
      return !isEmpty(value)
    case 'contains':
      return typeof value === 'string' && value.toLowerCase().includes(filter.value.trim().toLowerCase())
    case 'is':
      return filter.value === false ? isEmpty(value) : value === filter.value
    case 'isNot':
      return filter.value === false ? !isEmpty(value) : value !== filter.value
    case 'below':
      return value !== null && value !== undefined && typeof value === typeof filter.value && value < filter.value
    case 'above':
      return value !== null && value !== undefined && typeof value === typeof filter.value && value > filter.value
  }
}

/** Whether a record passes every filter. A filter on a field that is gone passes everything. */
export function matches(record: ViewRecord, filters: Filter[], fields: ViewField[]): boolean {
  const known = new Set(fields.map((field) => field.id))
  return filters.every((filter) => !known.has(filter.field) || passes(record.values[filter.field], filter))
}

/**
 * The records to show: those that match, and the records above them so a match
 * deep in a tree is still shown in its place.
 */
export function filtered<T extends ViewRecord>(records: T[], filters: Filter[], fields: ViewField[]): T[] {
  if (filters.length === 0) return records
  const byId = new Map(records.map((record) => [record.id, record]))
  const kept = new Set<string>()
  for (const record of records) {
    if (!matches(record, filters, fields)) continue
    for (let at: T | undefined = record; at && !kept.has(at.id); at = at.under == null ? undefined : byId.get(at.under)) {
      kept.add(at.id)
    }
  }
  return records.filter((record) => kept.has(record.id))
}

function compare(a: ViewValue | undefined, b: ViewValue | undefined, rank?: Map<string, number>): number {
  const left = isEmpty(a) ? null : (a ?? null)
  const right = isEmpty(b) ? null : (b ?? null)
  // Empty values go last whichever way the sort runs; the caller relies on this sign.
  if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1
  if (rank && typeof left === 'string' && typeof right === 'string') {
    return (rank.get(left) ?? Infinity) - (rank.get(right) ?? Infinity)
  }
  if (typeof left === 'string' && typeof right === 'string') return left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' })
  return left < right ? -1 : left > right ? 1 : 0
}

/**
 * A comparison for records under the same one. Choices sort in the order the
 * field lists them, given as `choiceOrder`, not alphabetically. Ties fall back
 * to the hand-set order, so a sort never shuffles equal records.
 */
export function sorter(sorts: Sort[], choiceOrder: Record<string, string[]> = {}): (a: ViewRecord, b: ViewRecord) => number {
  const ranks = new Map(Object.entries(choiceOrder).map(([field, ids]) => [field, new Map(ids.map((id, index) => [id, index]))]))
  return (a, b) => {
    for (const sort of sorts) {
      const left = a.values[sort.field]
      const right = b.values[sort.field]
      const result = compare(left, right, ranks.get(sort.field))
      if (result !== 0) return isEmpty(left) || isEmpty(right) || !sort.descending ? result : -result
    }
    return a.order === b.order ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.order < b.order ? -1 : 1
  }
}

export interface Group<T> {
  /** The shared value, or null for records with none. */
  value: ViewValue
  records: T[]
}

/**
 * Top-level records gathered by a field's value, each with everything under
 * it. Groups follow `valueOrder` when given (a choice field's own order) and
 * otherwise the order their values sort in, with the empty group last.
 */
export function grouped<T extends ViewRecord>(records: T[], field: string, valueOrder?: string[]): Group<T>[] {
  const byId = new Map(records.map((record) => [record.id, record]))
  const top = (record: T): T => {
    let at = record
    const seen = new Set<string>()
    while (at.under != null && byId.has(at.under) && !seen.has(at.id)) {
      seen.add(at.id)
      at = byId.get(at.under)!
    }
    return at
  }
  const groups = new Map<ViewValue, T[]>()
  for (const record of records) {
    const value = top(record).values[field]
    const key = isEmpty(value) ? null : value!
    groups.set(key, [...(groups.get(key) ?? []), record])
  }
  const rank = valueOrder && new Map(valueOrder.map((id, index) => [id, index]))
  return [...groups.entries()]
    .map(([value, members]) => ({ value, records: members }))
    .sort((a, b) => compare(a.value, b.value, rank))
}

export interface Nest<T> {
  /** What the records share in each field they are gathered by, outermost first. */
  values: ViewValue[]
  records: T[]
}

/** Records gathered by one field, then within each group by the next, and so on: one entry for each innermost group, in the order the groups stand. */
export function nested<T extends ViewRecord>(records: T[], fields: string[], valueOrders: Record<string, string[] | undefined> = {}): Nest<T>[] {
  const [field, ...rest] = fields
  if (field === undefined) return [{ values: [], records }]
  return grouped(records, field, valueOrders[field]).flatMap((group) => nested(group.records, rest, valueOrders).map((inner) => ({ values: [group.value, ...inner.values], records: inner.records })))
}

const TESTS = ['empty', 'filled', 'contains', 'is', 'isNot', 'below', 'above']

function isFilter(raw: unknown): raw is Filter {
  if (typeof raw !== 'object' || raw === null) return false
  const { field, test, value } = raw as { field?: unknown; test?: unknown; value?: unknown }
  if (typeof field !== 'string' || typeof test !== 'string' || !TESTS.includes(test)) return false
  if (test === 'empty' || test === 'filled') return true
  if (test === 'contains') return typeof value === 'string'
  if (test === 'is' || test === 'isNot') return typeof value === 'string' || typeof value === 'boolean'
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
}

/** Filters read from storage or from someone's JSON, the unreadable ones dropped. */
export function parseFilters(raw: unknown): Filter[] {
  return Array.isArray(raw) ? raw.filter(isFilter) : []
}

/** Settings read from storage. Anything unreadable is dropped, piece by piece. */
export function parseSettings(text: unknown): ViewSettings {
  let raw: unknown
  try {
    raw = typeof text === 'string' ? JSON.parse(text) : null
  } catch {
    raw = null
  }
  if (typeof raw !== 'object' || raw === null) return NO_SETTINGS
  const { filters, sorts, group, hide, totals } = raw as { filters?: unknown; sorts?: unknown; group?: unknown; hide?: unknown; totals?: unknown }
  const ids = (list: unknown) => (Array.isArray(list) ? [...new Set(list.filter((id): id is string => typeof id === 'string'))] : [])
  return {
    filters: parseFilters(filters),
    sorts: Array.isArray(sorts)
      ? sorts
          .filter((sort): sort is Sort => typeof sort?.field === 'string' && typeof sort?.descending === 'boolean')
          .map((sort) => ({ field: sort.field, descending: sort.descending }))
      : [],
    group: typeof group === 'string' ? group : null,
    hide: ids(hide),
    totals: ids(totals),
  }
}

export const AGGREGATES = ['sum', 'count', 'average', 'min', 'max'] as const
export type AggregateKind = (typeof AGGREGATES)[number]

/** One thing worked out from a field over the records shown. */
export interface Aggregate {
  field: string
  kind: AggregateKind
}

// Adding decimals in binary leaves dust such as 0.30000000000000004.
const tidy = (value: number) => Math.round(value * 1e9) / 1e9

/**
 * A field worked out over some records. A count is of the records that hold
 * anything in the field. The rest read numbers only, and with no number among
 * the records an average, a lowest and a highest are null: there is none to give.
 */
export function aggregate(records: ViewRecord[], field: string, kind: AggregateKind): number | null {
  if (kind === 'count') return records.filter((record) => !isEmpty(record.values[field])).length
  const numbers = records.flatMap((record) => {
    const value = record.values[field]
    return typeof value === 'number' && Number.isFinite(value) ? [value] : []
  })
  if (kind === 'sum') return total(records, field)
  if (numbers.length === 0) return null
  if (kind === 'average') return tidy(numbers.reduce((sum, value) => sum + value, 0) / numbers.length)
  return kind === 'min' ? Math.min(...numbers) : Math.max(...numbers)
}

/** The sum of a field over some records. Records with no number in it add nothing. */
export function total(records: ViewRecord[], field: string): number {
  let sum = 0
  for (const record of records) {
    const value = record.values[field]
    if (typeof value === 'number' && Number.isFinite(value)) sum += value
  }
  // Adding decimals in binary leaves dust such as 0.30000000000000004.
  return Math.round(sum * 1e9) / 1e9
}
