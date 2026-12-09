import type * as Y from 'yjs'
import type { Outcome } from '../lib/schedule'
import { applyChanges, readRecords, readSchema, type ChangeContext, type Created, type DocumentShape, type ReadRecord, type RecordQuery } from './operations'

/**
 * A change a block makes to records, as the typed layer names it. A value is
 * given as that layer reads it back: a schedule as its pattern, a reference
 * that holds several as the list of ids it points at, a person as an account
 * id.
 */
export type Change =
  | { op: 'add_record'; table: string; values?: Record<string, unknown>; as?: string }
  | { op: 'set_values'; record: string; values: Record<string, unknown> }
  /** Without `among`, `index` counts among every record of the table. With it, among the rows listed, and `nestBy` says those rows nest. */
  | { op: 'move_record'; record: string; index: number; among?: string[]; nestBy?: string }
  /** `confirm` says whoever asked knows what the record takes with it. */
  | { op: 'delete_record'; record: string; confirm?: true }
  | { op: 'count'; record: string; field: string; by: number }
  | { op: 'add_link'; field: string; from: string; to: string; index?: number }
  | { op: 'remove_link'; field: string; from: string; to: string }
  | ({ op: 'set_outcome'; record: string; field: string } & Outcome)
  | { op: 'clear_outcome'; record: string; field: string; scheduled: string }

/**
 * What a block reaches a document through: the reads and the changes of the
 * typed layer, which are the ones an agent has. A block is handed this and
 * not the document, so whatever it writes is checked as any change is, made
 * whole or not at all, and readable by every other block.
 */
export interface Channel {
  schema(): DocumentShape
  read(query: RecordQuery): ReadRecord[]
  /** Make a list of changes, all of them or none. Answers with what they created. A removal that would lose what people filled in throws a `LossRefusal` that counts it, until the change carries `confirm`. */
  change(changes: Change[]): Created[]
  /** Be told after every change to the document, whoever made it, until the answer is called. What was read before may no longer hold. */
  watch(changed: () => void): () => void
}

/** The channel onto a document. `context` is asked at each change, so it can say who is in the collection now. */
export function channelOf(doc: Y.Doc, context: () => ChangeContext = () => ({})): Channel {
  return {
    schema: () => readSchema(doc),
    read: (query) => readRecords(doc, query),
    change: (changes) => applyChanges(doc, changes, context()),
    watch: (changed) => {
      const heard = () => changed()
      doc.on('update', heard)
      return () => doc.off('update', heard)
    },
  }
}
