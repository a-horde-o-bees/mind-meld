import { formatSchedule, type Outcome, type Schedule } from '../lib/schedule'
import type { Block } from '../lib/block'
import type { Channel } from './channel'
import type { PlaceConflict } from './place-conflicts'
import { fromMarkdown } from './markdown'
import type { DocumentStructure, FieldStructure, ReadRecord } from './operations'
import type { StructureSource } from './structure-source'
import { inTable, type Candidate, type Choice, type Field, type RecordItem, type Table, type Value } from './records'
import { frameIn, nameIn, titleIn, type PersonName, type RowFrame } from './rows'
import { UNSETTLED, type Unsettled } from '../lib/unsettled'

/** A field of a record that people set without seeing each other's value, with every value they set. */
export interface CellConflict {
  record: RecordItem
  field: Field
  candidates: Candidate[]
}

/**
 * What a view reads of a document: its tables, fields, choices, records,
 * blocks and conflicts, got through the channel and nothing else, and handed
 * over in the form the views' code holds them in. It keeps what it has read,
 * so it stands for the document at one moment and a new one is made after a
 * change.
 */
export interface Reading extends StructureSource {
  /** Every record of a table, in order. */
  records(table: string | null): RecordItem[]
  record(id: string): RecordItem | null
  /** What a block is wired to that the document does not hold, in words, or nothing when it lacks nothing. */
  lacking(block: string): string[]
  /** Every field of a record in conflict, in every table. */
  conflicts(): CellConflict[]
  /** The names, configuration and places in conflict. */
  placeConflicts(): PlaceConflict[]
  /** What a record is called in words, its name or what stands for one where it has none or it is unsettled. */
  title(record: RecordItem): string
  /** What a record is named: null where it has no name, and unsettled while the value that names it is. */
  name(record: RecordItem): string | null | Unsettled
  /** What one field of a record has to say on a row, or null when it is empty. */
  frame(field: Field, record: RecordItem, personName: PersonName): RowFrame | null
  /** What has been recorded about the occurrences of a record's schedule. */
  outcomes(field: string, record: string): Outcome[]
  /** What records already hold in a text field, each once, for offering as it is typed again. */
  typed(field: string): string[]
  /** How many records hold something under a field that its kind cannot read. */
  unfit(field: string): number
  /** The words a formatted-text field of a record holds, without their formatting, its paragraphs run together; empty for any other kind. */
  words(field: string, record: string): string
  /** How many records hold something in a field that anyone would have to put back: not blank text, an unticked box, a counter at nothing or a calculated value. */
  filled(field: string): number
  /** The document's structure as the channel gave it, which is what an agent reads. */
  structure(): DocumentStructure
}

/**
 * A read gives things in their order and not the key that orders them, so
 * each is keyed by its place: enough to sort by, and nothing to write back.
 */
export const placeKey = (index: number): string => String(index).padStart(8, '0')

function fieldOf(table: string, structure: FieldStructure, index: number): Field {
  return {
    id: structure.id,
    name: structure.name,
    kind: structure.kind,
    order: placeKey(index),
    hidden: structure.hidden === true,
    parent: table,
    unique: structure.unique === true,
    calc: structure.calc ?? null,
    target: structure.target === undefined ? null : { level: structure.target },
    // Only a reference field says whether it is listed, and every other kind is by default.
    listed: structure.kind === 'reference' ? structure.listed === true : true,
    owned: structure.owned === true,
    several: structure.several === true,
    required: structure.required === true,
    description: structure.description ?? '',
    defaultValue: structure.default ?? null,
    limits: structure.limits ?? null,
    ...(structure.unsettled ? { unsettled: structure.unsettled } : {}),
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
    ...(read.conflicts ? { conflicts: Object.fromEntries(Object.entries(read.conflicts).map(([field, rivals]) => [field, rivals.map(({ value, by }) => ({ value, by }))])) } : {}),
    ...(read.unsettled ? { unsettled: read.unsettled } : {}),
  }
}

interface Held {
  records: RecordItem[]
  byId: Map<string, RecordItem>
  outcomes: Map<string, Outcome[]>
  /** Formatted text as the read gave it, in Markdown, by `field|record`. */
  formatted: Map<string, string>
}

interface StructureIndex {
  read: DocumentStructure
  tables: Table[]
  fields: Map<string, Field[]>
  byId: Map<string, Field>
  choices: Map<string, Choice[]>
  nameBy: Map<string, string>
  blocks: Block[]
  blockById: Map<string, Block>
  lacking: Map<string, string[]>
  placeConflicts: PlaceConflict[]
}

const NO_OUTCOMES: Outcome[] = []
const NOTHING: string[] = []

