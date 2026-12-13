import * as Y from 'yjs'
import { isDocumentLink } from '../lib/document-ref'
import { FIRST_KEY, byOrder, keyBetween, orderForIndex } from '../lib/fractional'
import { titleField } from '../lib/level'
import { fragmentText } from './rich-text'
import { isCalendarDate, parseSchedule, type Outcome } from '../lib/schedule'
import { DEFAULTABLE, REQUIRABLE, parseLimits, type Limits } from '../lib/rules'
import { makeId } from '../lib/id'
import { nest } from '../lib/nest'
import type { Loss } from '../lib/delete-prompt'
import { UNSETTLED, isUnsettled, type Placing, type Unsettled, type Verdict } from '../lib/unsettled'
import { clearPlaceConflict, conflictEntry, conflictsMap, prefixOf, unsettledConfiguration, valueOfEntry, writerOf, type FieldConfigPart, type TableConfigPart } from './conflict-entries'
import { UNKNOWN_WRITER } from '../lib/writers'

export type { FieldConfigPart, TableConfigPart }

/**
 * Structured document: a structure of fields and the records that fill them,
 * both stored in the document so they sync and combine together.
 *
 * Everything lives in flat top-level maps keyed by id (tables, fields, choices,
 * records) and belonging is a pointer, never a nested container. Two devices
 * that each add a table's first record while offline would otherwise each
 * create the container, and combining would keep only one.
 *
 * Yjs enforces no structure, so every write goes through this module and every
 * read tolerates what another client may have written anyway.
 */

export const FIELD_KINDS = ['text', 'number', 'checkbox', 'date', 'choice', 'richtext', 'link', 'document', 'schedule', 'counter', 'calculated', 'person', 'reference'] as const
export type FieldKind = (typeof FIELD_KINDS)[number]

export type Value = string | number | boolean | null

export interface Field {
  id: string
  name: string
  kind: FieldKind
  order: string
  hidden: boolean
  /** The table whose records this field describes; null for the document's own records. */
  parent: string | null
  /** Values are expected to differ between the records of a list. Never enforced: duplicates are conflicted when read. */
  unique: boolean
  /** On a calculated field: what it counts, or adds up when a number field is named. */
  calc: Calculation | null
  /** On a reference field: whose records it points at. `level` is a table, or null for the document's own records. */
  target: { level: string | null } | null
  /** On a reference field: whether the page of a record it points at lists the records pointing there. */
  listed: boolean
  /** On a reference field: its record belongs to the record it points at, and is deleted with it. */
  owned: boolean
  /** On a reference field: it holds any number of records, each as a link of its own, where it otherwise holds one as a value. */
  several: boolean
  /** A value is expected on every record. Like every rule here, conflicted when read and never enforced. */
  required: boolean
  /** What the field is for, in the words of whoever set it up. */
  description: string
  /** The value a new record starts with, or null for none. */
  defaultValue: Value
  limits: Limits | null
  /**
   * The configuration in conflict, which takes no effect until it is settled:
   * each part reads above as if it were not set, so the field is hidden by
   * none of them, held to none of their rules and its calculation is
   * unsettled.
   */
  unsettled?: FieldConfigPart[]
}

/** One of the things a document keeps records of, beside its own: a flat set of records with fields. */
export interface Table {
  id: string
  name: string
  order: string
  /** The configuration in conflict, which takes no effect until it is settled. */
  unsettled?: TableConfigPart[]
}

/** What a calculated field reads: the reference field whose records point at its record, and the number field of those records to add up, or null to count them. */
export interface Calculation {
  over: string
  sum: string | null
}

/** One of the records a record points at through a reference field that holds several. */
export interface Link {
  field: string
  from: string
  to: string
  /** Where this link sorts among the links from the same record. */
  order: string
}

export interface Choice {
  id: string
  field: string
  name: string
  order: string
}

export interface RecordItem {
  id: string
  order: string
  /** The table the record belongs to, as `inTable` names it; null for one of the document's own records. */
  parent: { record: string; field: string } | null
  values: Record<string, Value>
  /** By field id, for each reference field that holds several: the records this one points at, in the order they were arranged. */
  links?: Record<string, string[]>
  /**
   * What is stored under a field whose kind it does not fit, as a change of
   * kind leaves a value it could not convert. It is no value of the record,
   * and stays here until someone writes or clears the field.
   */
  unfit?: Record<string, Value>
  /**
   * By field id: the values two or more people set without seeing each
   * other's. None of them is a value of the record until someone keeps one or
   * writes another.
   */
  conflicts?: Record<string, Candidate[]>
  /**
   * The fields with no value because it is unsettled: each field in conflict,
   * and each calculated field worked out from a value in conflict.
   */
  unsettled?: string[]
}

/** One of the values a field in conflict could hold, with the writer the room recorded setting it: see `lib/writers.ts`. */
export interface Candidate {
  value: Value
  by: string
}

export class RefusedChange extends Error {}

type Entry = Y.Map<unknown>

const fieldsMap = (doc: Y.Doc) => doc.getMap<Entry>('fields')
const choicesMap = (doc: Y.Doc) => doc.getMap<Entry>('choices')
const recordsMap = (doc: Y.Doc) => doc.getMap<Entry>('records')
// One key per link, so the same link made on two devices combines into one and
// different links never overwrite each other, as values in one array would.
// The value is the link's order key among the links from the same record.
const linksMap = (doc: Y.Doc) => doc.getMap<unknown>('links')
// One key per occurrence that something happened to. Completing the same
// occurrence on two offline devices writes the same key, so it combines into
// one outcome instead of two completions.
const outcomesMap = (doc: Y.Doc) => doc.getMap<Entry>('outcomes')
// Each formatted text is a top-level fragment of its own, named for its field
// and record. Nested inside the record it would be created by whichever device
// typed first, and a second device typing first too would replace it.
const RICH_PREFIX = 'rt|'
const richKey = (field: string, record: string) => `${RICH_PREFIX}${field}|${record}`

/** A top-level type cannot be removed from a document, so its content is emptied. */
function emptyRichText(doc: Y.Doc, matches: (field: string, record: string) => boolean): void {
  for (const key of [...doc.share.keys()]) {
    if (!key.startsWith(RICH_PREFIX)) continue
    const [, field, record] = key.split('|')
    if (!field || !record || !matches(field, record)) continue
    const fragment = doc.getXmlFragment(key)
    if (fragment.length > 0) fragment.delete(0, fragment.length)
  }
}

// A counter is one subtotal per device session and reads as their sum. Two
// devices adding to one stored number would each write their own total and the
// combining would keep one of them; each writing only its own subtotal keeps both.
const countsMap = (doc: Y.Doc) => doc.getMap<unknown>('counts')

// The name each picked person had when they were picked, so a record still
// says who it names after that person can no longer open the collection.
const peopleMap = (doc: Y.Doc) => doc.getMap<unknown>('people')

// Yjs settles two values set at once by keeping one and forgetting the other.
// The room copies both into the conflicts map as it combines them, one key per
// value, so the field shows as in conflict on every device until someone
// settles it.
const conflictPrefix = (field: string, record: string) => prefixOf({ map: 'records', id: record, key: field })

const linkKey = (field: string, from: string, to: string) => `${field}|${from}|${to}`

// Record entries hold their own bookkeeping beside the values, so the
// bookkeeping keys carry a prefix no field id can have.
const tablesMap = (doc: Y.Doc) => doc.getMap<Entry>('tables')

// A record of a table is stored with this name beside the table's id.
// Nothing here makes a field or a record outside a table, but a document from
// before tables may store some, with neither: they are still read, as "the
// document's own", and null stands for their level wherever one is named.
const TABLE_OWNER = '$table'
// A reference to the document's own records names them by this, as their level has no id.
const OWN_RECORDS = '$top'

/** The `parent` of the records of a table, for listing them and adding to them. */
export function inTable(table: string): { record: string; field: string } {
  return { record: TABLE_OWNER, field: table }
}

/** The table a record belongs to, or null when it is one of the document's own. */
export function tableOf(record: { parent: RecordItem['parent'] }): string | null {
  return record.parent?.record === TABLE_OWNER ? record.parent.field : null
}

const PARENT_RECORD = '$parent'
const PARENT_FIELD = '$field'
const ORDER = '$order'


