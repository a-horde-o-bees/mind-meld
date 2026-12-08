import type * as Y from 'yjs'
import { getRecord, listChoices, nameField, rememberedName, type Field, type RecordItem } from './records'

/**
 * What stands for a record where it is listed: the name its table names it
 * by, and what each field a row shows has to say.
 */

/** What a person field's value is called. */
export type PersonName = (id: string) => string

const remembered = (doc: Y.Doc): PersonName => (id) => rememberedName(doc, id) ?? 'Former member'

// What a field has to say, as written.
function frameParts(doc: Y.Doc, field: Field, record: RecordItem, personName: PersonName): string[] {
  const held = record.links?.[field.id]
  if (held) return held.flatMap((id) => getRecord(doc, id) ?? []).map((target) => recordTitle(doc, target))
  const value = record.values[field.id]
  // A checkbox can be stored as false as well as left out, and both mean not ticked.
  if (value === undefined || value === null || value === '' || value === false) return []
  if (field.kind === 'checkbox') return [field.name || 'Ticked']
  if (field.kind === 'choice') return [listChoices(doc, field.id).find((choice) => choice.id === value)?.name ?? ''].filter((text) => text !== '')
  if (field.kind === 'person') return [personName(String(value))]
  if (field.kind === 'reference') {
    const target = getRecord(doc, String(value))
    return target ? [recordTitle(doc, target)] : []
  }
  return [String(value)]
}

export function recordTitle(doc: Y.Doc, record: RecordItem): string {
  const title = nameField(doc, record.parent?.field ?? null)
  const value = title && record.values[title.id]
  return typeof value === 'string' && value !== '' ? value : 'Untitled'
}

/** What one field of a record has to say on a row, or null when it is empty. */
export function frameOf(doc: Y.Doc, field: Field, record: RecordItem, personName: PersonName = remembered(doc)): RowFrame | null {
  const parts = frameParts(doc, field, record, personName)
  return parts.length > 0 ? { field: field.id, name: field.name || 'Untitled', parts } : null
}

/** One field of a row, with room of its own. */
export interface RowFrame {
  field: string
  name: string
  parts: string[]
}