export function readingOf(data: Channel): Reading {
  let cached: StructureIndex | undefined
  const structure = (): StructureIndex => {
    if (cached) return cached
    const read = data.structure()
    const made: StructureIndex = { read, tables: [], fields: new Map(), byId: new Map(), choices: new Map(), nameBy: new Map(), blocks: [], blockById: new Map(), lacking: new Map(), placeConflicts: read.conflicts ?? [] }
    read.tables.forEach((table, at) => {
      made.tables.push({ id: table.id, name: table.name, order: placeKey(at), ...(table.unsettled ? { unsettled: table.unsettled } : {}) })
      const fields = table.fields.map((field, index) => fieldOf(table.id, field, index))
      made.fields.set(table.id, fields)
      for (const field of fields) made.byId.set(field.id, field)
      for (const field of table.fields) if (field.choices) made.choices.set(field.id, field.choices.map((choice, index) => ({ id: choice.id, field: field.id, name: choice.name, order: placeKey(index) })))
      if (table.nameBy !== undefined) made.nameBy.set(table.id, table.nameBy)
    })
    // The blocks come each straight before what it holds, so where each stands among them orders those in one holder.
    read.blocks.forEach(({ lacks, opensMissing: _missing, ...block }, at) => {
      const held = { ...block, order: placeKey(at) } as Block
      made.blocks.push(held)
      made.blockById.set(held.id, held)
      if (lacks) made.lacking.set(held.id, lacks)
    })
    cached = made
    return made
  }

  const held = new Map<string, Held>()
  const holding = (table: string | null): Held | undefined => {
    if (table === null || !structure().fields.has(table)) return undefined
    let read = held.get(table)
    if (!read) {
      const outcomes = new Map<string, Outcome[]>()
      const formatted = new Map<string, string>()
      const records = data.read({ table }).map((record, index) => {
        for (const [field, recorded] of Object.entries(record.outcomes ?? {})) outcomes.set(`${field}|${record.id}`, recorded)
        for (const [field, value] of Object.entries(record.values)) if (structure().byId.get(field)?.kind === 'richtext') formatted.set(`${field}|${record.id}`, value as string)
        return recordOf(table, structure().byId, record, index)
      })
      read = { records, byId: new Map(records.map((record) => [record.id, record])), outcomes, formatted }
      held.set(table, read)
    }
    return read
  }

  let conflicts: CellConflict[] | undefined
  const unfit = new Map<string, number>()
  const reading: Reading = {
    tables: () => structure().tables,
    fields: (table, options = {}) => (table === null ? [] : (structure().fields.get(table) ?? [])).filter((field) => options.includeHidden || !field.hidden),
    field: (id) => structure().byId.get(id) ?? null,
    records: (table) => holding(table)?.records ?? [],
    record: (id) => {
      // A record is asked for by its id alone, so it is looked for in the tables already read before any other is.
      for (const read of held.values()) if (read.byId.has(id)) return read.byId.get(id)!
      for (const table of structure().tables) {
        if (held.has(table.id)) continue
        const found = holding(table.id)?.byId.get(id)
        if (found) return found
      }
      return null
    },
    choices: (field) => structure().choices.get(field) ?? [],
    blocks: () => [...structure().blocks],
    block: (id) => structure().blockById.get(id) ?? null,
    lacking: (block) => structure().lacking.get(block) ?? NOTHING,
    conflicts: () => {
      conflicts ??= structure().tables.flatMap((table) =>
        reading.records(table.id).flatMap((record) =>
          Object.entries(record.conflicts ?? {}).flatMap(([id, candidates]) => {
            const field = structure().byId.get(id)
            return field ? [{ record, field, candidates }] : []
          }),
        ),
      )
      return conflicts
    },
    placeConflicts: () => structure().placeConflicts,
    nameField: (table) => {
      if (table === null) return undefined
      if (structure().tables.find((each) => each.id === table)?.unsettled?.includes('nameBy')) return UNSETTLED
      return (structure().fields.get(table) ?? []).find((field) => field.id === structure().nameBy.get(table))
    },
    title: (record) => titleIn(reading, record),
    name: (record) => nameIn(reading, record),
    frame: (field, record, personName) => frameIn(reading, field, record, personName),
    outcomes: (field, record) => {
      const table = structure().byId.get(field)?.parent ?? null
      return holding(table)?.outcomes.get(`${field}|${record}`) ?? NO_OUTCOMES
    },
    typed: (id) => {
      const field = structure().byId.get(id)
      if (field?.kind !== 'text') return []
      const found = new Set<string>()
      for (const record of holding(field.parent)?.records ?? []) {
        const value = record.values[id]
        if (typeof value === 'string' && value.trim() !== '') found.add(value.trim())
      }
      return [...found].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    },
    unfit: (id) => {
      let count = unfit.get(id)
      if (count === undefined) {
        count = (holding(structure().byId.get(id)?.parent ?? null)?.records ?? []).filter((record) => record.unfit?.[id] !== undefined).length
        unfit.set(id, count)
      }
      return count
    },
    words: (field, record) => {
      const markdown = holding(structure().byId.get(field)?.parent ?? null)?.formatted.get(`${field}|${record}`)
      if (markdown === undefined) return ''
      const paragraphs: string[] = []
      fromMarkdown(markdown).forEach((node) => paragraphs.push(node.textContent))
      return paragraphs.join(' ')
    },
    filled: (id) => {
      const field = structure().byId.get(id)
      if (!field || field.kind === 'calculated') return 0
      return (holding(field.parent)?.records ?? []).filter((record) => {
        if (record.links?.[id] || record.unfit?.[id] !== undefined || record.conflicts?.[id]) return true
        if (field.kind === 'richtext') return reading.words(id, record.id).trim() !== ''
        const value = record.values[id]
        return value !== undefined && value !== null && value !== false && !(typeof value === 'string' && value.trim() === '') && !(field.kind === 'counter' && value === 0)
      }).length
    },
    structure: () => structure().read,
  }
  return reading
}