function isWebAddress(value: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

function isKind(value: unknown): value is FieldKind {
  return FIELD_KINDS.includes(value as FieldKind)
}

// Configuration in conflict is read here as unset, so whatever reads the field is held to none of its candidates.
function readField(id: string, entry: Entry, inConflict: readonly string[] = []): Field | null {
  const kind = entry.get('kind')
  const order = entry.get('order')
  if (!isKind(kind) || typeof order !== 'string') return null
  const name = entry.get('name')
  const parent = entry.get('parent')
  const over = entry.get('over')
  const sum = entry.get('sum')
  const target = entry.get('target')
  const description = entry.get('description')
  const preset = entry.get('default')
  // Only a reference is listed or owned, and only a calculation reads its sources.
  const unsettled = inConflict.filter((part): part is FieldConfigPart => (part === 'listed' || part === 'owned' ? kind === 'reference' : part === 'calc' ? kind === 'calculated' : true))
  const off = (part: FieldConfigPart) => unsettled.includes(part)
  return {
    id,
    kind,
    order,
    name: typeof name === 'string' ? name : '',
    hidden: !off('hidden') && entry.get('hidden') === true,
    parent: typeof parent === 'string' ? parent : null,
    unique: !off('unique') && entry.get('unique') === true,
    listed: off('listed') || entry.get('unlisted') !== true,
    owned: kind === 'reference' && !off('owned') && entry.get('owned') === true,
    several: kind === 'reference' && entry.get('several') === true,
    required: !off('required') && entry.get('required') === true,
    description: !off('description') && typeof description === 'string' ? description : '',
    defaultValue: !off('default') && (typeof preset === 'string' || typeof preset === 'number' || typeof preset === 'boolean') ? preset : null,
    limits: off('limits') ? null : parseLimits(entry.get('limits'), kind),
    calc: kind === 'calculated' && !off('calc') && typeof over === 'string' ? { over, sum: typeof sum === 'string' ? sum : null } : null,
    target: kind === 'reference' && typeof target === 'string' ? { level: target === OWN_RECORDS ? null : target } : null,
    ...(unsettled.length > 0 ? { unsettled } : {}),
  }
}

function allFields(doc: Y.Doc): Map<string, Field> {
  const fields = new Map<string, Field>()
  const unsettled = unsettledConfiguration(doc)
  for (const [id, entry] of fieldsMap(doc)) {
    const field = readField(id, entry, unsettled.get(`fields|${id}`))
    if (field) fields.set(id, field)
  }
  return fields
}

export function getField(doc: Y.Doc, id: string): Field | null {
  const entry = fieldsMap(doc).get(id)
  return entry ? readField(id, entry, unsettledConfiguration(doc).get(`fields|${id}`)) : null
}

// Writing a part of the configuration settles it, as writing a value does: whoever writes has seen every candidate this copy holds.
function settles(doc: Y.Doc, map: 'fields' | 'tables', id: string, ...keys: string[]): void {
  for (const key of keys) clearPlaceConflict(doc, { map, id, key })
}

/** The fields of the document's own records, or of one table's, in order. */
export function listFields(
  doc: Y.Doc,
  parent: string | null = null,
  options: { includeHidden?: boolean } = {},
): Field[] {
  return [...allFields(doc).values()]
    .filter((field) => field.parent === parent && (options.includeHidden || !field.hidden))
    .sort(byOrder)
}

function requireField(doc: Y.Doc, id: string): Field {
  const field = getField(doc, id)
  if (!field) throw new RefusedChange(`no field ${id}`)
  return field
}

function lastOrder(items: { order: string }[]): string | null {
  return items.length > 0 ? items[items.length - 1]!.order : null
}

export function addField(
  doc: Y.Doc,
  // A template passes its own id, so applying it twice combines into one field.
  input: { name: string; kind: FieldKind; parent: string; id?: string },
): Field {
  if (!isKind(input.kind)) throw new RefusedChange(`unknown field kind ${String(input.kind)}`)
  const parent = input.parent
  if (typeof parent !== 'string') throw new RefusedChange('a field belongs to a table')
  if (!tablesMap(doc).has(parent)) throw new RefusedChange(`no table ${parent}`)
  const id = input.id ?? makeId()
  const order = keyBetween(lastOrder(listFields(doc, parent, { includeHidden: true })), null)
  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    entry.set('name', input.name)
    entry.set('kind', input.kind)
    entry.set('order', order)
    entry.set('parent', parent)
    // A page lists the records that point at it only once someone asks for that list.
    if (input.kind === 'reference') entry.set('unlisted', true)
    fieldsMap(doc).set(id, entry)
  })
  return { id, name: input.name, kind: input.kind, order, hidden: false, parent, unique: false, calc: null, target: null, listed: input.kind !== 'reference', owned: false, several: false, required: false, description: '', defaultValue: null, limits: null }
}

export function listTables(doc: Y.Doc): Table[] {
  const tables: Table[] = []
  const unsettled = unsettledConfiguration(doc)
  for (const [id, entry] of tablesMap(doc)) {
    const order = entry.get('order')
    if (typeof order !== 'string') continue
    const name = entry.get('name')
    const inConflict = unsettled.get(`tables|${id}`) as TableConfigPart[] | undefined
    tables.push({ id, order, name: typeof name === 'string' ? name : '', ...(inConflict ? { unsettled: inConflict } : {}) })
  }
  return tables.sort(byOrder)
}

export function addTable(doc: Y.Doc, name: string, givenId?: string): Table {
  const id = givenId ?? makeId()
  const order = keyBetween(lastOrder(listTables(doc)), null)
  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    entry.set('name', name)
    entry.set('order', order)
    tablesMap(doc).set(id, entry)
  })
  return { id, name, order }
}

export function renameTable(doc: Y.Doc, id: string, name: string): void {
  const entry = tablesMap(doc).get(id)
  if (!entry) throw new RefusedChange(`no table ${id}`)
  entry.set('name', name)
}

/** Remove a table with its fields and its records. A reference that pointed into it reads as empty afterwards. */
export function deleteTable(doc: Y.Doc, id: string): void {
  if (!tablesMap(doc).has(id)) throw new RefusedChange(`no table ${id}`)
  doc.transact(() => {
    for (const record of listRecords(doc, inTable(id))) deleteRecord(doc, record.id)
    for (const field of listFields(doc, id, { includeHidden: true })) deleteField(doc, field.id)
    tablesMap(doc).delete(id)
  })
}

/** Say which table's records a reference field points at. */
export function setFieldTarget(doc: Y.Doc, fieldId: string, table: string): void {
  if (requireField(doc, fieldId).kind !== 'reference') throw new RefusedChange(`field ${fieldId} is not a reference`)
  if (typeof table !== 'string' || !tablesMap(doc).has(table)) throw new RefusedChange(`no table ${String(table)}`)
  fieldsMap(doc).get(fieldId)!.set('target', table)
}

export function renameField(doc: Y.Doc, id: string, name: string): void {
  requireField(doc, id)
  fieldsMap(doc).get(id)!.set('name', name)
}

/** Hiding keeps every stored value; it only takes the field out of view. */
export function setFieldHidden(doc: Y.Doc, id: string, hidden: boolean): void {
  requireField(doc, id)
  doc.transact(() => {
    fieldsMap(doc).get(id)!.set('hidden', hidden)
    settles(doc, 'fields', id, 'hidden')
  })
}

/** Move a field to `index` among its siblings, hidden ones included. */
export function moveField(doc: Y.Doc, id: string, index: number): void {
  const field = requireField(doc, id)
  const siblings = listFields(doc, field.parent, { includeHidden: true }).filter((other) => other.id !== id)
  fieldsMap(doc)
    .get(id)!
    .set('order', orderForIndex(siblings.map((other) => other.order), clamp(index, siblings.length)))
}

function clamp(index: number, max: number): number {
  return Math.max(0, Math.min(index, max))
}

/** Remove a field with its choices and its values. */
export function deleteField(doc: Y.Doc, id: string): void {
  doc.transact(() => {
    fieldsMap(doc).delete(id)
    for (const map of [linksMap(doc), outcomesMap(doc), countsMap(doc)]) {
      for (const key of map.keys()) if (key.split('|')[0] === id) map.delete(key)
    }
    for (const key of conflictsMap(doc).keys()) if (valueOfEntry(key)?.field === id) conflictsMap(doc).delete(key)
    emptyRichText(doc, (field) => field === id)
    for (const [choiceId, entry] of choicesMap(doc)) if (entry.get('field') === id) choicesMap(doc).delete(choiceId)
    for (const entry of recordsMap(doc).values()) if (entry.has(id)) entry.delete(id)
  })
}

export function listChoices(doc: Y.Doc, fieldId: string): Choice[] {
  const choices: Choice[] = []
  for (const [id, entry] of choicesMap(doc)) {
    const order = entry.get('order')
    if (entry.get('field') !== fieldId || typeof order !== 'string') continue
    const name = entry.get('name')
    choices.push({ id, field: fieldId, order, name: typeof name === 'string' ? name : '' })
  }
  return choices.sort(byOrder)
}

export function addChoice(doc: Y.Doc, fieldId: string, name: string, givenId?: string): Choice {
  if (requireField(doc, fieldId).kind !== 'choice') throw new RefusedChange('only a choice field has choices')
  const id = givenId ?? makeId()
  const order = keyBetween(lastOrder(listChoices(doc, fieldId)), null)
  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    entry.set('field', fieldId)
    entry.set('name', name)
    entry.set('order', order)
    choicesMap(doc).set(id, entry)
  })
  return { id, field: fieldId, name, order }
}

