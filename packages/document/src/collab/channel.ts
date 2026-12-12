import type * as Y from 'yjs'
import type { Limits } from '../lib/rules'
import type { Outcome } from '../lib/schedule'
import type { Consequence } from './consequences'
import { applyChanges, NeedsAccepting, readBlock, readRecords, readStructure, whatIf, type Accepting, type BlockRead, type ChangeContext, type Created, type DocumentStructure, type ReadRecord, type RecordQuery, type WhatIf } from './operations'
import type { BlockConfig } from './blocks'
import type { FieldKind, Value } from './records'
import type { Filling, From, Origin, SavedBlock } from './saved-blocks'

/** What add_field and change_field configure on a field, each part left as it is when not given. */
type FieldConfiguration = {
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
  several?: boolean
}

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
  | { op: 'delete_record'; record: string }
  | { op: 'count'; record: string; field: string; by: number }
  | { op: 'add_link'; field: string; from: string; to: string; index?: number }
  | { op: 'remove_link'; field: string; from: string; to: string }
  | ({ op: 'set_outcome'; record: string; field: string } & Outcome)
  | { op: 'clear_outcome'; record: string; field: string; scheduled: string }
  | { op: 'add_table'; name: string; as?: string }
  | { op: 'change_table'; table: string; name: string }
  | { op: 'delete_table'; table: string }
  | { op: 'name_records_by'; of: string; field: string }
  | ({ op: 'add_field'; table: string; name: string; kind: FieldKind; choices?: string[]; as?: string } & FieldConfiguration)
  /** `index` is its place among the fields of its table, from 0. */
  | ({ op: 'change_field'; field: string; name?: string; index?: number } & FieldConfiguration)
  | { op: 'delete_field'; field: string }
  | { op: 'add_choice'; field: string; name: string; as?: string }
  | { op: 'rename_choice'; choice: string; name: string }
  | { op: 'delete_choice'; choice: string }
  /** Keep one of the candidates of a conflict: over a name, part of a configuration or a place, or over a record's value. */
  | { op: 'settle_conflict'; map: string; id: string; key: string; value: unknown }
  | { op: 'settle_conflict'; record: string; field: string; value: Value }
  /** `in` is the block it goes inside, null for the top of the document; without `index` it goes last there. */
  | { op: 'add_block'; block: BlockConfig; in?: string | null; index?: number; id?: string }
  /** Only the configuration given changes, and a part given as null is cleared. */
  | { op: 'change_block'; block: string; set: Record<string, unknown> }
  | { op: 'move_block'; block: string; in?: string | null; index?: number }
  | { op: 'delete_block'; block: string }
  | { op: 'duplicate_block'; block: string }
  /** What the document fills by name, then with `replace` what filled that copy, then `filling`, fill the slots. */
  | { op: 'place_block'; saved: SavedBlock; filling?: Filling; from?: From; make?: string[]; unwired?: boolean; in?: string | null; index?: number; replace?: string }
  | { op: 'set_origin'; block: string; origin: Origin }
  /** `template` is the key of one of the app's templates. */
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
  structure(): DocumentStructure
  read(query: RecordQuery): ReadRecord[]
  /** What a table, list or upcoming block shows, as `read` with `block` answers it, and apart the records it could not place because a value it reads to place them is unsettled. */
  readBlock(block: string, record?: string): BlockRead
  /**
   * Make a list of changes, all of them or none. Answers with what they
   * created. Where any change does more than it names, nothing is made and a
   * `NeedsAccepting` carries every such consequence, until the same list is
   * sent with `confirm`. To learn what a list would do without making it, ask
   * `whatIf`.
   */
  change(changes: Change[], accepting?: Accepting): Created[]
  /**
   * What `change` would do with the same list, with nothing made: refused and
   * why, needing its consequences accepted, changing nothing, or creating
   * what it answers with. A call of its own, not an option of `change`, so no
   * slip turns a test into a write.
   */
  whatIf(changes: Change[]): WhatIf
  /** Be told after every change to the document, whoever made it, until the answer is called. What was read before may no longer hold. */
  watch(changed: () => void): () => void
}

/** The channel onto a document. `context` is asked at each change and each what-if, so it can say who is in the collection now. */
export function channelOf(doc: Y.Doc, context: () => ChangeContext = () => ({})): Channel {
  return {
    structure: () => readStructure(doc),
    read: (query) => readRecords(doc, query),
    readBlock: (block, record) => readBlock(doc, block, record),
    change: (changes, accepting) => applyChanges(doc, changes, context(), accepting),
    whatIf: (changes) => whatIf(doc, changes, context()),
    watch: (changed) => {
      const heard = () => changed()
      doc.on('update', heard)
      return () => doc.off('update', heard)
    },
  }
}

/**
 * Make a list of changes the way a person makes one: sent as it is, and where
 * the channel answers with what it would do beyond itself, put to them by
 * `ask` and sent again accepting it only if they agree. Answers with what the
 * changes created, or null when they were not made.
 */
export function changeAsking(data: Channel, changes: Change[], ask: (consequences: Consequence[]) => boolean): Created[] | null {
  try {
    return data.change(changes)
  } catch (refused) {
    if (!(refused instanceof NeedsAccepting)) throw refused
    return ask(refused.consequences) ? data.change(changes, { confirm: true }) : null
  }
}
