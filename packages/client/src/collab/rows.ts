import type * as Y from 'yjs'
import { summaryFields, titleField } from '../lib/level'
import { getLevel, listChoices, listFields, listRecords, rememberedName, type Field, type RecordItem } from './records'

/**
 * What stands for a record where its level is listed: the name its level
 * names it by, and a line built from the fields its level puts on a row. The
 * app's lists and an agent's reading of a level both show a record this way.
 */

/** What a person field's value is called. */
export type PersonName = (id: string) => string

const remembered = (doc: Y.Doc): PersonName => (id) => rememberedName(doc, id) ?? 'Former member'

/** What a row says about one field of its record, or nothing when the field is empty. */
export function summaryText(doc: Y.Doc, field: Field, record: RecordItem, personName: PersonName = remembered(doc)): string {
  const name = (field.name || 'Untitled').toLowerCase()
  if (field.kind === 'list') {
    const items = listRecords(doc, { record: record.id, field: field.id })
    const ticks = listFields(doc, field.id).find((each) => each.kind === 'checkbox')
    const ticked = ticks ? items.filter((item) => item.values[ticks.id] === true).length : 0
    const count = `${items.length} ${name}`
    return ticks && ticked > 0 ? `${count}, ${ticked} ${(ticks.name || 'ticked').toLowerCase()}` : count
  }
  const value = record.values[field.id]
  if (value === undefined || value === null || value === '') return ''
  if (field.kind === 'checkbox') return field.name || 'Ticked'
  if (field.kind === 'choice') return listChoices(doc, field.id).find((choice) => choice.id === value)?.name ?? ''
  if (field.kind === 'person') return personName(String(value))
  return String(value)
}

export function recordTitle(doc: Y.Doc, record: RecordItem): string {
  const list = record.parent?.field ?? null
  const title = titleField(getLevel(doc, list), listFields(doc, list, { includeHidden: true }))
  const value = title && record.values[title.id]
  return typeof value === 'string' && value !== '' ? value : 'Untitled'
}

/** The line a row shows beside its name: each summary field that has something to say, in the level's field order. */
export function rowSummary(doc: Y.Doc, record: RecordItem, personName: PersonName = remembered(doc)): string {
  const list = record.parent?.field ?? null
  return summaryFields(getLevel(doc, list), listFields(doc, list, { includeHidden: true }))
    .map((field) => summaryText(doc, field, record, personName))
    .filter((text) => text !== '')
    .join(' · ')
}