export function renameChoice(doc: Y.Doc, id: string, name: string): void {
  const entry = choicesMap(doc).get(id)
  if (!entry) throw new RefusedChange(`no choice ${id}`)
  entry.set('name', name)
}

export function getChoice(doc: Y.Doc, id: string): Choice | null {
  const field = choicesMap(doc).get(id)?.get('field')
  return typeof field === 'string' ? (listChoices(doc, field).find((choice) => choice.id === id) ?? null) : null
}

/** Records that held the choice read as empty afterwards. */
export function deleteChoice(doc: Y.Doc, id: string): void {
  choicesMap(doc).delete(id)
}

/**
 * Whether `value` is one the field's kind can hold. A choice is checked
 * against the choices that exist now, so a value pointing at a deleted choice
 * stops being valid.
 */
function fits(doc: Y.Doc, field: Field, value: unknown): value is Value {
  if (value === null) return true
  switch (field.kind) {
    case 'text':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'checkbox':
      return typeof value === 'boolean'
    case 'date':
      return isCalendarDate(value)
    case 'choice':
      return typeof value === 'string' && choicesMap(doc).get(value)?.get('field') === field.id
    case 'link':
      return typeof value === 'string' && isWebAddress(value)
    case 'document':
      return isDocumentLink(value)
    case 'schedule':
      return typeof value === 'string' && parseSchedule(value) !== null
    case 'reference': {
      // The id of a record of the level the field points at. A record deleted
      // since, or a field pointed elsewhere, leaves a value that no longer fits.
      if (typeof value !== 'string' || !field.target) return false
      const parent = recordsMap(doc).get(value) && readParent(recordsMap(doc).get(value)!)
      return parent !== undefined && (parent?.field ?? null) === field.target.level
    }
    case 'person':
      // An account id. Who may open the collection changes outside the
      // document, so membership is not something a stored value can be held to.
      return typeof value === 'string' && value !== '' && value.length <= 200
    case 'richtext':
    case 'counter':
    case 'calculated':
      // Formatted text and a counter's subtotals are stored beside the
      // record, and a calculated value is stored nowhere.
      return false
  }
}

function readParent(entry: Entry): RecordItem['parent'] | undefined {
  const record = entry.get(PARENT_RECORD)
  const field = entry.get(PARENT_FIELD)
  if (record === undefined && field === undefined) return null
  if (typeof record !== 'string' || typeof field !== 'string') return undefined
  return { record, field }
}

type Derive = (field: Field, record: string) => number | undefined | Unsettled

/** What each record points at through each reference field that holds several, by `field|record`, in the order arranged. */
type Linked = ReadonlyMap<string, string[]>

const NO_LINKS: Linked = new Map()

// A link to a record that is gone, or that is no longer of the table its field points at, is left out. Only the
// links of `fields` are read, and with `of`, only those from that one record.
function linkedTargets(doc: Y.Doc, fields: ReadonlyMap<string, Field>, of?: string): Linked {
  const found = new Map<string, { id: string; order: string }[]>()
  for (const [key, value] of linksMap(doc)) {
    const [fieldId, from, to] = key.split('|')
    const field = fields.get(fieldId!)
    if (!field?.several || !from || !to || (of !== undefined && from !== of) || !fits(doc, field, to)) continue
    const at = `${fieldId}|${from}`
    found.set(at, [...(found.get(at) ?? []), { id: to, order: typeof value === 'string' ? value : FIRST_KEY }])
  }
  return new Map([...found].map(([at, links]) => [at, links.sort(byOrder).map((link) => link.id)]))
}

/**
 * What a read sees of a field that holds one value on a stored record: the
 * candidates when two or more that fit are in conflict, and otherwise the value
 * that stands, which may not fit. Once all candidates but one no longer fit,
 * as when the records or choices the others named are deleted, that one stands.
 */
function standing(doc: Y.Doc, conflicted: ConflictedValues, field: Field, id: string, entry: Entry): { candidates: Candidate[] } | { value: unknown } {
  const value = entry.get(field.id)
  const rivals = conflicted.get(`${field.id}|${id}`)
  if (!rivals) return { value }
  // What is stored is the one Yjs happened to keep, or what someone wrote
  // since without having seen the conflict: a candidate like the others.
  const stored = value === undefined ? null : value
  const candidates: Candidate[] = []
  for (const each of [...rivals, { value: stored, by: UNKNOWN_WRITER }]) {
    if (fits(doc, field, each.value) && !candidates.some((other) => other.value === each.value)) candidates.push(each as Candidate)
  }
  if (candidates.length > 1) return { candidates }
  return candidates.length === 1 ? { value: candidates[0]!.value } : { value }
}

/** The records a stored record points at through a reference field: all it holds, or its one value. A reference in conflict points at none of its candidates. */
function targetsOf(doc: Y.Doc, linked: Linked, conflicted: ConflictedValues, field: Field, id: string, entry: Entry): string[] {
  if (field.several) return linked.get(`${field.id}|${id}`) ?? []
  const held = standing(doc, conflicted, field, id, entry)
  return 'value' in held && typeof held.value === 'string' && fits(doc, field, held.value) ? [held.value] : []
}

/** The records a reference field in conflict on a stored record could settle on pointing at. */
function candidateTargets(doc: Y.Doc, conflicted: ConflictedValues, field: Field, id: string, entry: Entry): string[] {
  if (field.several) return []
  const held = standing(doc, conflicted, field, id, entry)
  return 'candidates' in held ? held.candidates.flatMap((each) => (typeof each.value === 'string' ? [each.value] : [])) : []
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/**
 * The values that are worked out when read: a counter's subtotals added up,
 * and a calculated field's count or sum over the records that point at its
 * record through a reference field. A counter nobody has counted on has no
 * value; a calculation has one unless it is unsettled: when the number it
 * adds up is in conflict on a record it reads, or a reference in conflict
 * could settle on pointing at its record.
 */
function deriver(doc: Y.Doc, fields: Map<string, Field>, linked: Linked, conflicted: ConflictedValues, level?: string | null): Derive {
  const tallies = new Map<string, number>()
  for (const [key, value] of countsMap(doc)) {
    if (!isNumber(value)) continue
    const [field, record] = key.split('|')
    tallies.set(`${field}|${record}`, (tallies.get(`${field}|${record}`) ?? 0) + value)
  }
  const calculations = [...fields.values()].filter((field) => (level === undefined || field.parent === level) && field.kind === 'calculated' && field.calc !== null && readsFrom(fields, field, field.calc) !== undefined)
  const results = new Map<string, number>()
  const unsure = new Set<string>()
  if (calculations.length > 0) {
    for (const [id, entry] of recordsMap(doc)) {
      const level = readParent(entry)?.field ?? null
      for (const field of calculations) {
        const over = fields.get(field.calc!.over)!
        if (level !== over.parent) continue
        for (const owner of candidateTargets(doc, conflicted, over, id, entry)) unsure.add(`${field.id}|${owner}`)
        const owners = targetsOf(doc, linked, conflicted, over, id, entry)
        const sum = field.calc!.sum === null ? null : fields.get(field.calc!.sum)!
        const held = sum === null ? { value: 1 } : sum.kind === 'counter' ? { value: tallies.get(`${sum.id}|${id}`) } : standing(doc, conflicted, sum, id, entry)
        for (const owner of owners) {
          const key = `${field.id}|${owner}`
          if ('candidates' in held) unsure.add(key)
          else results.set(key, (results.get(key) ?? 0) + (isNumber(held.value) ? held.value : 0))
        }
      }
    }
  }
  return (field, record) => {
    if (field.kind === 'counter') return tallies.get(`${field.id}|${record}`)
    // What it reads is in conflict, so it has no value on any record until that is settled.
    if (field.unsettled?.includes('calc')) return UNSETTLED
    if (!calculations.includes(field)) return undefined
    return unsure.has(`${field.id}|${record}`) ? UNSETTLED : (results.get(`${field.id}|${record}`) ?? 0)
  }
}

/** The calculated fields that read what they are set to read, by id. */
export function workingCalculations(doc: Y.Doc): Set<string> {
  const fields = allFields(doc)
  return new Set([...fields.values()].filter((field) => field.kind === 'calculated' && field.calc !== null && readsFrom(fields, field, field.calc) !== undefined).map((field) => field.id))
}

/**
 * The level whose records a calculation reads, or undefined when it names
 * nothing it can read: the records that point at the field's own level
 * through a reference field.
 */
function readsFrom(fields: Map<string, Field>, field: Field, calc: Calculation): string | null | undefined {
  const over = fields.get(calc.over)
  if (over?.kind !== 'reference' || over.target === null || over.target.level !== field.parent) return undefined
  const from = over.parent
  if (calc.sum === null) return from
  const sum = fields.get(calc.sum)
  return sum?.parent === from && (sum.kind === 'number' || sum.kind === 'counter') ? from : undefined
}

type ConflictedValues = ReadonlyMap<string, Candidate[]>

/** The values conflicted against each field of each record, by `field|record`. */
function conflictedValues(doc: Y.Doc): Map<string, Candidate[]> {
  const conflicted = new Map<string, Candidate[]>()
  for (const [key, held] of conflictsMap(doc)) {
    const of = valueOfEntry(key)
    if (!of || typeof held !== 'object' || held === null) continue
    const { value } = held as { value?: unknown }
    if (!isStored(value)) continue
    const at = `${of.field}|${of.record}`
    conflicted.set(at, [...(conflicted.get(at) ?? []), { value, by: writerOf(held) }])
  }
  return conflicted
}

const isStored = (value: unknown): value is Value => value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))

