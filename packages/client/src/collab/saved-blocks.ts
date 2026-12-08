import * as Y from 'yjs'
import { renamed, type BlockProps } from '../lib/block'
import { byOrder } from '../lib/fractional'
import { makeId } from '../lib/id'
import type { Filter } from '../lib/view'
import { addBlock, blockText, fitsIn, listBlocks, many, type Block } from './blocks'
import { readMarkdown, writeMarkdown } from './markdown'
import { getField, listChoices, listFields, listTables, SchemaError, type Field, type FieldKind } from './records'

/**
 * A block kept to be placed again: it, every block inside it and every block
 * a row of theirs opens. Outside its document it holds no data and names no
 * table or field of anyone's. Each one it was wired to is a slot that says
 * what it needs, filled with a table or a field of the document it is placed
 * in.
 */
export interface SavedBlock {
  name: string
  /** The saved block first, and every block after the one it sits in. Their ids are its own. */
  blocks: SavedPiece[]
  slots: TableSlot[]
}

export interface SavedPiece {
  id: string
  /** The piece it sits in, or null for the saved block itself and for a block a row opens, which stands at the top of a document. */
  in: string | null
  /** Its properties, naming slots for tables and fields and pieces for blocks. */
  block: BlockProps
  /** A text block's own words, as Markdown. */
  text?: string
}

/** A table the saved block needs, with the fields of it that the block names. */
export interface TableSlot {
  id: string
  /** What the table was called where the block was saved. */
  name: string
  fields: FieldSlot[]
}

export interface FieldSlot {
  id: string
  name: string
  kind: FieldKind
  /** On a reference: it holds several records. */
  several?: true
  /** On a reference: the slot of the table it points at, where the block needs that table too. */
  target?: string
  /** On a choice field: the choices the block's filters name, by the id the filters use, each with what it was called. */
  choices?: Record<string, string>
}

/** What fills each slot: a table's id by table slot, a field's id by field slot. */
export type Filling = Record<string, string>

// A value these hold is a record, a person or a document of the place the block was saved in.
const NAMES_DATA: readonly FieldKind[] = ['reference', 'person', 'document']

function properties(block: Block): BlockProps {
  const { id: _id, in: _in, order: _order, ...props } = block
  return props as BlockProps
}

/**
 * A block as it is kept outside its document, and what filled its slots
 * there. A filter that names a record, a person or a document is left
 * behind, since it names data.
 */
