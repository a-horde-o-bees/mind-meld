import type * as Y from 'yjs'
import { summaryFields, titleField } from '../lib/level'
import { getLevel, getRecord, listChoices, listFields, listRecords, rememberedName, type Field, type RecordItem } from './records'

/**
 * What stands for a record where its level is listed: the name its level
 * names it by, and a line built from the fields its level puts on a row. The
 * app's lists and an agent's reading of a level both show a record this way.
 */

/** What a person field's value is called. */
export type PersonName = (id: string) => string

const remembered = (doc: Y.Doc): PersonName => (id) => rememberedName(doc, id) ?? 'Former member'

/** What a row says about one field of its record, on one line, or nothing when the field is empty. */
export function summaryText(doc: Y.Doc, field: Field, record: RecordItem, personName: PersonName = remembered(doc)): string {
  return frameParts(doc, field, record, personName)
    .map((part) => part.replace(/\s*\n\s*/g, ' '))
    .join(', ')
}

// What a field has to say, as written. A list that is ticked off speaks
// through its ticked items, one part each; every other field has one part.
function frameParts(doc: Y.Doc, field: Field, record: RecordItem, personName: PersonName): string[] {
  const name = (field.name || 'Untitled').toLowerCase()
  if (field.kind === 'list') {
    const items = listRecords(doc, { record: record.id, field: field.id })
    const ticks = tickField(doc, field.id)
    if (!ticks) return [`${items.length} ${name}`]
    // A list that is ticked off is summed up by what is ticked: what a person has chosen, not how much there is to choose from.
    return items.filter((item) => item.values[ticks.id] === true).map((item) => recordTitle(doc, item))
  }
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

/** The checkbox a level's records are ticked off by: its first one that is not hidden. */
export function tickField(doc: Y.Doc, list: string | null): Field | undefined {
  return listFields(doc, list).find((each) => each.kind === 'checkbox')
}

export function recordTitle(doc: Y.Doc, record: RecordItem): string {
  const list = record.parent?.field ?? null
  const title = titleField(getLevel(doc, list), listFields(doc, list, { includeHidden: true }))
  const value = title && record.values[title.id]
  return typeof value === 'string' && value !== '' ? value : 'Untitled'
}

/** The line a row shows beside its name: each summary field that has something to say, in the level's field order. `without` leaves one field out, where the row is already listed under what it holds. */
export function rowSummary(doc: Y.Doc, record: RecordItem, personName: PersonName = remembered(doc), without?: string): string {
  const list = record.parent?.field ?? null
  return summaryFields(getLevel(doc, list), listFields(doc, list, { includeHidden: true }))
    .filter((field) => field.id !== without)
    .map((field) => summaryText(doc, field, record, personName))
    .filter((text) => text !== '')
    .join(' · ')
}

/** One field of a row, with room of its own. `gathered` parts each stand for a record of their own, and are shown apart. */
export interface RowFrame {
  field: string
  name: string
  parts: string[]
  gathered: boolean
}

/** A row as frames, one for each summary field that has something to say, each keeping the line breaks of what it holds. */
export function rowFrames(doc: Y.Doc, record: RecordItem, personName: PersonName = remembered(doc), without: string[] = []): RowFrame[] {
  const list = record.parent?.field ?? null
  return summaryFields(getLevel(doc, list), listFields(doc, list, { includeHidden: true }))
    .filter((field) => !without.includes(field.id))
    .map((field) => ({ field: field.id, name: field.name || 'Untitled', parts: frameParts(doc, field, record, personName), gathered: field.kind === 'list' && tickField(doc, field.id) !== undefined }))
    .filter((frame) => frame.parts.length > 0)
}