/** Each level's fields, in the order `fields` holds them, by the level: a table's id, or null for the document's own. */
function byLevel(fields: Map<string, Field>): Map<string | null, Field[]> {
  const levels = new Map<string | null, Field[]>()
  for (const field of fields.values()) {
    const level = levels.get(field.parent)
    if (level) level.push(field)
    else levels.set(field.parent, [field])
  }
  return levels
}

function readRecord(doc: Y.Doc, levels: Map<string | null, Field[]>, derive: Derive, conflicted: ConflictedValues, linked: Linked, id: string, entry: Entry): RecordItem | null {
  const order = entry.get(ORDER)
  const parent = readParent(entry)
  if (typeof order !== 'string' || parent === undefined) return null
  const values: Record<string, Value> = {}
  const unfit: Record<string, Value> = {}
  const conflicts: Record<string, Candidate[]> = {}
  const unsettled: string[] = []
  const links: Record<string, string[]> = {}
  for (const field of levels.get(parent?.field ?? null) ?? []) {
    if (field.kind === 'richtext') continue
    if (field.several) {
      const held = linked.get(`${field.id}|${id}`)
      if (held) links[field.id] = held
      continue
    }
    if (field.kind === 'counter' || field.kind === 'calculated') {
      const derived = derive(field, id)
      if (isUnsettled(derived)) unsettled.push(field.id)
      else if (derived !== undefined) values[field.id] = derived
      continue
    }
    const held = standing(doc, conflicted, field, id, entry)
    if ('candidates' in held) {
      conflicts[field.id] = held.candidates
      unsettled.push(field.id)
      continue
    }
    const value = held.value
    if (value === undefined || value === null) continue
    if (fits(doc, field, value)) values[field.id] = value
    // A choice that was deleted leaves its id behind, which is nothing anyone wrote.
    else if (CHANGEABLE_KINDS.includes(field.kind) && (typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && field.kind !== 'choice'))) unfit[field.id] = value
  }
  return { id, order, parent, values, ...(Object.keys(links).length > 0 ? { links } : {}), ...(Object.keys(unfit).length > 0 ? { unfit } : {}), ...(Object.keys(conflicts).length > 0 ? { conflicts } : {}), ...(unsettled.length > 0 ? { unsettled } : {}) }
}

/** Every record of a table, as `inTable` names it, or the document's own, in order. */
export function listRecords(doc: Y.Doc, parent: RecordItem['parent'] = null): RecordItem[] {
  if (!listed(doc, parent)) return []
  return readAt(doc, parent, recordsMap(doc)).sort(byOrder)
}

/** Whether the records under `parent` are listed: the document's own, or a table's while the table is there. */
function listed(doc: Y.Doc, parent: RecordItem['parent']): boolean {
  return parent === null || (parent.record === TABLE_OWNER && tablesMap(doc).has(parent.field))
}

function sameParent(a: RecordItem['parent'], b: { record: string; field: string }): boolean {
  return a !== null && a.record === b.record && a.field === b.field
}

const under = (at: RecordItem['parent'] | undefined, parent: RecordItem['parent']): boolean => at !== undefined && (parent === null ? at === null : sameParent(at, parent))

/**
 * The records among `entries` under `parent`, read with only that level's
 * fields, links and calculations. With `of`, the entries are that one record.
 */
function readAt(doc: Y.Doc, parent: RecordItem['parent'], entries: Iterable<[string, Entry]>, of?: string): RecordItem[] {
  const fields = allFields(doc)
  const levels = byLevel(fields)
  const level = parent?.field ?? null
  const own = levels.get(level) ?? []
  // A calculation reads the links of the reference field it counts over, which sits at another level.
  const read = new Map([...own, ...own.flatMap((field) => (field.calc ? [fields.get(field.calc.over)] : []))].flatMap((field) => (field ? [[field.id, field] as const] : [])))
  const conflicted = conflictedValues(doc)
  const counted = own.some((field) => field.kind === 'calculated') ? linkedTargets(doc, read) : NO_LINKS
  const derive = deriver(doc, fields, counted, conflicted, level)
  const linked = of !== undefined ? linkedTargets(doc, read, of) : counted !== NO_LINKS ? counted : linkedTargets(doc, read)
  const records: RecordItem[] = []
  for (const [id, entry] of entries) {
    if (!under(readParent(entry), parent)) continue
    const record = readRecord(doc, levels, derive, conflicted, linked, id, entry)
    if (record) records.push(record)
  }
  return records
}

export function getRecord(doc: Y.Doc, id: string): RecordItem | null {
  const entry = recordsMap(doc).get(id)
  const parent = entry && readParent(entry)
  if (!entry || parent === undefined || !listed(doc, parent)) return null
  return readAt(doc, parent, [[id, entry]], id)[0] ?? null
}

/** The order of every record `listRecords` lists under `parent`, in order, reading nothing else. */
function ordersAt(doc: Y.Doc, parent: RecordItem['parent']): { id: string; order: string }[] {
  if (!listed(doc, parent)) return []
  const found: { id: string; order: string }[] = []
  for (const [id, entry] of recordsMap(doc)) {
    const order = entry.get(ORDER)
    if (typeof order === 'string' && under(readParent(entry), parent)) found.push({ id, order })
  }
  return found.sort(byOrder)
}

function requireRecord(doc: Y.Doc, id: string): RecordItem {
  const record = getRecord(doc, id)
  if (!record) throw new RefusedChange(`no record ${id}`)
  return record
}

function checkValue(doc: Y.Doc, record: { parent: RecordItem['parent'] }, fieldId: string, value: unknown): void {
  const field = requireField(doc, fieldId)
  if (field.parent !== (record.parent?.field ?? null)) {
    throw new RefusedChange(`field ${fieldId} does not belong to this record`)
  }
  if (field.several) throw new RefusedChange(`field ${fieldId} holds several records: add and remove its links`)
  if (!fits(doc, field, value)) throw new RefusedChange(`value does not fit ${field.kind} field ${fieldId}`)
}

/**
 * Whether a record points at `value` through a field: among all a reference
 * that holds several points at, or as the one value any other field holds.
 * Unsettled where the field is in conflict and `value` is one of its candidates.
 */
export function holds(record: RecordItem, fieldId: string, value: Value): Verdict {
  const held = record.links?.[fieldId]
  if (held) return typeof value === 'string' && held.includes(value)
  const candidates = record.conflicts?.[fieldId]
  if (candidates) return candidates.some((each) => each.value === value) ? UNSETTLED : false
  if (record.unsettled?.includes(fieldId)) return UNSETTLED
  return (record.values[fieldId] ?? null) === value
}

export function addRecord(
  doc: Y.Doc,
  // A template passes its own id, so applying it twice combines into one record.
  input: { parent: NonNullable<RecordItem['parent']>; values?: Record<string, Value>; id?: string },
): RecordItem {
  const parent = input?.parent
  if (!parent) throw new RefusedChange('a record belongs to a table')
  if (!(parent.record === TABLE_OWNER && tablesMap(doc).has(parent.field))) throw new RefusedChange(`no table ${parent.field}`)
  // A record made among those that point at one through a field that holds several starts with that link.
  const fields = allFields(doc)
  const pointed = Object.entries(input.values ?? {}).filter(([fieldId, value]) => fields.get(fieldId)?.several && value !== null)
  const given = Object.fromEntries(Object.entries(input.values ?? {}).filter(([fieldId]) => !fields.get(fieldId)?.several))
  for (const [fieldId, value] of Object.entries(given)) checkValue(doc, { parent }, fieldId, value)
  for (const [fieldId, value] of pointed) {
    const field = fields.get(fieldId)!
    if (field.parent !== parent.field) throw new RefusedChange(`field ${fieldId} does not belong to this record`)
    if (typeof value !== 'string' || !fits(doc, field, value)) throw new RefusedChange(`value does not fit ${field.kind} field ${fieldId}`)
  }
  // A field's default fills in only what was not said: a value given as null stays empty.
  const values: Record<string, Value> = {}
  for (const field of fields.values()) {
    if (field.parent === parent.field && field.defaultValue !== null && !(field.id in given) && fits(doc, field, field.defaultValue)) values[field.id] = field.defaultValue
  }
  Object.assign(values, given)

  const id = input.id ?? makeId()
  const order = keyBetween(lastOrder(ordersAt(doc, parent)), null)
  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    entry.set(ORDER, order)
    entry.set(PARENT_RECORD, parent.record)
    entry.set(PARENT_FIELD, parent.field)
    for (const [fieldId, value] of Object.entries(values)) if (value !== null) entry.set(fieldId, value)
    recordsMap(doc).set(id, entry)
    for (const [fieldId, to] of pointed) linksMap(doc).set(linkKey(fieldId, id, to as string), FIRST_KEY)
  })
  return { id, order, parent, values: { ...values }, ...(pointed.length > 0 ? { links: Object.fromEntries(pointed.map(([fieldId, to]) => [fieldId, [to as string]])) } : {}) }
}

