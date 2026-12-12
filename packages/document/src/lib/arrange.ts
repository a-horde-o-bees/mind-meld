/**
 * A block's arrangement is saved configuration over a document's records: which to show, in what
 * order, gathered how. It never changes what is stored.
 *
 * A block may nest its records, so a filter keeps the records above one that
 * matches, and sorting reorders records among those under the same one.
 */

import { UNSETTLED, overPossible, unsettledIn, type Placing, type Unsettled, type Verdict } from './unsettled'

export type BlockValue = string | number | boolean | null

export interface BlockRecord {
  id: string
  order: string
  /** The record this one is drawn under, where the block showing it nests its records. */
  under?: string | null
  values: Record<string, BlockValue>
  /** By field id: the values a field in conflict could settle to. It has none of them as its value. */
  conflicts?: Record<string, { value: BlockValue }[]>
  /** The fields whose value is unsettled. */
  unsettled?: string[]
}

export interface BlockField {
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

function isEmpty(value: BlockValue | undefined): boolean {
  return value === undefined || value === null || value === '' || value === false
}

function passes(value: BlockValue | undefined, filter: FilterTest): boolean {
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

/**
 * Whether a record passes every filter. A filter on a field that is gone
 * passes everything. A value in conflict is tried as each of its candidates:
 * it passes when all do, fails when none does, and is unsettled when they
 * disagree. The record fails when any filter fails, and is otherwise
 * unsettled when any filter is.
 */
export function matches(record: BlockRecord, filters: Filter[], fields: BlockField[]): Verdict {
  const known = new Set(fields.map((field) => field.id))
  let unsure = false
  for (const filter of filters) {
    if (!known.has(filter.field)) continue
    const verdict = overPossible(record, filter.field, (value) => passes(value as BlockValue | undefined, filter))
    if (verdict === false) return false
    if (verdict === UNSETTLED) unsure = true
  }
  return unsure ? UNSETTLED : true
}

/**
 * The records to show: those that match, and the records above them so a match
 * deep in a tree is still shown in its place. Apart, those whether they match
 * is unsettled, unless they are already shown above a match.
 */
export function filtered<T extends BlockRecord>(records: T[], filters: Filter[], fields: BlockField[]): Placing<T> {
  if (filters.length === 0) return { placed: records, unplaced: [] }
  const byId = new Map(records.map((record) => [record.id, record]))
  const kept = new Set<string>()
  const unsure = new Set<string>()
  for (const record of records) {
    const verdict = matches(record, filters, fields)
    if (verdict === UNSETTLED) unsure.add(record.id)
    if (verdict !== true) continue
    for (let at: T | undefined = record; at && !kept.has(at.id); at = at.under == null ? undefined : byId.get(at.under)) {
      kept.add(at.id)
    }
  }
  return { placed: records.filter((record) => kept.has(record.id)), unplaced: records.filter((record) => unsure.has(record.id) && !kept.has(record.id)) }
}

/** The records whose value in none of these fields is unsettled, and apart those whose value in one of them is, each in the order given. */
export function apart<T extends BlockRecord>(records: T[], fields: string[]): Placing<T> {
  const placing: Placing<T> = { placed: [], unplaced: [] }
  for (const record of records) (fields.some((field) => unsettledIn(record, field)) ? placing.unplaced : placing.placed).push(record)
  return placing
}

function compare(a: BlockValue | undefined, b: BlockValue | undefined, rank?: Map<string, number>): number {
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
 * to the hand-set order, so a sort never shuffles equal records. A value that
 * is unsettled is no value here: `sorted` sets such records apart first.
 */
export function sorter(sorts: Sort[], choiceOrder: Record<string, string[]> = {}): (a: BlockRecord, b: BlockRecord) => number {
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

/** Records in the order the sorts put them, and apart those whose value in a field sorted by is unsettled, in the order given. */
export function sorted<T extends BlockRecord>(records: T[], sorts: Sort[], choiceOrder: Record<string, string[]> = {}): Placing<T> {
  const { placed, unplaced } = apart(records, sorts.map((sort) => sort.field))
  return { placed: sorts.length > 0 ? [...placed].sort(sorter(sorts, choiceOrder)) : placed, unplaced }
}

export interface Group<T> {
  /** The shared value, or null for records with none. */
  value: BlockValue
  records: T[]
}

/** Groups, and apart the records no group can hold because the value they would be gathered by is unsettled. */
export interface Grouping<T> {
  groups: Group<T>[]
  unplaced: T[]
}

/**
 * Top-level records gathered by a field's value, each with everything under
 * it. Groups follow `valueOrder` when given (a choice field's own order) and
 * otherwise the order their values sort in, with the empty group last. A
 * record whose top-level record's value is unsettled is in no group.
 */
export function grouped<T extends BlockRecord>(records: T[], field: string, valueOrder?: string[]): Grouping<T> {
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
  const groups = new Map<BlockValue, T[]>()
  const unplaced: T[] = []
  for (const record of records) {
    const at = top(record)
    if (unsettledIn(at, field)) {
      unplaced.push(record)
      continue
    }
    const value = at.values[field]
    const key = isEmpty(value) ? null : value!
    groups.set(key, [...(groups.get(key) ?? []), record])
  }
  const rank = valueOrder && new Map(valueOrder.map((id, index) => [id, index]))
  return {
    groups: [...groups.entries()].map(([value, members]) => ({ value, records: members })).sort((a, b) => compare(a.value, b.value, rank)),
    unplaced,
  }
}

export interface Nest<T> {
  /** What the records share in each field they are gathered by, outermost first. */
  values: BlockValue[]
  records: T[]
}

/**
 * Records gathered by one field, then within each group by the next, and so
 * on: one entry for each innermost group, in the order the groups stand. Apart,
 * the records whose value in any of the fields is unsettled, in the order given.
 */
export function nested<T extends BlockRecord>(records: T[], fields: string[], valueOrders: Record<string, string[] | undefined> = {}): { nests: Nest<T>[]; unplaced: T[] } {
  const [field, ...rest] = fields
  if (field === undefined) return { nests: [{ values: [], records }], unplaced: [] }
  const { groups, unplaced } = grouped(records, field, valueOrders[field])
  const nests: Nest<T>[] = []
  const deeper = new Set<string>()
  for (const group of groups) {
    const inner = nested(group.records, rest, valueOrders)
    for (const each of inner.unplaced) deeper.add(each.id)
    nests.push(...inner.nests.map((each) => ({ values: [group.value, ...each.values], records: each.records })))
  }
  const left = new Set([...unplaced.map((record) => record.id), ...deeper])
  return { nests, unplaced: records.filter((record) => left.has(record.id)) }
}

/** What a block places its records by. */
export interface Arrangement<T> {
  /** Whether a record points at what the block is handed, and holds what the group it was opened from shares. */
  through?: (record: T) => Verdict
  filters?: Filter[]
  fields: BlockField[]
  sort?: Sort[]
  groupBy?: string[]
  /** The reference field the records nest by. */
  nestBy?: string | null
  /** The schedule field an upcoming block lists the occurrences of. */
  schedule?: string
}

/** The records a block shows in their place, and apart those it could not place, each once and with what stands under it. */
export interface Arranged<T> extends Placing<T> {
  /** Of the unplaced, those that may not be among the records at all: whether they point at what the block is handed, pass its filters or stand at the level on show is unsettled. */
  doubtful: T[]
}

/**
 * What a block shows of some records, and apart what it cannot place because
 * a value it reads to place them is unsettled: whether a record points at
 * what the block is handed, passes its filters or stands where it nests, or
 * its value in a field the block sorts, gathers or lists the schedule of. A
 * record every candidate takes out is not shown at all. A record set apart
 * takes what is drawn under it with it. Each list keeps the order given.
 */
export function arrange<T extends BlockRecord>(records: T[], how: Arrangement<T>): Arranged<T> {
  const doubtful = new Set<string>()
  const pointing = how.through
    ? records.filter((record) => {
        const verdict = how.through!(record)
        if (verdict === UNSETTLED) doubtful.add(record.id)
        return verdict !== false
      })
    : records
  if (how.nestBy) for (const record of pointing) if (unsettledIn(record, how.nestBy)) doubtful.add(record.id)
  const sifted = filtered(pointing, how.filters ?? [], how.fields)
  for (const record of sifted.unplaced) doubtful.add(record.id)
  const apart = new Set([...sifted.unplaced, ...sifted.placed.filter((record) => doubtful.has(record.id))].map((record) => record.id))
  for (const record of sorted(sifted.placed, how.sort ?? []).unplaced) apart.add(record.id)
  for (const record of nested(sifted.placed, how.groupBy ?? []).unplaced) apart.add(record.id)
  if (how.schedule) for (const record of sifted.placed) if (unsettledIn(record, how.schedule)) apart.add(record.id)
  const shown = new Set([...sifted.placed, ...sifted.unplaced].map((record) => record.id))
  const byId = new Map(records.map((record) => [record.id, record]))
  const setApart = (record: T): boolean => {
    const walked = new Set<string>()
    for (let at: T | undefined = record; at && !walked.has(at.id); at = at.under == null ? undefined : byId.get(at.under)) {
      if (apart.has(at.id)) return true
      walked.add(at.id)
    }
    return false
  }
  const kept = pointing.filter((record) => shown.has(record.id))
  return { placed: kept.filter((record) => !setApart(record)), unplaced: kept.filter(setApart), doubtful: kept.filter((record) => doubtful.has(record.id)) }
}

/** The records an arrangement counts in what is worked out over them, and apart those that may not count: as `aggregateOver` reads them. */
export function counted<T>(arranged: Arranged<T>): Placing<T> {
  const doubtful = new Set(arranged.doubtful)
  return { placed: [...arranged.placed, ...arranged.unplaced.filter((record) => !doubtful.has(record))], unplaced: arranged.doubtful }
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
 * Unsettled when the field is unsettled on any of the records.
 */
export function aggregate(records: BlockRecord[], field: string, kind: AggregateKind): number | null | Unsettled {
  if (records.some((record) => unsettledIn(record, field))) return UNSETTLED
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

/**
 * A field worked out over the records a block's filters let through.
 * Unsettled while whether any record passes them is, since it may or may not
 * count.
 */
export function aggregateOver(sifted: Placing<BlockRecord>, field: string, kind: AggregateKind): number | null | Unsettled {
  return sifted.unplaced.length > 0 ? UNSETTLED : aggregate(sifted.placed, field, kind)
}

/** The sum of a field over some records. Records with no number in it add nothing. Unsettled when the field is unsettled on any of them. */
export function total(records: BlockRecord[], field: string): number | Unsettled {
  if (records.some((record) => unsettledIn(record, field))) return UNSETTLED
  let sum = 0
  for (const record of records) {
    const value = record.values[field]
    if (typeof value === 'number' && Number.isFinite(value)) sum += value
  }
  // Adding decimals in binary leaves dust such as 0.30000000000000004.
  return Math.round(sum * 1e9) / 1e9
}
