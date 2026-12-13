/**
 * Everything a document shows is a block: one that shows records, one that
 * holds text of its own, or one that arranges others. A block says what it is
 * wired to and how it is set up, and sits in another block or at the top of
 * the document. Nothing here knows how a block is stored or drawn.
 */

import { parseNumbering, type Numbering } from './numbering'
import { AGGREGATES, parseFilters, type Aggregate, type AggregateKind, type Filter, type Sort } from './arrange'

export const BLOCK_KINDS = ['table', 'list', 'upcoming', 'record', 'field', 'text', 'stack', 'tabs', 'columns', 'code'] as const
export type BlockKind = (typeof BLOCK_KINDS)[number]

/** The kinds that hold other blocks. */
export const HOLDERS: readonly BlockKind[] = ['record', 'stack', 'tabs', 'columns']

/** The fields a block over records shows: every field its table has, new ones included, or the ones named, in that order. */
export type Shown = 'all' | string[]

interface Placed {
  id: string
  /** The block this one sits in, or null at the top of the document. */
  in: string | null
  /** Where it stands among the blocks in the same one. */
  order: string
  /** What it is called in the switcher, on a tab and in the list of every block. */
  name: string
}

/**
 * How a block narrows, orders and gathers records. A block inside another
 * starts from what the outer one says and adds its own, as a query run on
 * another's results. A block a row opens takes nothing from the block the row
 * is in.
 */
export interface Passed {
  filters?: Filter[]
  /** The order the records are always drawn in, first key first, in place of the order set by hand. */
  sort?: Sort[]
  /** The fields whose values gather the records: the first gathers, the next gathers within it. */
  groupBy?: string[]
}

/**
 * What a block placed inside another works with: the outer block's filters,
 * order and grouping first, then its own. `has` says which fields the inner
 * block's records carry, since an outer block may hold blocks of several
 * tables and a rule on a field of one says nothing of another's records.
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

/** What a block hands to the blocks inside it: what it was handed, then what it says itself. */
export function handedOn(outer: Passed | undefined, own: Passed): Passed {
  return refined(outer, own, () => true)
}

/**
 * The buttons a row carries beside what it shows. What a row shows is edited
 * where it is whether or not the row opens anything, so opening is a button
 * of its own and never the row itself. A row of a table that nests leads to
 * the records under it, by a button here unless a column of the table does.
 */
export function rowActions(block: { kind: 'table' | 'list'; nests: boolean; children?: string; opens?: string }): ('under' | 'open')[] {
  return [...(block.kind === 'table' && block.nests && !block.children ? (['under'] as const) : []), ...(block.opens ? (['open'] as const) : [])]
}

/** Whether what a row says holds everything typed into a search box: each word, in any order and any case. */
export function rowMatches(said: string[], typed: string): boolean {
  const row = said.join(' ').toLowerCase()
  return typed.toLowerCase().split(/\s+/).every((word) => row.includes(word))
}

interface OverTable extends Placed, Passed {
  /** The table whose records it shows. */
  of: string
  /** Inside a block that hands it a record: the reference field of its own table through which its records point at that record. It shows only those. */
  through?: string
  fields: Shown
  /** Whether a box above the records narrows them to those that hold what is typed. */
  search?: true
  /** Whether it only shows: nothing in it can be changed, and no record added. */
  readOnly?: true
  /** The block a row opens, handed the row's record or, on a row for a group, what the group shares. Without it a row opens nothing. */
  opens?: string
  /** The reference field, pointing at the records' own table, that each record is shown under the one it points at by. */
  nestBy?: string
}

export interface TableBlock extends OverTable {
  kind: 'table'
  /** The heading of a column that counts the records under each row and opens them. Without it there is no such column. */
  children?: string
  /** What is worked out from a field under each group and under everything shown. */
  aggregates?: Aggregate[]
}

export interface ListBlock extends OverTable {
  kind: 'list'
  /** The checkbox field drawn as an unlabelled box at the start of each line. */
  tick?: string
  /** How the lines are numbered, a style for each depth. */
  numbering?: Numbering
  /** Whether a group keeps its line when the filters leave none of its records to show. */
  emptyGroups?: true
}