export function setValue(doc: Y.Doc, recordId: string, fieldId: string, value: Value): void {
  checkValue(doc, requireRecord(doc, recordId), fieldId, value)
  const entry = recordsMap(doc).get(recordId)!
  doc.transact(() => {
    if (value === null) entry.delete(fieldId)
    else entry.set(fieldId, value)
    // Writing a field settles its conflict: whoever writes has seen every candidate this copy holds.
    for (const key of [...conflictsMap(doc).keys()]) if (key.startsWith(conflictPrefix(fieldId, recordId))) conflictsMap(doc).delete(key)
  })
}

/** Every field of a record that is in conflict, wherever the record sits. */
export function listConflicts(doc: Y.Doc): { record: RecordItem; field: Field; candidates: Candidate[] }[] {
  const places = new Set<string>()
  for (const key of conflictsMap(doc).keys()) {
    const at = valueOfEntry(key)
    if (at) places.add(`${at.field}|${at.record}`)
  }
  const fields = allFields(doc)
  const found: { record: RecordItem; field: Field; candidates: Candidate[] }[] = []
  for (const place of places) {
    const [fieldId, recordId] = place.split('|')
    const field = fields.get(fieldId!)
    const record = recordId ? getRecord(doc, recordId) : null
    const candidates = field && record?.conflicts?.[field.id]
    if (field && record && candidates) found.push({ record, field, candidates })
  }
  return found
}

/**
 * Put a field of a record in conflict, holding values set without sight of each other.
 * The room calls this as it combines them, the one moment both are known.
 * Answers false when there is nothing here to hold them on.
 */
export function addConflict(doc: Y.Doc, recordId: string, fieldId: string, candidates: { value: unknown; by: string }[]): boolean {
  const field = allFields(doc).get(fieldId)
  const entry = recordsMap(doc).get(recordId)
  if (!field || !entry || field.several || ['richtext', 'counter', 'calculated'].includes(field.kind)) return false
  if (field.parent !== (readParent(entry)?.field ?? null)) return false
  const held = candidates.filter((each): each is Candidate => isStored(each.value))
  if (held.length === 0) return false
  doc.transact(() => {
    // A key of its own for each, so the entries of two combinings never replace one another.
    for (const each of held) conflictsMap(doc).set(`${conflictPrefix(fieldId, recordId)}${makeId()}`, conflictEntry(each.value, each.by))
  })
  return true
}

/** Move a record to `index` among the records of its table. */
export function moveRecord(doc: Y.Doc, id: string, index: number): void {
  const record = requireRecord(doc, id)
  const others = ordersAt(doc, record.parent).filter((other) => other.id !== id)
  recordsMap(doc)
    .get(id)!
    .set(ORDER, orderForIndex(others.map((other) => other.order), clamp(index, others.length)))
}

/**
 * Put a record at `to` among `shown`, the records listed where it was dragged,
 * which can be only some of its table. It lands straight after the one now
 * above it there, so records not shown keep their places around it.
 */
export function moveShown(doc: Y.Doc, id: string, shown: string[], to: number): void {
  const record = requireRecord(doc, id)
  const all = ordersAt(doc, record.parent).filter((other) => other.id !== id)
  const others = shown.filter((other) => other !== id)
  const place = (other: string | undefined) => (other === undefined ? -1 : all.findIndex((each) => each.id === other))
  const above = others.slice(0, Math.max(0, to)).reverse().map(place).find((index) => index >= 0)
  const below = others.slice(Math.max(0, to)).map(place).find((index) => index >= 0)
  moveRecord(doc, id, above !== undefined ? above + 1 : (below ?? all.length))
}

/** Whether a block can nest a table's records by this field: a reference that holds one record of its own table. */
export function nests(field: Field): boolean {
  return field.kind === 'reference' && !field.several && field.target !== null && field.target.level === field.parent
}

/**
 * Put a record at `to` among `shown`, the rows of a block that nests by the
 * field `nestBy`, top to bottom as it was dragged through them. It takes the
 * place of the row it lands on, under what that row is under, or goes after
 * the last row beside it, and everything under it comes along. A drop among
 * the rows under it changes nothing.
 */
export function moveInOutline(doc: Y.Doc, id: string, shown: string[], to: number, nestBy: string): void {
  const record = requireRecord(doc, id)
  const field = requireField(doc, nestBy)
  if (!nests(field) || field.parent !== (record.parent?.field ?? null)) throw new RefusedChange(`field ${nestBy} does not nest this record`)
  const list = new Map(nest(listRecords(doc, record.parent), nestBy).map((other) => [other.id, other]))
  const inside = (other: string): boolean => {
    for (let at = list.get(other)?.under ?? null; at !== null; at = list.get(at)?.under ?? null) if (at === id) return true
    return false
  }
  const others = shown.filter((other) => other !== id && list.has(other))
  if (others[to - 1] !== undefined && inside(others[to - 1]!)) return
  // What is under it follows it, so the rows that say where it lands are those outside it.
  const rows = others.filter((other) => !inside(other))
  const at = others.slice(0, Math.max(0, to)).length
  const prev = rows[at - 1] === undefined ? undefined : list.get(rows[at - 1]!)
  const next = rows[at] === undefined ? undefined : list.get(rows[at]!)
  const under = next ? next.under : (prev?.under ?? null)
  // The order key is one for the whole table, so it is set among the rows it lands between wherever they sit.
  const beside = [...list.values()].filter((other) => other.id !== id && other.under === under)
  const index = next ? beside.findIndex((each) => each.id === next.id) : beside.length
  const keys = beside.map((other) => other.order)
  doc.transact(() => {
    const was = list.get(id)!
    if (was.under !== under || was.closes !== null) setValue(doc, id, nestBy, under)
    recordsMap(doc).get(id)!.set(ORDER, keyBetween(keys[index - 1] ?? null, keys[index] ?? null))
  })
}

/** The different texts a text field holds across every record of its level, in alphabetical order. The candidates of a value in conflict are none of them. */
export function valuesOf(doc: Y.Doc, fieldId: string): string[] {
  const field = getField(doc, fieldId)
  if (field?.kind !== 'text') return []
  const found = new Set<string>()
  for (const record of levelRecords(doc, field.parent)) {
    const value = record.values[fieldId]
    if (typeof value === 'string' && value.trim() !== '') found.add(value.trim())
  }
  return [...found].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
}

/** Whether the page of a record a reference field points at lists the records that point there. */
export function setFieldListed(doc: Y.Doc, fieldId: string, listed: boolean): void {
  if (requireField(doc, fieldId).kind !== 'reference') throw new RefusedChange(`field ${fieldId} is not a reference`)
  doc.transact(() => {
    if (listed) fieldsMap(doc).get(fieldId)!.delete('unlisted')
    else fieldsMap(doc).get(fieldId)!.set('unlisted', true)
    settles(doc, 'fields', fieldId, 'unlisted')
  })
}

/**
 * Whether a reference field's record belongs to the record it points at. One
 * that does is deleted with it; one that does not only loses what it pointed at.
 */
export function setFieldOwned(doc: Y.Doc, fieldId: string, owned: boolean): void {
  if (requireField(doc, fieldId).kind !== 'reference') throw new RefusedChange(`field ${fieldId} is not a reference`)
  doc.transact(() => {
    if (owned) fieldsMap(doc).get(fieldId)!.set('owned', true)
    else fieldsMap(doc).get(fieldId)!.delete('owned')
    settles(doc, 'fields', fieldId, 'owned')
  })
}

/**
 * The reference fields through which other records point at the records of
 * `level`, for a record's page to list them by: the document's own first,
 * then each table's.
 */
export function referringFields(doc: Y.Doc, level: string | null): Field[] {
  return [null, ...listTables(doc).map((table) => table.id)].flatMap((parent) =>
    listFields(doc, parent).filter((field) => field.kind === 'reference' && field.listed && field.target !== null && field.target.level === level),
  )
}

