import type * as Y from 'yjs'
import { getRecord, listChoices, nameField, rememberedName, type Choice, type Field, type RecordItem } from './records'
import { UNSETTLED, UNSETTLED_WORDS, unsettledIn, type Unsettled } from '../lib/unsettled'

/**
 * What stands for a record where it is listed: the name its table names it
 * by, and what each field a row shows has to say.
 */

/** What a person field's value is called. */
export type PersonName = (id: string) => string

const remembered = (doc: Y.Doc): PersonName => (id) => rememberedName(doc, id) ?? 'Former member'

/** What saying it takes: the record an id stands for, a choice field's choices, and the field a table's records are called by. */
export interface Names {
  record(id: string): RecordItem | null
  choices(field: string): Choice[]
  /** Unsettled while which field names the table's records is in conflict. */
  nameField(table: string | null): Field | undefined | Unsettled
}

const stored = (doc: Y.Doc): Names => ({
  record: (id) => getRecord(doc, id),
  choices: (field) => listChoices(doc, field),
  nameField: (table) => nameField(doc, table),
})

// What a field has to say, as written.
function frameParts(names: Names, field: Field, record: RecordItem, personName: PersonName): string[] {
  const held = record.links?.[field.id]
  if (held) return held.flatMap((id) => names.record(id) ?? []).map((target) => titleIn(names, target))
  const value = record.values[field.id]
  // A checkbox can be stored as false as well as left out, and both mean not ticked.
  if (value === undefined || value === null || value === '' || value === false) return []
  if (field.kind === 'checkbox') return [field.name || 'Ticked']
  if (field.kind === 'choice') return [names.choices(field.id).find((choice) => choice.id === value)?.name ?? ''].filter((text) => text !== '')
  if (field.kind === 'person') return [personName(String(value))]
  if (field.kind === 'reference') {
    const target = names.record(String(value))
    return target ? [titleIn(names, target)] : []
  }
  return [String(value)]
}

/** What a record is named, by whatever can say which field names it: null when it has no name, and unsettled while the value that names it is. */
export function nameIn(names: Names, record: RecordItem): string | null | Unsettled {
  const title = names.nameField(record.parent?.field ?? null)
  if (title === UNSETTLED || (title && unsettledIn(record, title.id))) return UNSETTLED
  const value = title && record.values[title.id]
  return typeof value === 'string' && value !== '' ? value : null
}

/** What a record is called in words: its name, or what stands for one while it has none or it is unsettled. */
export function titleIn(names: Names, record: RecordItem): string {
  const name = nameIn(names, record)
  return name === UNSETTLED ? UNSETTLED_WORDS : (name ?? 'Untitled')
}

export function recordName(doc: Y.Doc, record: RecordItem): string | null | Unsettled {
  return nameIn(stored(doc), record)
}

export function recordTitle(doc: Y.Doc, record: RecordItem): string {
  return titleIn(stored(doc), record)
}

/** What one field of a record has to say on a row, or null when it is empty. */
export function frameIn(names: Names, field: Field, record: RecordItem, personName: PersonName): RowFrame | null {
  const parts = frameParts(names, field, record, personName)
  return parts.length > 0 ? { field: field.id, name: field.name || 'Untitled', parts } : null
}

export function frameOf(doc: Y.Doc, field: Field, record: RecordItem, personName: PersonName = remembered(doc)): RowFrame | null {
  return frameIn(stored(doc), field, record, personName)
}

/** One field of a row, with room of its own. */
export interface RowFrame {
  field: string
  name: string
  parts: string[]
}
