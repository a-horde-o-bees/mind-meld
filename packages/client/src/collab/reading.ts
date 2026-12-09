import { formatSchedule, type Outcome, type Schedule } from '../lib/schedule'
import type { Channel } from './channel'
import type { FieldShape, ReadRecord } from './operations'
import { inTable, type Choice, type Field, type RecordItem, type Table, type Value } from './records'
import { frameIn, titleIn, type PersonName, type RowFrame } from './rows'

/**
 * What a block reads of a document: its tables, fields, choices and records,
 * got through the block's channel and nothing else, and handed over in the
 * form the blocks' code holds them in. It keeps what it has read, so it
 * stands for the document at one moment and a new one is made after a change.
 */
export interface Reading {
  tables(): Table[]
  /** A table's fields in order, without the hidden ones unless asked for. */
  fields(table: string | null, options?: { includeHidden?: boolean }): Field[]
  field(id: string): Field | null
  /** Every record of a table, in order. */
  records(table: string | null): RecordItem[]
  record(id: string): RecordItem | null
  choices(field: string): Choice[]
  /** The text field a table's records are called by. */
  nameField(table: string | null): Field | undefined
  /** What a record is called. */
  title(record: RecordItem): string
  /** What one field of a record has to say on a row, or null when it is empty. */
  frame(field: Field, record: RecordItem, personName: PersonName): RowFrame | null
  /** What has been recorded about the occurrences of a record's schedule. */
  outcomes(field: string, record: string): Outcome[]
  /** What records already hold in a text field, each once, for offering as it is typed again. */
  typed(field: string): string[]
}

/**
 * A read gives things in their order and not the key that orders them, so
 * each is keyed by its place: enough to sort by, and nothing to write back.
 */
export const placeKey = (index: number): string => String(index).padStart(8, '0')

function fieldOf(table: string, shape: FieldShape, index: number): Field {
  return {
    id: shape.id,
    name: shape.name,
    kind: shape.kind,
    order: placeKey(index),
    hidden: shape.hidden === true,
    parent: table,
    unique: shape.unique === true,
    calc: shape.calc ?? null,
    target: shape.target === undefined ? null : { level: shape.target },
    // Only a reference field says whether it is listed, and every other kind is by default.
    listed: shape.kind === 'reference' ? shape.listed === true : true,
    owned: shape.owned === true,
    several: shape.several === true,
    required: shape.required === true,
    description: shape.description ?? '',
    defaultValue: shape.default ?? null,
    limits: shape.limits ?? null,
  }
}

function recordOf(table: string, fields: ReadonlyMap<string, Field>, read: ReadRecord, index: number): RecordItem {
  const values: Record<string, Value> = {}
  const links: Record<string, string[]> = {}
  for (const [id, value] of Object.entries(read.values)) {
    const field = fields.get(id)
    // Formatted text is typed into where it is kept, and is no value a block holds.
    if (!field || field.kind === 'richtext') continue
    if (field.several) links[id] = value as string[]
    else if (field.kind === 'schedule') values[id] = formatSchedule(value as Schedule)
    else values[id] = value as Value
  }
  return {
    id: read.id,
    order: placeKey(index),
    parent: inTable(table),
    values,
    ...(Object.keys(links).length > 0 ? { links } : {}),
    ...(read.unfit ? { unfit: read.unfit } : {}),
    ...(read.conflicts ? { conflicts: Object.fromEntries(Object.entries(read.conflicts).map(([field, rivals]) => [field, rivals.map(({ value, by }) => ({ value, by: by ?? null }))])) } : {}),
  }
}

interface Held {
  records: RecordItem[]
  byId: Map<string, RecordItem>
  outcomes: Map<string, Outcome[]>
}

interface Shape {
  tables: Table[]
  fields: Map<string, Field[]>
  byId: Map<string, Field>
  choices: Map<string, Choice[]>
  nameBy: Map<string, string>
}

const NO_OUTCOMES: Outcome[] = []

export function readingOf(data: Channel): Reading {
  let shape: Shape | undefined
  const schema = (): Shape => {
    if (shape) return shape
    const read = data.schema()
    const made: Shape = { tables: [], fields: new Map(), byId: new Map(), choices: new Map(), nameBy: new Map() }
    read.tables.forEach((table, at) => {
      made.tables.push({ id: table.id, name: table.name, order: placeKey(at) })
      const fields = table.fields.map((field, index) => fieldOf(table.id, field, index))
      made.fields.set(table.id, fields)
      for (const field of fields) made.byId.set(field.id, field)
      for (const field of table.fields) if (field.choices) made.choices.set(field.id, field.choices.map((choice, index) => ({ id: choice.id, field: field.id, name: choice.name, order: placeKey(index) })))
      if (table.nameBy !== undefined) made.nameBy.set(table.id, table.nameBy)
    })
    shape = made
    return made
  }

  const held = new Map<string, Held>()
  const holding = (table: string | null): Held | undefined => {
    if (table === null || !schema().fields.has(table)) return undefined
    let read = held.get(table)
    if (!read) {
      const outcomes = new Map<string, Outcome[]>()
      const records = data.read({ table }).map((record, index) => {
        for (const [field, recorded] of Object.entries(record.outcomes ?? {})) outcomes.set(`${field}|${record.id}`, recorded)
        return recordOf(table, schema().byId, record, index)
      })
      read = { records, byId: new Map(records.map((record) => [record.id, record])), outcomes }
      held.set(table, read)
    }
    return read
  }

  const reading: Reading = {
    tables: () => schema().tables,
    fields: (table, options = {}) => (table === null ? [] : (schema().fields.get(table) ?? [])).filter((field) => options.includeHidden || !field.hidden),
    field: (id) => schema().byId.get(id) ?? null,
    records: (table) => holding(table)?.records ?? [],
    record: (id) => {
      // A record is asked for by its id alone, so it is looked for in the tables already read before any other is.
      for (const read of held.values()) if (read.byId.has(id)) return read.byId.get(id)!
      for (const table of schema().tables) {
        if (held.has(table.id)) continue
        const found = holding(table.id)?.byId.get(id)
        if (found) return found
      }
      return null
    },
    choices: (field) => schema().choices.get(field) ?? [],
    nameField: (table) => (table === null ? undefined : (schema().fields.get(table) ?? []).find((field) => field.id === schema().nameBy.get(table))),
    title: (record) => titleIn(reading, record),
    frame: (field, record, personName) => frameIn(reading, field, record, personName),
    outcomes: (field, record) => {
      const table = schema().byId.get(field)?.parent ?? null
      return holding(table)?.outcomes.get(`${field}|${record}`) ?? NO_OUTCOMES
    },
    typed: (id) => {
      const field = schema().byId.get(id)
      if (field?.kind !== 'text') return []
      const found = new Set<string>()
      for (const record of holding(field.parent)?.records ?? []) {
        const value = record.values[id]
        if (typeof value === 'string' && value.trim() !== '') found.add(value.trim())
      }
      return [...found].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    },
  }
  return reading
}