/** Every record of one level: a table's, or with null the document's own. */
export function levelRecords(doc: Y.Doc, level: string | null): RecordItem[] {
  return listRecords(doc, level === null ? null : inTable(level))
}

/**
 * The records that point at `recordId` through a reference field, in their
 * own order, and apart those whose reference is in conflict with it among the
 * candidates.
 */
export function referrers(doc: Y.Doc, fieldId: string, recordId: string): Placing<RecordItem> {
  const field = getField(doc, fieldId)
  const found: Placing<RecordItem> = { placed: [], unplaced: [] }
  if (!field || field.kind !== 'reference') return found
  for (const record of levelRecords(doc, field.parent)) {
    const verdict = holds(record, fieldId, recordId)
    if (verdict === true) found.placed.push(record)
    else if (verdict === UNSETTLED) found.unplaced.push(record)
  }
  return found
}

/** Name a person in a person field, or clear it with null, remembering what they were called. */
export function setPerson(doc: Y.Doc, recordId: string, fieldId: string, person: { id: string; name: string } | null): void {
  if (requireField(doc, fieldId).kind !== 'person') throw new RefusedChange(`field ${fieldId} does not hold a person`)
  doc.transact(() => {
    setValue(doc, recordId, fieldId, person?.id ?? null)
    if (person) peopleMap(doc).set(person.id, person.name)
  })
}

/** What a person was called when last picked in this document, or null if they never were. */
export function rememberedName(doc: Y.Doc, personId: string): string | null {
  const name = peopleMap(doc).get(personId)
  return typeof name === 'string' ? name : null
}

/**
 * Add `by` to a counter, or take away with a negative number. Counts made on
 * devices that could not see each other all survive combining.
 */
export function countBy(doc: Y.Doc, recordId: string, fieldId: string, by: number): void {
  const field = requireField(doc, fieldId)
  if (field.kind !== 'counter') throw new RefusedChange(`field ${fieldId} is not a counter`)
  if (field.parent !== (requireRecord(doc, recordId).parent?.field ?? null)) {
    throw new RefusedChange(`field ${fieldId} does not belong to this record`)
  }
  if (!isNumber(by)) throw new RefusedChange('a counter counts by a number')
  const key = `${fieldId}|${recordId}|${doc.clientID}`
  const mine = countsMap(doc).get(key)
  countsMap(doc).set(key, (isNumber(mine) ? mine : 0) + by)
}

/** What ties records to the ones they go with when those are deleted. */
interface Belonging {
  /** For each record, the records that point at it through a reference field that says its record is owned. */
  owned: Map<string, string[]>
  /** For each record that is owned, what it points at through each such field. */
  owners: Map<string, string[][]>
}

// A record whose owning reference is in conflict belongs to none of its candidates until it is settled.
function belonging(doc: Y.Doc): Belonging {
  const fields = allFields(doc)
  const linked = linkedTargets(doc, fields)
  const conflicted = conflictedValues(doc)
  const owning = [...fields.values()].filter((field) => field.owned)
  const tied: Belonging = { owned: new Map(), owners: new Map() }
  const add = <T>(into: Map<string, T[]>, key: string, item: T) => into.set(key, [...(into.get(key) ?? []), item])
  for (const [recordId, entry] of recordsMap(doc)) {
    const level = readParent(entry)?.field ?? null
    for (const field of owning) {
      // A value left from before the field was pointed elsewhere names a record this one does not belong to.
      const targets = field.parent === level ? targetsOf(doc, linked, conflicted, field, recordId, entry).filter((target) => target !== recordId) : []
      if (targets.length === 0) continue
      add(tied.owners, recordId, targets)
      for (const target of targets) if (!tied.owned.get(target)?.includes(recordId)) add(tied.owned, target, recordId)
    }
  }
  return tied
}

// What goes once the records in `gone` have: what belongs to one of them and, where its field holds several, to
// nothing else still there.
function taken(tied: Belonging, gone: ReadonlySet<string>, id: string): string[] {
  const freed = (tied.owned.get(id) ?? []).filter((each) => tied.owners.get(each)!.some((targets) => targets.every((target) => gone.has(target))))
  return freed.filter((each) => !gone.has(each))
}

// The records in `seeds` and, at every depth, the records that go once they have.
function goingWith(tied: Belonging, seeds: Iterable<string>): Set<string> {
  const found = new Set<string>(seeds)
  const queue = [...found]
  while (queue.length > 0) {
    for (const each of taken(tied, found, queue.pop()!)) {
      found.add(each)
      queue.push(each)
    }
  }
  return found
}

/** A record and, at every depth, the records that belong to it. */
export function withBelongings(doc: Y.Doc, id: string): Set<string> {
  return goingWith(belonging(doc), [id])
}

/** Something a person or an agent can remove that may take what others filled in with it. */
export type Removal = { record: string } | { table: string } | { field: string } | { choice: string } | { trim: string }

// By record, of the records `needed` names, the fields it holds something in.
// Text with nothing in it, an unticked checkbox, a counter at nothing and a
// calculated value are nothing anyone would have to put back.
function filledIn(doc: Y.Doc, fields: Map<string, Field>, linked: Linked, conflicted: ConflictedValues, needed: (id: string, entry: Entry) => boolean): Map<string, Set<string>> {
  const filled = new Map<string, Set<string>>()
  const mark = (record: string, field: string) => filled.set(record, (filled.get(record) ?? new Set<string>()).add(field))
  const derive = deriver(doc, fields, linked, conflicted)
  const levels = byLevel(fields)
  for (const [id, entry] of recordsMap(doc)) {
    if (!needed(id, entry)) continue
    const record = readRecord(doc, levels, derive, conflicted, linked, id, entry)
    if (!record) continue
    for (const [fieldId, value] of Object.entries(record.values)) {
      const kind = fields.get(fieldId)!.kind
      const nothing = kind === 'calculated' || value === false || (typeof value === 'string' && value.trim() === '') || (kind === 'counter' && value === 0)
      if (!nothing) mark(id, fieldId)
    }
    for (const held of [record.links, record.unfit, record.conflicts]) for (const fieldId of Object.keys(held ?? {})) mark(id, fieldId)
  }
  for (const key of doc.share.keys()) {
    if (!key.startsWith(RICH_PREFIX)) continue
    const [, fieldId, recordId] = key.split('|')
    if (!fieldId || !recordId || fields.get(fieldId)?.kind !== 'richtext') continue
    const entry = recordsMap(doc).get(recordId)
    if (!entry || !needed(recordId, entry)) continue
    if (fragmentText(doc.getXmlFragment(key)).trim() !== '') mark(recordId, fieldId)
  }
  return filled
}

/**
 * What removing something would lose. A record takes the records that belong
 * to it, a table takes its records and theirs, and each takes what the
 * records that stay held in a reference to one that goes. A value in conflict
 * loses a candidate where the choice or record it names goes, and that counts
 * as a value lost.
 */
export function lossOf(doc: Y.Doc, removal: Removal): Loss {
  const fields = allFields(doc)
  const linked = linkedTargets(doc, fields)
  const conflicted = conflictedValues(doc)
  const level = (entry: Entry) => readParent(entry)?.field ?? null
  if ('choice' in removal) {
    const of = choicesMap(doc).get(removal.choice)?.get('field')
    const field = typeof of === 'string' ? fields.get(of) : undefined
    const holding =
      field?.kind === 'choice'
        ? [...recordsMap(doc)].filter(([id, entry]) => {
            if (level(entry) !== field.parent) return false
            const held = standing(doc, conflicted, field, id, entry)
            return 'candidates' in held ? held.candidates.some((each) => each.value === removal.choice) : held.value === removal.choice
          })
        : []
    return { records: 0, belonging: 0, values: holding.length, stopped: [] }
  }
  if ('trim' in removal) {
    const held = new Map<string, number>()
    for (const key of linked.keys()) if (key.split('|')[0] === removal.trim) held.set(key, linked.get(key)!.length)
    return { records: 0, belonging: 0, values: [...held.values()].filter((count) => count > 1).length, stopped: [] }
  }
  const named = new Set<string>()
  const goneFields = new Set<string>()
  if ('record' in removal) named.add(removal.record)
  else if ('field' in removal) goneFields.add(removal.field)
  else {
    for (const [id, entry] of recordsMap(doc)) if (readParent(entry)?.record === TABLE_OWNER && level(entry) === removal.table) named.add(id)
    for (const field of fields.values()) if (field.parent === removal.table) goneFields.add(field.id)
  }
  const gone = goingWith(belonging(doc), named)
  // What was filled in matters only on a record that goes, and on one at the level of a field that goes.
  const goneLevels = new Set([...goneFields].flatMap((id) => (fields.has(id) ? [fields.get(id)!.parent] : [])))
  const filled = filledIn(doc, fields, linked, conflicted, (id, entry) => gone.has(id) || goneLevels.has(level(entry)))
  const levels = byLevel(fields)
  const loss: Loss = { records: 0, belonging: 0, values: 0, stopped: [] }
  for (const [id, entry] of recordsMap(doc)) {
    if (gone.has(id)) {
      // The reference a record belongs through is what takes it, not something it loses.
      const counted = !('record' in removal && id === removal.record) && [...(filled.get(id) ?? [])].some((fieldId) => !fields.get(fieldId)?.owned)
      if (counted) loss.records += 1
      if (counted && !named.has(id)) loss.belonging += 1
      continue
    }
    for (const field of levels.get(level(entry)) ?? []) {
      if (goneFields.has(field.id) ? filled.get(id)?.has(field.id) : field.kind === 'reference' && [...targetsOf(doc, linked, conflicted, field, id, entry), ...candidateTargets(doc, conflicted, field, id, entry)].some((target) => gone.has(target))) loss.values += 1
    }
  }
  for (const field of fields.values()) {
    if (goneFields.has(field.id) || field.kind !== 'calculated' || !field.calc) continue
    if (goneFields.has(field.calc.over) || (field.calc.sum !== null && goneFields.has(field.calc.sum))) loss.stopped.push(field.name)
  }
  return loss
}

