import type * as Y from 'yjs'
import { listBlocks } from './blocks'
import { listFields, listTables, nameField } from './records'
import { isUnsettled } from '../lib/unsettled'

/**
 * The parts of a document's structure that differ between two copies of it, other
 * than its fields: each table, block and level that is new or reads
 * differently. A block reads differently when anything set on it does, or it
 * stands somewhere else; the words of a text block are not its structure.
 *
 * A key is the part's kind and id, as `table/<id>`. A field id holds no slash,
 * so a key never reads as a field.
 */
export function structureChanges(before: Y.Doc, after: Y.Doc): string[] {
  const keys: string[] = []

  const tablesWas = new Map(listTables(before).map((table) => [table.id, table]))
  for (const table of listTables(after)) {
    const was = tablesWas.get(table.id)
    if (!was || was.name !== table.name) keys.push(tableKey(table.id))
  }

  const blocksWas = new Map(listBlocks(before).map((block) => [block.id, block]))
  for (const block of listBlocks(after)) {
    const was = blocksWas.get(block.id)
    if (!was || !sameBlock(was, block)) keys.push(blockKey(block.id))
  }

  // What records are named by is said of the document's own records or of a table.
  for (const level of [null, ...listTables(after).map((table) => table.id)]) {
    // A name that moved because its field came or went is that field's change. One chosen between fields that are both still there is this one.
    const named = nameField(before, level)
    const now = nameField(after, level)
    // A conflict over the choice coming or being settled is a change of it too.
    const renamed = isUnsettled(named) || isUnsettled(now) ? named !== now : named !== undefined && now !== undefined && named.id !== now.id && listFields(after, level, { includeHidden: true }).some((field) => field.id === named.id && field.kind === 'text')
    if (renamed) keys.push(levelKey(level))
  }
  return keys
}

// Stored keys come back in no fixed order, so two blocks are compared key by key.
function sameBlock(was: object, now: object): boolean {
  const keys = new Set([...Object.keys(was), ...Object.keys(now)])
  return [...keys].every((key) => JSON.stringify((was as Record<string, unknown>)[key]) === JSON.stringify((now as Record<string, unknown>)[key]))
}

export const tableKey = (id: string) => `table/${id}`
export const blockKey = (id: string) => `block/${id}`
export const levelKey = (table: string | null) => `level/${table ?? ''}`