export function liftBlock(doc: Y.Doc, id: string): { saved: SavedBlock; wired: Filling } {
  const all = listBlocks(doc).sort(byOrder)
  const root = all.find((each) => each.id === id)
  if (!root) throw new SchemaError(`no block ${id}`)
  const taken: Block[] = []
  const take = (block: Block): void => {
    if (taken.includes(block)) return
    taken.push(block)
    for (const inside of all.filter((each) => each.in === block.id)) take(inside)
  }
  take(root)
  // What a row opens stands at the top of the document, outside the block whose row opens it.
  for (let at = 0; at < taken.length; at += 1) {
    const block = taken[at]!
    const opened = many(block) && block.opens ? all.find((each) => each.id === block.opens) : undefined
    if (opened) take(opened)
  }

  const pieces = new Map(taken.map((block, at) => [block.id, `b${at + 1}`]))
  const slots: TableSlot[] = []
  const wired: Filling = {}
  const targets = new Map<FieldSlot, string>()
  const tableSlot = (table: string): TableSlot | null => {
    const found = slots.find((slot) => wired[slot.id] === table)
    if (found) return found
    const held = listTables(doc).find((each) => each.id === table)
    if (!held) return null
    const slot: TableSlot = { id: `t${slots.length + 1}`, name: held.name, fields: [] }
    slots.push(slot)
    wired[slot.id] = table
    return slot
  }
  const fieldSlot = (id: string): { slot: FieldSlot; field: Field } | null => {
    const field = getField(doc, id)
    const table = field?.parent ? tableSlot(field.parent) : null
    if (!field || !table) return null
    const found = table.fields.find((slot) => wired[slot.id] === id)
    if (found) return { slot: found, field }
    const slot: FieldSlot = { id: `${table.id}.f${table.fields.length + 1}`, name: field.name, kind: field.kind, ...(field.several ? { several: true as const } : {}) }
    table.fields.push(slot)
    wired[slot.id] = id
    if (field.kind === 'reference' && field.target?.level) targets.set(slot, field.target.level)
    return { slot, field }
  }
  const filter = (each: Filter): Filter | null => {
    const named = fieldSlot(each.field)
    if (!named || !('value' in each)) return each
    if (NAMES_DATA.includes(named.field.kind)) return null
    if (named.field.kind !== 'choice' || typeof each.value !== 'string') return each
    const choice = listChoices(doc, each.field).find((one) => one.id === each.value)
    if (!choice) return null
    named.slot.choices = { ...named.slot.choices, [choice.id]: choice.name }
    return each
  }

  const blocks = taken.map((block): SavedPiece => {
    const props = renamed(properties(block), { table: (table) => tableSlot(table)?.id ?? null, field: (field) => fieldSlot(field)?.slot.id ?? null, block: (other) => pieces.get(other) ?? null, filter })
    if (!props) throw new SchemaError(`block ${block.id} is wired to a table or a field that is gone`)
    const text = block.kind === 'text' ? readMarkdown(blockText(doc, block.id)) : ''
    return { id: pieces.get(block.id)!, in: block === root || block.in === null ? null : pieces.get(block.in)!, block: props, ...(text === '' ? {} : { text }) }
  })
  // A reference keeps what it points at only where the block needs that table for something else too.
  for (const [slot, table] of targets) {
    const target = slots.find((each) => wired[each.id] === table)
    if (target) slot.target = target.id
  }
  return { saved: { name: root.name, blocks, slots }, wired }
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Whether a field can fill a slot: it is of the kind the slot needs, and a reference holds one record or several as the slot does. */
function fills(field: Field, slot: FieldSlot): boolean {
  return field.kind === slot.kind && field.several === (slot.several === true)
}

/** The fields of a table that can fill a field slot. */
export function fieldsFor(doc: Y.Doc, slot: FieldSlot, table: string): Field[] {
  return listFields(doc, table, { includeHidden: true }).filter((field) => fills(field, slot))
}

/** A table's fields of the same name and kind as a slot's, by field slot. */
export function matchFields(doc: Y.Doc, slot: TableSlot, table: string): Filling {
  const filling: Filling = {}
  for (const needed of slot.fields) {
    const found = fieldsFor(doc, needed, table).find((field) => same(field.name, needed.name))
    if (found) filling[needed.id] = found.id
  }
  return filling
}

/**
 * What a document can fill a saved block's slots with unasked: for each table
 * slot the table of the same name, or failing that the only table that has
 * every field the slot needs, and in it the fields of the same name and
 * kind. A slot left out is one to ask about.
 */
export function matchSlots(doc: Y.Doc, saved: SavedBlock): Filling {
  const tables = listTables(doc)
  let filling: Filling = {}
  for (const slot of saved.slots) {
    const whole = tables.filter((table) => slot.fields.length > 0 && Object.keys(matchFields(doc, slot, table.id)).length === slot.fields.length)
    const table = tables.find((each) => same(each.name, slot.name)) ?? (whole.length === 1 ? whole[0] : undefined)
    if (table) filling = { ...filling, [slot.id]: table.id, ...matchFields(doc, slot, table.id) }
  }
  return filling
}

/** What keeps a saved block from being placed with a filling, in words, one line for each slot at fault. None means it can be placed. */
export function unfilled(doc: Y.Doc, saved: SavedBlock, filling: Filling): string[] {
  const tables = new Set(listTables(doc).map((table) => table.id))
  const problems: string[] = []
  for (const slot of saved.slots) {
    const table = filling[slot.id]
    if (table === undefined || !tables.has(table)) {
      problems.push(`${slot.name || 'A table'} needs a table`)
      continue
    }
    for (const needed of slot.fields) {
      const field = filling[needed.id] === undefined ? null : getField(doc, filling[needed.id]!)
      if (!field || field.parent !== table) problems.push(`${needed.name || 'A field'} needs a field of the table that fills ${slot.name || 'its table'}`)
      else if (!fills(field, needed)) problems.push(`${needed.name || 'A field'} needs a field of the same kind`)
      else if (needed.target !== undefined && field.target?.level !== filling[needed.target]) problems.push(`${needed.name || 'A field'} needs a reference to the table that fills ${saved.slots.find((each) => each.id === needed.target)?.name || 'its target'}`)
    }
  }
  return problems
}

/**
 * Place a copy of a saved block in a document, wired to what fills its slots,
 * and say what its blocks are now called, the saved block's own first. A
 * filter on a choice keeps the choice of the same name, and goes where the
 * field has none. Nothing is placed unless all of it can be.
 */
export function placeBlock(doc: Y.Doc, saved: SavedBlock, filling: Filling, at: { in?: string | null; index?: number } = {}): string[] {
  const problems = unfilled(doc, saved, filling)
  if (problems.length > 0) throw new SchemaError(problems.join('; '))
  const ids = new Map(saved.blocks.map((piece) => [piece.id, makeId()]))
  const slotOf = new Map(saved.slots.flatMap((table) => table.fields.map((field) => [field.id, field] as const)))
  const filter = (each: Filter): Filter | null => {
    const slot = slotOf.get(each.field)
    if (slot?.kind !== 'choice' || !('value' in each) || typeof each.value !== 'string') return each
    const name = slot.choices?.[each.value]
    const choice = name === undefined ? undefined : listChoices(doc, filling[slot.id]!).find((one) => same(one.name, name))
    return choice ? { ...each, value: choice.id } : null
  }
  const wired = saved.blocks.map((piece, index) => {
    const block = renamed(piece.block, { table: (slot) => filling[slot] ?? null, field: (slot) => filling[slot] ?? null, block: (other) => ids.get(other) ?? null, filter })
    if (!block) throw new SchemaError('the saved block names a slot it does not have')
    const holder = index === 0 ? (at.in ?? null) : piece.in === null ? null : ids.get(piece.in)
    if (holder === undefined) throw new SchemaError('the saved block names a block it does not have')
    return { id: ids.get(piece.id)!, block, holder, text: piece.text }
  })
  if (wired.length === 0) throw new SchemaError('the saved block holds no block')
  if (!fitsIn(doc, wired[0]!.block, wired[0]!.holder)) throw new SchemaError('the saved block does not fit there')

  const run = (into: Y.Doc): void => {
    wired.forEach(({ id, block, holder, text }, index) => {
      addBlock(into, block, { id, in: holder, ...(index === 0 && at.index !== undefined ? { index: at.index } : {}) })
      if (text !== undefined) writeMarkdown(blockText(into, id), text)
    })
  }
  // Rehearsed on a copy, so a piece that cannot be added leaves none of the others behind.
  const draft = new Y.Doc()
  Y.applyUpdate(draft, Y.encodeStateAsUpdate(doc))
  try {
    run(draft)
  } finally {
    draft.destroy()
  }
  doc.transact(() => run(doc))
  return wired.map((each) => each.id)
}