/** Delete a record and, at every depth, the records that belong to it. */
export function deleteRecord(doc: Y.Doc, id: string): void {
  const doomed = withBelongings(doc, id)
  doc.transact(() => {
    for (const recordId of doomed) recordsMap(doc).delete(recordId)
    for (const key of linksMap(doc).keys()) {
      const [, from, to] = key.split('|')
      if (doomed.has(from!) || doomed.has(to!)) linksMap(doc).delete(key)
    }
    for (const key of outcomesMap(doc).keys()) if (doomed.has(key.split('|')[1]!)) outcomesMap(doc).delete(key)
    for (const key of countsMap(doc).keys()) if (doomed.has(key.split('|')[1]!)) countsMap(doc).delete(key)
    for (const key of conflictsMap(doc).keys()) {
      const at = valueOfEntry(key)
      if (at && doomed.has(at.record)) conflictsMap(doc).delete(key)
    }
    emptyRichText(doc, (_field, record) => doomed.has(record))
  })
}

function requireSeveral(doc: Y.Doc, fieldId: string): Field {
  const field = requireField(doc, fieldId)
  if (!field.several) throw new RefusedChange(`field ${fieldId} is not a reference that holds several records`)
  return field
}

/**
 * The links of a reference field that holds several: one for each record a
 * record points at, ordered within the record they lead from so what it
 * points at can be arranged by hand. A link whose record is gone, or that
 * leads to a record of a table the field no longer points at, is not listed.
 */
export function listLinks(doc: Y.Doc, fieldId: string): Link[] {
  const field = getField(doc, fieldId)
  if (!field?.several) return []
  const links: Link[] = []
  for (const [key, value] of linksMap(doc)) {
    const [owner, from, to] = key.split('|')
    if (owner !== fieldId || !from || !to || !recordsMap(doc).has(from) || !fits(doc, field, to)) continue
    links.push({ field: fieldId, from, to, order: typeof value === 'string' ? value : FIRST_KEY })
  }
  return links.sort((a, b) => (a.from !== b.from ? (a.from < b.from ? -1 : 1) : byOrder({ id: a.to, order: a.order }, { id: b.to, order: b.order })))
}

export function addLink(doc: Y.Doc, fieldId: string, from: string, to: string): void {
  const field = requireSeveral(doc, fieldId)
  if ((requireRecord(doc, from).parent?.field ?? null) !== field.parent) throw new RefusedChange(`field ${fieldId} does not belong to record ${from}`)
  if (!fits(doc, field, to)) throw new RefusedChange(`record ${to} is not one field ${fieldId} points at`)
  if (linksMap(doc).has(linkKey(fieldId, from, to))) return
  const siblings = listLinks(doc, fieldId).filter((link) => link.from === from)
  linksMap(doc).set(linkKey(fieldId, from, to), keyBetween(lastOrder(siblings), null))
}

/** Move a link to `index` among the links from the same record. */
export function moveLink(doc: Y.Doc, fieldId: string, from: string, to: string, index: number): void {
  const key = linkKey(fieldId, from, to)
  if (!linksMap(doc).has(key)) throw new RefusedChange('no such link')
  const siblings = listLinks(doc, fieldId).filter((link) => link.from === from && link.to !== to)
  linksMap(doc).set(key, orderForIndex(siblings.map((link) => link.order), clamp(index, siblings.length)))
}

export function removeLink(doc: Y.Doc, fieldId: string, from: string, to: string): void {
  linksMap(doc).delete(linkKey(fieldId, from, to))
}

/**
 * Say whether a reference field holds one record or several. Going to
 * several, the one each record held becomes its only link. Going back to one,
 * each record keeps the first it pointed at and the rest are removed.
 */
export function setFieldSeveral(doc: Y.Doc, fieldId: string, several: boolean): void {
  const field = requireField(doc, fieldId)
  if (field.kind !== 'reference') throw new RefusedChange(`field ${fieldId} is not a reference`)
  if (field.several === several) return
  const entry = fieldsMap(doc).get(fieldId)!
  const mine = [...recordsMap(doc)].filter(([, record]) => (readParent(record)?.field ?? null) === field.parent)
  doc.transact(() => {
    const first = new Map<string, string>()
    for (const link of listLinks(doc, fieldId)) if (!first.has(link.from)) first.set(link.from, link.to)
    // What the field holds is stored one way or the other, never both: whatever it does not read is cleared.
    for (const key of [...linksMap(doc).keys()]) if (key.split('|')[0] === fieldId) linksMap(doc).delete(key)
    for (const [id, record] of mine) {
      const value = record.get(fieldId)
      if (several) {
        if (typeof value === 'string' && fits(doc, field, value)) linksMap(doc).set(linkKey(fieldId, id, value), FIRST_KEY)
        if (record.has(fieldId)) record.delete(fieldId)
      } else if (first.has(id)) record.set(fieldId, first.get(id)!)
    }
    if (several) entry.set('several', true)
    else entry.delete('several')
    for (const key of [...conflictsMap(doc).keys()]) if (valueOfEntry(key)?.field === fieldId) conflictsMap(doc).delete(key)
  })
}

const UNIQUE_KINDS: FieldKind[] = ['text', 'number', 'date', 'link', 'document']

/** Mark a field as expected to hold a different value on every record of a list. */
export function setFieldUnique(doc: Y.Doc, fieldId: string, unique: boolean): void {
  if (!UNIQUE_KINDS.includes(requireField(doc, fieldId).kind)) throw new RefusedChange(`field ${fieldId} cannot be marked unique`)
  doc.transact(() => {
    fieldsMap(doc).get(fieldId)!.set('unique', unique)
    settles(doc, 'fields', fieldId, 'unique')
  })
}

/** Set what a field asks of its values. What is left out stays as it is; null takes a default or the limits away. */
export function setFieldRules(doc: Y.Doc, fieldId: string, rules: { required?: boolean; description?: string; defaultValue?: Value; limits?: Limits | null }): void {
  const field = requireField(doc, fieldId)
  const entry = fieldsMap(doc).get(fieldId)!
  doc.transact(() => {
    if (rules.required !== undefined) {
      if (rules.required && !REQUIRABLE.includes(field.kind)) throw new RefusedChange(`a ${field.kind} field cannot be required`)
      entry.set('required', rules.required)
      settles(doc, 'fields', fieldId, 'required')
    }
    if (rules.description !== undefined) {
      entry.set('description', rules.description)
      settles(doc, 'fields', fieldId, 'description')
    }
    if (rules.defaultValue !== undefined) {
      if (rules.defaultValue === null) entry.delete('default')
      else if (!DEFAULTABLE.includes(field.kind) || !fits(doc, field, rules.defaultValue)) throw new RefusedChange(`value does not fit as the default of ${field.kind} field ${fieldId}`)
      else entry.set('default', rules.defaultValue)
      settles(doc, 'fields', fieldId, 'default')
    }
    if (rules.limits !== undefined) {
      const limits = parseLimits(rules.limits, field.kind)
      // One value, so two people setting limits at once keep one person's whole.
      if (limits) entry.set('limits', JSON.stringify(limits))
      else entry.delete('limits')
      settles(doc, 'fields', fieldId, 'limits')
    }
  })
}

/** The kinds a field can be changed between: those whose value is one plain thing stored on the record. */
export const CHANGEABLE_KINDS: FieldKind[] = ['text', 'number', 'checkbox', 'date', 'link', 'choice']

export function canChangeKind(field: Field): boolean {
  return CHANGEABLE_KINDS.includes(field.kind)
}

const YES = ['yes', 'true', '1', 'y', 'x', '✓']
const NO = ['no', 'false', '0', 'n']

