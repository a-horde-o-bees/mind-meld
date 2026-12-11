import type * as Y from 'yjs'
import type { Limits } from '../lib/rules'
import type { Outcome } from '../lib/schedule'
import { applyChanges, readRecords, readSchema, type ChangeContext, type Created, type DocumentShape, type ReadRecord, type RecordQuery } from './operations'
import type { BlockProps } from './blocks'
import type { FieldKind, Value } from './records'
import type { Filling, From, Origin, SavedBlock } from './saved-blocks'

/** What add_field and change_field set on a field, each left as it is when not given. */
type FieldSettings = {
  kind?: FieldKind
  hidden?: boolean
  unique?: boolean
  required?: boolean
  description?: string
  default?: Value
  limits?: Limits | null
  listed?: boolean
  owned?: boolean
  target?: string
  calc?: { over: string; sum?: string | null }
} & (
  | { several?: true; confirm?: never }
  /** Back to holding one record: `confirm` says whoever asked knows each record keeps only the first it points at. */
  | { several: false; confirm?: true }
)

/**
 * A change to a document, as the typed layer names it. A value is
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
  | { op: 'add_table'; name: string; as?: string }
  | { op: 'change_table'; table: string; name: string }
  | { op: 'delete_table'; table: string; confirm?: true }
  | { op: 'name_records_by'; of: string; field: string }
  | ({ op: 'add_field'; table: string; name: string; kind: FieldKind; choices?: string[]; as?: string } & FieldSettings)
  /** `index` is its place among the fields of its table, from 0. */
  | ({ op: 'change_field'; field: string; name?: string; index?: number } & FieldSettings)
  | { op: 'delete_field'; field: string; confirm?: true }
  | { op: 'add_choice'; field: string; name: string; as?: string }
  | { op: 'rename_choice'; choice: string; name: string }
  | { op: 'delete_choice'; choice: string; confirm?: true }
  /** Keep one of the candidates of a conflict: over a name, a setting or a place, or over a record's value. */
  | { op: 'settle_conflict'; map: string; id: string; key: string; value: unknown }
  | { op: 'settle_conflict'; record: string; field: string; value: Value }
  /** `in` is the block it goes inside, null for the top of the document; without `index` it goes last there. */
  | { op: 'add_block'; block: BlockProps; in?: string | null; index?: number; id?: string }
  /** Only the properties given change, and one given as null is cleared. */
  | { op: 'change_block'; block: string; set: Record<string, unknown> }
  | { op: 'move_block'; block: string; in?: string | null; index?: number }
  | { op: 'delete_block'; block: string }
  | { op: 'duplicate_block'; block: string }
  /** What the document fills by name, then with `replace` what filled that copy, then `filling`, fill the slots. */
  | { op: 'place_block'; saved: SavedBlock; filling?: Filling; from?: From; make?: string[]; unwired?: boolean; in?: string | null; index?: number; replace?: string }
  | { op: 'set_origin'; block: string; origin: Origin }
  /** `template` is the key of one of the app's starting shapes. */
  | { op: 'apply_template'; template: string }
  /** `version` is a version of the document's history, which the channel's context looks up. */
  | { op: 'restore_version'; version: number }
  | { op: 'restore_record'; version: number; record: string }
  | { op: 'restore_field'; version: number; record: string; field: string }
  | { op: 'restore_removed_field'; version: number; field: string }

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
