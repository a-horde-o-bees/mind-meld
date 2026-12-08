/**
 * For tests about fields and records where which table they are in is beside
 * the point. A call that names no table works in one, `THINGS`, made the first
 * time a document needs it. It is made under an id of its own, as a starting
 * shape's table is, so two copies that each make it hold one table once they
 * meet.
 */

import type * as Y from 'yjs'
import * as records from './records'
import type { Field, FieldKind, RecordItem, Value } from './records'

export const THINGS = 'things'
export const things = records.inTable(THINGS)

function table(doc: Y.Doc): void {
  if (!records.listTables(doc).some((each) => each.id === THINGS)) records.addTable(doc, 'Things', THINGS)
}

export function addField(doc: Y.Doc, input: { name: string; kind: FieldKind; parent?: string; id?: string }): Field {
  if (input.parent === undefined) table(doc)
  return records.addField(doc, { ...input, parent: input.parent ?? THINGS })
}

export function addRecord(doc: Y.Doc, input: { parent?: NonNullable<RecordItem['parent']>; values?: Record<string, Value>; id?: string } = {}): RecordItem {
  if (input.parent === undefined) table(doc)
  return records.addRecord(doc, { ...input, parent: input.parent ?? things })
}

export function listFields(doc: Y.Doc, parent: string = THINGS, options: { includeHidden?: boolean } = {}): Field[] {
  return records.listFields(doc, parent, options)
}

export function listRecords(doc: Y.Doc, parent: NonNullable<RecordItem['parent']> = things): RecordItem[] {
  return records.listRecords(doc, parent)
}