// What a stored value is as another kind, or undefined when it has no reading there.
function converted(doc: Y.Doc, field: Field, to: FieldKind, value: unknown): Value | undefined {
  // A choice is stored as an id, which only its name gives meaning anywhere else.
  const from = field.kind === 'choice' && typeof value === 'string' ? choicesMap(doc).get(value)?.get('name') : value
  if (to === 'choice') {
    const name = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
    if (name === '') return undefined
    return listChoices(doc, field.id).find((choice) => choice.name.trim().toLowerCase() === name.toLowerCase())?.id ?? addChoice(doc, field.id, name).id
  }
  if (to === 'text') {
    if (typeof from === 'string') return from
    if (typeof from === 'number') return String(from)
    if (typeof from === 'boolean') return from ? 'Yes' : 'No'
    return undefined
  }
  if (to === 'number') {
    if (typeof from === 'boolean') return from ? 1 : 0
    if (typeof from !== 'string' || from.trim() === '') return typeof from === 'number' ? from : undefined
    const number = Number(from.trim().replaceAll(',', ''))
    return Number.isFinite(number) ? number : undefined
  }
  if (to === 'checkbox') {
    if (typeof from === 'boolean') return from
    const word = typeof from === 'number' ? String(from) : typeof from === 'string' ? from.trim().toLowerCase() : ''
    return YES.includes(word) ? true : NO.includes(word) ? false : undefined
  }
  if (typeof from !== 'string') return undefined
  const trimmed = from.trim()
  if (to === 'date') return isCalendarDate(trimmed) ? trimmed : undefined
  if (to === 'link') return isWebAddress(trimmed) ? trimmed : undefined
  return undefined
}

/**
 * Change what kind of value a field holds. A value that reads as the new kind
 * is rewritten as it; one that does not is left as stored, where it shows as
 * blank and comes back when the field is changed back.
 */
export function setFieldKind(doc: Y.Doc, fieldId: string, kind: FieldKind): void {
  const field = requireField(doc, fieldId)
  if (field.kind === kind) return
  if (!canChangeKind(field) || !CHANGEABLE_KINDS.includes(kind)) throw new RefusedChange(`a ${field.kind} field cannot become ${String(kind)}`)
  doc.transact(() => {
    // Set first, so the choices a text field's values turn into have a choice field to belong to.
    fieldsMap(doc).get(fieldId)!.set('kind', kind)
    for (const entry of recordsMap(doc).values()) {
      const value = entry.get(fieldId)
      if (value === undefined || value === null) continue
      const next = converted(doc, field, kind, value)
      if (next !== undefined && next !== value) entry.set(fieldId, next)
    }
  })
}

export function canBeUnique(field: Field): boolean {
  return UNIQUE_KINDS.includes(field.kind)
}

/**
 * The records of one list that share their value of `fieldId` with another.
 * Text is compared without regard to case or surrounding spaces.
 */
export function duplicates(records: RecordItem[], fieldId: string): Set<string> {
  const holders = new Map<string, string[]>()
  for (const record of records) {
    const value = record.values[fieldId]
    if (value === undefined || value === null || value === '') continue
    const key = typeof value === 'string' ? `s:${value.trim().toLowerCase()}` : `${typeof value}:${String(value)}`
    holders.set(key, [...(holders.get(key) ?? []), record.id])
  }
  return new Set([...holders.values()].filter((ids) => ids.length > 1).flat())
}

/**
 * Say what a calculated field reads: the records that point at its record
 * through a reference field. It counts them, or adds up one of their number
 * or counter fields when `sum` names one.
 */
export function setCalculation(doc: Y.Doc, fieldId: string, calc: Calculation): void {
  const field = requireField(doc, fieldId)
  if (field.kind !== 'calculated') throw new RefusedChange(`field ${fieldId} is not calculated`)
  requireField(doc, calc.over)
  const fields = allFields(doc)
  if (readsFrom(fields, field, { over: calc.over, sum: null }) === undefined) throw new RefusedChange(`field ${calc.over} is not a reference that points at these records`)
  if (calc.sum !== null) {
    requireField(doc, calc.sum)
    if (readsFrom(fields, field, calc) === undefined) throw new RefusedChange(`field ${calc.sum} is not a number of the records read`)
  }
  doc.transact(() => {
    const entry = fieldsMap(doc).get(fieldId)!
    entry.set('over', calc.over)
    if (calc.sum === null) entry.delete('sum')
    else entry.set('sum', calc.sum)
    settles(doc, 'fields', fieldId, 'over', 'sum')
  })
}

const DATE_ONLY = isCalendarDate

/** What has happened to the occurrences of one record's schedule. */
export function listOutcomes(doc: Y.Doc, fieldId: string, recordId: string): Outcome[] {
  const outcomes: Outcome[] = []
  const prefix = `${fieldId}|${recordId}|`
  for (const [key, entry] of outcomesMap(doc)) {
    if (!key.startsWith(prefix)) continue
    const scheduled = key.slice(prefix.length)
    const state = entry.get('state')
    if (!DATE_ONLY(scheduled) || (state !== 'done' && state !== 'skipped' && state !== 'open')) continue
    const outcome: Outcome = { scheduled, state }
    const on = entry.get('on')
    const movedTo = entry.get('movedTo')
    if (DATE_ONLY(on)) outcome.on = on
    if (DATE_ONLY(movedTo)) outcome.movedTo = movedTo
    outcomes.push(outcome)
  }
  return outcomes.sort((a, b) => (a.scheduled < b.scheduled ? -1 : 1))
}

/** Record what happened to one occurrence, named by the date its pattern gave it. */
export function setOutcome(doc: Y.Doc, fieldId: string, recordId: string, outcome: Outcome): void {
  if (requireField(doc, fieldId).kind !== 'schedule') throw new RefusedChange(`field ${fieldId} is not a schedule`)
  requireRecord(doc, recordId)
  for (const date of [outcome.scheduled, outcome.on, outcome.movedTo]) {
    if (date !== undefined && !DATE_ONLY(date)) throw new RefusedChange(`not a date: ${String(date)}`)
  }
  const entry = new Y.Map<unknown>()
  entry.set('state', outcome.state)
  if (outcome.on) entry.set('on', outcome.on)
  if (outcome.movedTo) entry.set('movedTo', outcome.movedTo)
  outcomesMap(doc).set(`${fieldId}|${recordId}|${outcome.scheduled}`, entry)
}

/** Forget what happened to an occurrence, which makes it due again. */
export function clearOutcome(doc: Y.Doc, fieldId: string, recordId: string, scheduled: string): void {
  outcomesMap(doc).delete(`${fieldId}|${recordId}|${scheduled}`)
}

/** The formatted text one record holds in a rich text field, for an editor to bind to. */
export function richText(doc: Y.Doc, recordId: string, fieldId: string): Y.XmlFragment {
  const field = requireField(doc, fieldId)
  if (field.kind !== 'richtext') throw new RefusedChange(`field ${fieldId} is not rich text`)
  const record = requireRecord(doc, recordId)
  if (field.parent !== (record.parent?.field ?? null)) {
    throw new RefusedChange(`field ${fieldId} does not belong to this record`)
  }
  return doc.getXmlFragment(richKey(fieldId, recordId))
}

// What is said of the document's own records, which have no entry of their own to say it on.
const ownMap = (doc: Y.Doc) => doc.getMap<unknown>('own')

// The entry of what holds a level's records: a table, or for the document's own records the document.
function holderOf(doc: Y.Doc, level: string | null): Y.Map<unknown> | undefined {
  return level === null ? ownMap(doc) : tablesMap(doc).get(level)
}

/**
 * The text field the records of a level are named by, wherever one of them is
 * referred to: the one chosen while it exists, otherwise the first text field.
 * Unsettled while which one is chosen is in conflict, which leaves every record
 * of the level with an unsettled name. `level` is a table, or null for the
 * document's own records.
 */
export function nameField(doc: Y.Doc, level: string | null): Field | undefined | Unsettled {
  if (level !== null && unsettledConfiguration(doc).get(`tables|${level}`)?.includes('nameBy')) return UNSETTLED
  const chosen = holderOf(doc, level)?.get('nameBy')
  return titleField(typeof chosen === 'string' ? chosen : null, listFields(doc, level, { includeHidden: true }))
}

export function setNameField(doc: Y.Doc, table: string, fieldId: string): void {
  const holder = typeof table === 'string' ? tablesMap(doc).get(table) : undefined
  if (!holder) throw new RefusedChange(`no table ${String(table)}`)
  const field = getField(doc, fieldId)
  if (!field || field.parent !== table || field.kind !== 'text') throw new RefusedChange(`field ${fieldId} is not a text field of ${table}`)
  doc.transact(() => {
    holder.set('nameBy', fieldId)
    settles(doc, 'tables', table, 'nameBy')
  })
}