/** How far ahead an upcoming block looks where it does not say. */
export const UPCOMING_DAYS = 60

/**
 * What is coming for the records of a table by one of its schedule fields:
 * each record's occurrence due now and the ones its pattern yields after it,
 * soonest first. Nothing is stored for a date until something happens on it.
 */
export interface UpcomingBlock extends Placed {
  kind: 'upcoming'
  of: string
  /** The schedule field whose occurrences it lists. */
  field: string
  /** As on a table or list: the reference field through which its records point at the record it is handed. */
  through?: string
  /** How many days ahead it looks. */
  days?: number
  /** Which records it lists occurrences of. Blocks around it narrow them further. */
  filters?: Filter[]
  /** Whether it only shows: no occurrence can be marked done from it. */
  readOnly?: true
  /** The record block a line opens, handed the line's record. */
  opens?: string
}

export interface RecordBlock extends Placed, Passed {
  kind: 'record'
  /** The table of the one record it lays out. */
  of: string
}

export interface FieldBlock extends Placed {
  kind: 'field'
  field: string
  readOnly?: true
}

export interface TextBlock extends Placed {
  kind: 'text'
  /** Whether people type into it while using the document. Without it, it reads as fixed wording. */
  editable?: true
  /** Whether its text is typed and shown without formatting. */
  plain?: true
}

export interface StackBlock extends Placed, Passed {
  kind: 'stack'
  /** Words shown above the blocks inside. */
  heading?: string
}

export interface TabsBlock extends Placed, Passed {
  kind: 'tabs'
  heading?: string
}

/** The blocks inside it side by side, each as wide as the others, and one under another where the screen is too narrow for that. */
export interface ColumnsBlock extends Placed, Passed {
  kind: 'columns'
  heading?: string
}

/** A table a coded block is wired to, with the fields of it the script names, each by what the script calls it. */
export interface Wire {
  table: string
  fields?: Record<string, string>
}

/** The most a coded block's markup or its script can hold, in characters. */
export const CODE_MOST = 100_000

// What a script calls a table or a field is something it can write after a dot.
const WIRE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/

/**
 * What a script would call a table or field that people call `name`: its
 * words run together, and a number after it where `taken` already holds that.
 */
export function wireName(name: string, taken: Iterable<string> = [], fallback = 'it'): string {
  const words = name.normalize('NFKD').match(/[A-Za-z0-9]+/g) ?? []
  const joined = words.map((word, at) => (at === 0 ? word.toLowerCase() : word[0]!.toUpperCase() + word.slice(1).toLowerCase())).join('')
  const base = (/^[A-Za-z_]/.test(joined) ? joined : joined === '' ? fallback : `_${joined}`).slice(0, 36)
  const held = new Set(taken)
  let found = base
  for (let count = 2; held.has(found); count++) found = `${base}${count}`
  return found
}

/**
 * A block someone coded: markup, and a script that draws into it and hears
 * what people do there. The script runs apart from the app and reaches
 * nothing but the tables the block is wired to, each under the name the
 * script calls it, so the same block works wherever those names are wired.
 */
export interface CodeBlock extends Placed {
  kind: 'code'
  /** The tables its script reads and changes, by what the script calls each. */
  uses?: Record<string, Wire>
  /** What it shows before its script draws anything. */
  html?: string
  script?: string
  /** Whether it only shows: its script can change nothing. */
  readOnly?: true
}

export type Block = TableBlock | ListBlock | UpcomingBlock | RecordBlock | FieldBlock | TextBlock | StackBlock | TabsBlock | ColumnsBlock | CodeBlock

/** A block as given when it is made or changed: what it is wired to and how it is set up, without where it sits. */
export type BlockConfig = { [K in BlockKind]: Omit<Extract<Block, { kind: K }>, keyof Placed> & { name?: string } }[BlockKind]

/** The configuration each kind can carry, beside its name. Anything else given for a block of that kind is refused. */
export const BLOCK_CONFIG: Record<BlockKind, readonly string[]> = {
  table: ['of', 'through', 'fields', 'filters', 'sort', 'groupBy', 'search', 'readOnly', 'opens', 'nestBy', 'children', 'aggregates'],
  list: ['of', 'through', 'fields', 'filters', 'sort', 'groupBy', 'search', 'readOnly', 'opens', 'nestBy', 'tick', 'numbering', 'emptyGroups'],
  upcoming: ['of', 'field', 'through', 'days', 'filters', 'readOnly', 'opens'],
  record: ['of', 'filters', 'sort', 'groupBy'],
  field: ['field', 'readOnly'],
  text: ['editable', 'plain'],
  stack: ['heading', 'filters', 'sort', 'groupBy'],
  tabs: ['heading', 'filters', 'sort', 'groupBy'],
  columns: ['heading', 'filters', 'sort', 'groupBy'],
  code: ['uses', 'html', 'script', 'readOnly'],
}

// Ten years: past it a daily pattern is thousands of lines for one record.
const MOST_DAYS = 3660

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (raw: unknown): string | undefined => (typeof raw === 'string' && raw !== '' ? raw : undefined)
const texts = (raw: unknown): string[] => (Array.isArray(raw) ? [...new Set(raw.filter((each): each is string => typeof each === 'string' && each !== ''))] : [])
const checked = <K extends string>(raw: Record<string, unknown>, key: K): { [P in K]?: true } => (raw[key] === true ? ({ [key]: true } as { [P in K]?: true }) : {})
const named = <K extends string>(raw: Record<string, unknown>, key: K): { [P in K]?: string } => (text(raw[key]) ? ({ [key]: text(raw[key]) } as { [P in K]?: string }) : {})

// The tables a coded block is wired to, with every entry that cannot be read left out.
function wires(raw: unknown): Record<string, Wire> {
  if (!isObject(raw)) return {}
  const read: Record<string, Wire> = {}
  for (const [name, wire] of Object.entries(raw)) {
    if (!WIRE_NAME.test(name) || !isObject(wire) || !text(wire.table)) continue
    const fields = Object.fromEntries(Object.entries(isObject(wire.fields) ? wire.fields : {}).filter((each): each is [string, string] => WIRE_NAME.test(each[0]) && text(each[1]) !== undefined))
    read[name] = { table: wire.table as string, ...(Object.keys(fields).length > 0 ? { fields } : {}) }
  }
  return read
}

function passed(raw: Record<string, unknown>): Passed {
  const filters = parseFilters(raw.filters)
  const sort = Array.isArray(raw.sort) ? raw.sort.flatMap((each): Sort[] => (isObject(each) && text(each.field) ? [{ field: each.field as string, descending: each.descending === true }] : [])) : []
  const groupBy = texts(raw.groupBy)
  return { ...(filters.length > 0 ? { filters } : {}), ...(sort.length > 0 ? { sort } : {}), ...(groupBy.length > 0 ? { groupBy } : {}) }
}

/**
 * A block's own configuration read from what is stored or from someone's JSON,
 * or null when it has no kind this app knows or lacks what its kind is wired
 * to. Anything else unreadable is dropped piece by piece, so one bad entry
 * never hides the rest of a block.
 */
export function parseBlock(raw: unknown): BlockConfig | null {
  if (!isObject(raw) || !BLOCK_KINDS.includes(raw.kind as BlockKind)) return null
  const name = typeof raw.name === 'string' ? { name: raw.name } : {}
  const kind = raw.kind as BlockKind
  if (kind === 'text') return { kind, ...name, ...checked(raw, 'editable'), ...checked(raw, 'plain') }
  if (kind === 'code') {
    const uses = wires(raw.uses)
    return { kind, ...name, ...(Object.keys(uses).length > 0 ? { uses } : {}), ...named(raw, 'html'), ...named(raw, 'script'), ...checked(raw, 'readOnly') }
  }
  if (kind === 'stack' || kind === 'tabs' || kind === 'columns') return { kind, ...name, ...named(raw, 'heading'), ...passed(raw) }
  if (kind === 'field') {
    const field = text(raw.field)
    return field ? { kind, ...name, field, ...checked(raw, 'readOnly') } : null
  }
  const of = text(raw.of)
  if (!of) return null
  if (kind === 'record') return { kind, ...name, of, ...passed(raw) }
  if (kind === 'upcoming') {
    const field = text(raw.field)
    const filters = parseFilters(raw.filters)
    const days = typeof raw.days === 'number' && Number.isInteger(raw.days) && raw.days > 0 && raw.days <= MOST_DAYS ? { days: raw.days } : {}
    return field ? { kind, ...name, of, field, ...named(raw, 'through'), ...days, ...(filters.length > 0 ? { filters } : {}), ...checked(raw, 'readOnly'), ...named(raw, 'opens') } : null
  }
  const over = {
    ...name,
    of,
    ...named(raw, 'through'),
    fields: raw.fields === 'all' ? ('all' as const) : texts(raw.fields),
    ...passed(raw),
    ...checked(raw, 'search'),
    ...checked(raw, 'readOnly'),
    ...named(raw, 'opens'),
    ...named(raw, 'nestBy'),
  }
  if (kind === 'table') {
    const listed = Array.isArray(raw.aggregates) ? raw.aggregates.flatMap((each): Aggregate[] => (isObject(each) && text(each.field) && AGGREGATES.includes(each.kind as AggregateKind) ? [{ field: each.field as string, kind: each.kind as AggregateKind }] : [])) : []
    const aggregates = listed.filter((each, at) => listed.findIndex((other) => other.field === each.field && other.kind === each.kind) === at)
    return { kind, ...over, ...named(raw, 'children'), ...(aggregates.length > 0 ? { aggregates } : {}) }
  }
  const numbering = parseNumbering(raw.numbering)
  return { kind, ...over, ...named(raw, 'tick'), ...(numbering ? { numbering } : {}), ...(over.groupBy && raw.emptyGroups === true ? { emptyGroups: true as const } : {}) }
}

/** Every field a block names, whatever it names it for. */
export function fieldsNamedBy(block: BlockConfig): string[] {
  if (block.kind === 'text') return []
  if (block.kind === 'code') return Object.values(block.uses ?? {}).flatMap((wire) => Object.values(wire.fields ?? {}))
  if (block.kind === 'field') return [block.field]
  if (block.kind === 'upcoming') return [block.field, ...(block.through ? [block.through] : []), ...(block.filters ?? []).map((each) => each.field)]
  const arranged = [...(block.filters ?? []).map((each) => each.field), ...(block.sort ?? []).map((each) => each.field), ...(block.groupBy ?? [])]
  if (block.kind === 'record' || block.kind === 'stack' || block.kind === 'tabs' || block.kind === 'columns') return arranged
  const own = [...(block.fields === 'all' ? [] : block.fields), ...(block.through ? [block.through] : []), ...(block.nestBy ? [block.nestBy] : [])]
  return block.kind === 'table' ? [...own, ...arranged, ...(block.aggregates ?? []).map((each) => each.field)] : [...own, ...arranged, ...(block.tick ? [block.tick] : [])]
}

/** What a block's names are turned into when it is copied somewhere they mean something else. A name turned into null is one the copy cannot keep. */
export interface Renaming {
  table(id: string): string | null
  field(id: string): string | null
  block(id: string): string | null
  /** A filter as the copy keeps it, before its field is renamed, or null to leave it out. Without this every filter is kept. */
  filter?(filter: Filter): Filter | null
}

/**
 * A block with every table, field and block it names renamed. A name the
 * copy cannot keep is left out where the block still stands without it, and
 * the result is null where it does not: without its table, or a field block
 * or an upcoming block without its field.
 */
export function renamed(block: BlockConfig, to: Renaming): BlockConfig | null {
  const raw: Record<string, unknown> = { ...block }
  const kept = (ids: string[]): string[] => ids.flatMap((id) => to.field(id) ?? [])
  if (typeof raw.of === 'string') {
    const of = to.table(raw.of)
    if (of === null) return null
    raw.of = of
  }
  if (block.kind === 'code' && block.uses) {
    // A coded block stands without a table or a field it named: its script is told that name is not wired.
    const uses = Object.entries(block.uses).flatMap(([name, wire]): [string, Wire][] => {
      const table = to.table(wire.table)
      if (table === null) return []
      const fields = Object.fromEntries(Object.entries(wire.fields ?? {}).flatMap(([called, id]) => (to.field(id) === null ? [] : [[called, to.field(id)!]])))
      return [[name, { table, ...(Object.keys(fields).length > 0 ? { fields } : {}) }]]
    })
    if (uses.length > 0) raw.uses = Object.fromEntries(uses)
    else delete raw.uses
  }
  if (typeof raw.field === 'string') {
    const field = to.field(raw.field)
    if (field === null) return null
    raw.field = field
  }
  for (const key of ['through', 'nestBy', 'tick']) {
    if (typeof raw[key] !== 'string') continue
    const field = to.field(raw[key])
    if (field === null) delete raw[key]
    else raw[key] = field
  }
  if (typeof raw.opens === 'string') {
    const opens = to.block(raw.opens)
    if (opens === null) delete raw.opens
    else raw.opens = opens
  }
  if (Array.isArray(raw.fields)) raw.fields = kept(raw.fields as string[])
  if (Array.isArray(raw.groupBy)) raw.groupBy = kept(raw.groupBy as string[])
  const each = <T extends { field: string }>(list: T[], keep: (one: T) => T | null = (one) => one): T[] =>
    list.flatMap((one) => {
      const stays = keep(one)
      const field = stays === null ? null : to.field(stays.field)
      return stays === null || field === null ? [] : [{ ...stays, field }]
    })
  if (Array.isArray(raw.sort)) raw.sort = each(raw.sort as Sort[])
  if (Array.isArray(raw.aggregates)) raw.aggregates = each(raw.aggregates as Aggregate[])
  if (Array.isArray(raw.filters)) raw.filters = each(raw.filters as Filter[], to.filter)
  for (const key of ['groupBy', 'sort', 'aggregates', 'filters']) if (Array.isArray(raw[key]) && (raw[key] as unknown[]).length === 0) delete raw[key]
  return raw as unknown as BlockConfig
}

interface Standing {
  id: string
  in: string | null
}

/** The block at the top of the document that a block sits in, however deep, or the block itself when it is at the top. */
export function topOf(blocks: Standing[], id: string): string {
  const byId = new Map(blocks.map((block) => [block.id, block]))
  const seen = new Set<string>()
  let at = id
  for (let holder = byId.get(at)?.in ?? null; holder !== null && byId.has(holder) && !seen.has(holder); holder = byId.get(at)?.in ?? null) {
    seen.add(at)
    at = holder
  }
  return at
}

/**
 * Where each block stands once what is stored has been read. A block whose
 * holder is gone, or is of a kind that holds nothing, stands at the top, and
 * so does the first block by id of any that were moved into each other at the
 * same moment: none is lost from sight, and every device rules the same way.
 */
export function settle<T extends Standing>(blocks: T[], holds: (id: string) => boolean): T[] {
  const byId = new Map(blocks.map((block) => [block.id, block]))
  const settled = blocks.map((block) => ({ ...block, in: block.in !== null && byId.has(block.in) && holds(block.in) ? block.in : null }))
  const at = new Map(settled.map((block) => [block.id, block]))
  const done = new Set<string>()
  for (const start of settled) {
    const path: string[] = []
    let current: T | undefined = start
    while (current && !done.has(current.id) && !path.includes(current.id)) {
      path.push(current.id)
      current = current.in === null ? undefined : at.get(current.in)
    }
    if (current && !done.has(current.id)) {
      const loop = path.slice(path.indexOf(current.id))
      at.get(loop.reduce((lowest, id) => (id < lowest ? id : lowest)))!.in = null
    }
    for (const id of path) done.add(id)
  }
  return settled
}
