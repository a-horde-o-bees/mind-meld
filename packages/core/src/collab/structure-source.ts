import { BLOCK_CONFIG, CODE_MOST, HOLDERS, fieldsNamedBy, type Block, type BlockKind, type BlockConfig, type Shown } from '../lib/block'
import { byOrder } from '../lib/fractional'
import { isUnsettled, type Unsettled } from '../lib/unsettled'
import { nests, RefusedChange, type Choice, type Field, type Table } from './records'
import type { FieldSlot, Filling, CustomBlock, TableSlot } from './custom-blocks'

/**
 * A document's tables, fields and blocks as something answers for them, and
 * what follows from them: where a block can go, what it can be wired to, and
 * what fills a custom block's slots. A view answers from what it read through
 * the channel, and storage from the document itself, so both are held to the
 * same rules. Nothing here reaches a document.
 */
export interface StructureSource {
  tables(): Table[]
  /** A table's fields in order, without the hidden ones unless asked for. */
  fields(table: string | null, options?: { includeHidden?: boolean }): Field[]
  field(id: string): Field | null
  choices(field: string): Choice[]
  /** The text field a table's records are called by, or unsettled while which one is in conflict. */
  nameField(table: string | null): Field | undefined | Unsettled
  /** Every block the document holds, each where it stands. */
  blocks(): Block[]
  block(id: string): Block | null
}

/** What a calculated field of `table` can count or add up: each reference field, in any table, that points at `table`, the tables in their order. */
export function calculationSources(at: StructureSource, table: string | null): Field[] {
  return at.tables().flatMap((each) => at.fields(each.id, { includeHidden: true }).filter((field) => field.kind === 'reference' && field.target !== null && field.target.level === table))
}

/** Whether a block shows many records of a table, a row for each, and so can narrow through a reference and open a block from a row. */
export const many = <T extends { kind: BlockKind }>(block: T): block is Extract<T, { kind: 'table' | 'list' | 'upcoming' }> => block.kind === 'table' || block.kind === 'list' || block.kind === 'upcoming'

// A kind as an error message names it: "a table", "an upcoming".
export const a = (kind: BlockKind) => `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}`

/** The blocks that sit in a block, or with null at the top of the document, in order. */
export function blocksIn(at: StructureSource, holder: string | null): Block[] {
  return at.blocks().filter((block) => block.in === holder).sort(byOrder)
}

/**
 * The blocks a document is opened through, in the order its switcher lists
 * them: those at the top that no block's row opens. The document opens on the
 * first.
 */
export function openingBlocks(at: StructureSource): Block[] {
  const all = at.blocks()
  const opened = new Set(all.flatMap((block) => (many(block) && block.opens ? [block.opens] : [])))
  return all.filter((block) => block.in === null && !opened.has(block.id) && block.kind !== 'record' && block.kind !== 'field').sort(byOrder)
}

/** What an opening block is called in the switcher: its name, and without one the first is Default. */
export function openingName(block: Block, at: number): string {
  return block.name || (at === 0 ? 'Default' : 'Untitled')
}

/** The block the document shows: the one this device chose, where it is still one the document opens through, or the first. */
export function openingOn(at: StructureSource, chosen: string | null): Block | null {
  const opening = openingBlocks(at)
  return opening.find((block) => block.id === chosen) ?? opening[0] ?? null
}

/**
 * The block that lays out a record of a table wherever something points at
 * the record without saying how to show it: the first record block of that
 * table at the top of the document.
 */
export function recordBlockOf(at: StructureSource, table: string): Block | null {
  return blocksIn(at, null).find((block) => block.kind === 'record' && block.of === table) ?? null
}

/** Every block with what it holds straight after it, the blocks in one holder in their order: the document as it is read from the top. */
export function blocksTopToBottom(at: StructureSource): Block[] {
  const all = at.blocks().sort(byOrder)
  const under = (holder: string | null): Block[] => all.filter((block) => block.in === holder).flatMap((block) => [block, ...under(block.id)])
  return under(null)
}

/**
 * The table whose record the blocks inside a block are handed, or null when
 * they are handed none. A record block hands its own, and a block that only
 * arranges others passes on what it was handed.
 */
export function handedIn(at: StructureSource, holder: string | null): string | null {
  const byId = new Map(at.blocks().map((block) => [block.id, block]))
  for (let each = holder === null ? undefined : byId.get(holder); each; each = each.in === null ? undefined : byId.get(each.in)) {
    if (each.kind === 'record') return each.of
  }
  return null
}

// The table whose record a block has to be handed to show anything, or null when it needs none.
function needs(at: StructureSource, block: BlockConfig): string | null {
  if (block.kind === 'field') return at.field(block.field)?.parent ?? null
  if (many(block) && block.through) return at.field(block.through)?.target?.level ?? null
  return null
}

/** Something a block is wired to that the document does not hold. */
export interface Lack {
  id: string
  what: 'table' | 'field'
}

/**
 * What a block is wired to that the document does not hold: its tables and
 * fields that are not there. A block that lacks anything shows nothing of
 * the document until it is wired to what is.
 */
export function lacks(at: StructureSource, block: BlockConfig): Lack[] {
  const tables = new Set(at.tables().map((table) => table.id))
  const named = block.kind === 'code' ? Object.values(block.uses ?? {}).map((wire) => wire.table) : 'of' in block ? [block.of] : []
  const gone = (ids: string[], what: Lack['what'], there: (id: string) => boolean) => [...new Set(ids)].filter((id) => !there(id)).map((id): Lack => ({ id, what }))
  return [...gone(named, 'table', (id) => tables.has(id)), ...gone(fieldsNamedBy(block), 'field', (id) => at.field(id) !== null)]
}

/** Refuse a block that cannot stand in a holder as it is wired. */
export function checkBlock(at: StructureSource, block: BlockConfig, holder: string | null): void {
  for (const id of fieldsNamedBy(block)) if (!at.field(id)) throw new RefusedChange(`no field ${id}`)
  const handed = handedIn(at, holder)
  if (block.kind === 'field') {
    if (handed === null || at.field(block.field)!.parent !== handed) throw new RefusedChange(`a field block sits in a block that hands it a record of its field's table`)
    return
  }
  if (block.kind === 'text' || block.kind === 'stack' || block.kind === 'tabs' || block.kind === 'columns') return
  if (block.kind === 'code') {
    for (const [name, wire] of Object.entries(block.uses ?? {})) {
      if (!at.tables().some((table) => table.id === wire.table)) throw new RefusedChange(`no table ${wire.table}`)
      for (const id of Object.values(wire.fields ?? {})) if (at.field(id)!.parent !== wire.table) throw new RefusedChange(`field ${id} is not a field of table ${wire.table}, which the script calls "${name}"`)
    }
    for (const part of ['html', 'script'] as const) if ((block[part]?.length ?? 0) > CODE_MOST) throw new RefusedChange(`a coded block's ${part} holds at most ${CODE_MOST} characters`)
    return
  }
  if (!at.tables().some((table) => table.id === block.of)) throw new RefusedChange(`no table ${block.of}`)
  // A record block inside another block lays out the record it is handed there, so it is of that record's table.
  if (block.kind === 'record') {
    if (holder !== null && handed !== block.of) throw new RefusedChange(`a record block inside another is of the table whose record it is handed there`)
    return
  }
  const within = new Set(at.fields(block.of, { includeHidden: true }).map((field) => field.id))
  for (const id of fieldsNamedBy(block)) if (!within.has(id)) throw new RefusedChange(`field ${id} is not a field of table ${block.of}`)
  if (block.through) {
    const through = at.field(block.through)!
    if (through.kind !== 'reference' || through.target === null) throw new RefusedChange(`field ${block.through} is not a reference`)
    if (handed === null || handed !== needs(at, block)) throw new RefusedChange(`"through" is for a block inside one that hands it a record of the table field ${block.through} points at`)
  }
  if (block.opens) {
    // Blocks are made in any order, so one that is not there yet is checked when the list of changes is whole.
    const target = at.block(block.opens)
    if (target && !(target.in === null && (target.kind === 'record' || (block.kind !== 'upcoming' && (target.kind === 'table' || target.kind === 'list'))) && target.of === block.of)) {
      throw new RefusedChange(
        block.kind === 'upcoming'
          ? `a line of an upcoming block opens a record block of the same table at the top of the document, and ${block.opens} is not one`
          : `a row opens a block at the top of the document that shows records of the same table, and ${block.opens} is not one`,
      )
    }
  }
  if (block.kind === 'upcoming') {
    if (at.field(block.field)!.kind !== 'schedule') throw new RefusedChange(`field ${block.field} is not a schedule`)
    return
  }
  if (block.nestBy && !nests(at.field(block.nestBy)!)) throw new RefusedChange(`field ${block.nestBy} cannot nest: it is not a reference that holds one record of its own table`)
  if (block.kind === 'list' && block.tick && at.field(block.tick)!.kind !== 'checkbox') throw new RefusedChange(`field ${block.tick} is not a checkbox`)
}

/** Refuse a holder that is not there or holds no blocks. */
export function checkHolder(at: StructureSource, holder: string | null): void {
  if (holder === null) return
  const block = at.block(holder)
  if (!block) throw new RefusedChange(`no block ${holder}`)
  if (!HOLDERS.includes(block.kind)) throw new RefusedChange(`${a(block.kind)} block holds no blocks`)
}

/** Every block inside a block, at every depth. */
export function inside(all: Block[], id: string): string[] {
  const found: string[] = []
  const queue = [id]
  while (queue.length > 0) {
    const at = queue.pop()!
    for (const block of all) {
      if (block.in !== at) continue
      found.push(block.id)
      queue.push(block.id)
    }
  }
  return found
}

/** Whether a block of this kind can be placed in a holder, for an editor to offer only what fits. */
export function fitsIn(at: StructureSource, block: BlockConfig, holder: string | null): boolean {
  try {
    checkHolder(at, holder)
    checkBlock(at, block, holder)
    return true
  } catch (err) {
    if (err instanceof RefusedChange) return false
    throw err
  }
}

/** A block that could be added somewhere, as an editor's menu says it. */
export interface Offer {
  kind: BlockKind
  /** What sets it apart from the others of its kind, or empty where the kind says it all. */
  label: string
  block: BlockConfig
}

/**
 * The blocks that fit in a holder, or with null at the top of the document,
 * each wired the plainest way: the fields of the record handed there, the
 * tables whose records point at that record, narrowed to it, every table on
 * its own, and the blocks that need nothing. A page for one record is offered
 * only at the top, where a row can open it.
 */
export function offers(at: StructureSource, holder: string | null): Offer[] {
  const tables = at.tables()
  const handed = handedIn(at, holder)
  const called = (name: string) => name || 'Untitled'
  // A line of a list says what its record is called; a table shows every field.
  const shown = (kind: 'table' | 'list', table: string): Shown => {
    const named = at.nameField(table)
    return kind === 'list' && named && !isUnsettled(named) ? [named.id] : 'all'
  }
  const over = (kind: 'table' | 'list'): Offer[] => [
    ...(handed === null
      ? []
      : tables.flatMap((table) =>
          at
            .fields(table.id, { includeHidden: true })
            .filter((field) => field.kind === 'reference' && field.target?.level === handed)
            .map((field): Offer => ({ kind, label: `${called(table.name)}, where ${called(field.name)} is this record`, block: { kind, name: table.name, of: table.id, through: field.id, fields: shown(kind, table.id) } })),
        )),
    ...tables.map((table): Offer => ({ kind, label: handed === null ? called(table.name) : `${called(table.name)}, every record`, block: { kind, name: table.name, of: table.id, fields: shown(kind, table.id) } })),
  ]
  // One for each schedule field, narrowed like a table where a record is handed: a table with no schedule has nothing coming.
  const upcoming = tables.flatMap((table) => {
    const fields = at.fields(table.id, { includeHidden: true })
    const narrowing = handed === null ? [] : fields.filter((field) => field.kind === 'reference' && field.target?.level === handed)
    return fields
      .filter((field) => field.kind === 'schedule')
      .flatMap((field): Offer[] => {
        const block = { kind: 'upcoming' as const, name: 'Upcoming', of: table.id, field: field.id }
        const label = `${called(table.name)}, by ${called(field.name)}`
        return [...narrowing.map((by): Offer => ({ kind: 'upcoming', label: `${label}, where ${called(by.name)} is this record`, block: { ...block, through: by.id } })), { kind: 'upcoming', label: handed === null ? label : `${label}, every record`, block }]
      })
  })
  const found: Offer[] = [
    ...(handed === null ? [] : at.fields(handed).map((field): Offer => ({ kind: 'field', label: called(field.name), block: { kind: 'field', field: field.id } }))),
    ...over('table'),
    ...over('list'),
    ...upcoming,
    ...(holder === null ? tables.map((table): Offer => ({ kind: 'record', label: called(table.name), block: { kind: 'record', name: table.name, of: table.id } })) : []),
    { kind: 'text', label: '', block: { kind: 'text' } },
    { kind: 'stack', label: '', block: { kind: 'stack' } },
    { kind: 'tabs', label: '', block: { kind: 'tabs' } },
    { kind: 'columns', label: '', block: { kind: 'columns' } },
    { kind: 'code', label: '', block: { kind: 'code' } },
  ]
  return found.filter((offer) => fitsIn(at, offer.block, holder))
}

/**
 * The blocks a row of a table or list could open: those at the top of the
 * document over the same table. A row that stands for one record opens a
 * record block, and a row that stands for a group opens the group's records
 * as a table or a list.
 */
export function opensTargets(at: StructureSource, id: string): Block[] {
  const block = at.block(id)
  if (!block || !many(block)) return []
  const grouped = block.kind === 'list' && (block.groupBy ?? []).length > 0
  return blocksIn(at, null).filter((each) => each.id !== id && (grouped ? each.kind === 'table' || each.kind === 'list' : each.kind === 'record') && 'of' in each && each.of === block.of)
}

/** The reference fields a block of many records where it stands could be narrowed through: those of its table that point at the table of the record it is handed. */
export function throughFields(at: StructureSource, id: string): string[] {
  const block = at.block(id)
  if (!block || !many(block)) return []
  const handed = handedIn(at, block.in)
  if (handed === null) return []
  return at
    .fields(block.of, { includeHidden: true })
    .filter((field) => field.kind === 'reference' && field.target?.level === handed)
    .map((field) => field.id)
}

/** The blocks a block could be moved into: those that hold blocks, are not inside it, and hand it what it needs. */
export function holdersFor(at: StructureSource, id: string): Block[] {
  const all = at.blocks()
  const block = all.find((each) => each.id === id)
  if (!block) return []
  const { id: _id, in: was, order: _order, ...config } = block
  const within = new Set([id, ...inside(all, id)])
  return blocksTopToBottom(at).filter((each) => HOLDERS.includes(each.kind) && !within.has(each.id) && each.id !== was && fitsIn(at, config as BlockConfig, each.id))
}

/** How many blocks a block holds, at every depth. */
export function countInside(at: StructureSource, id: string): number {
  return inside(at.blocks(), id).length
}

/**
 * What to change to point a table, list or record block at another table, or
 * null when it already shows that one. Everything it said in terms of the old
 * table's fields goes, since none of them is a field of the new one, and so
 * does the block its rows opened. A record block that holds blocks keeps its
 * table: they are wired to its fields.
 */
export function rewiring(at: StructureSource, id: string, of: string): Record<string, unknown> | null {
  const block = at.block(id)
  if (!block) throw new RefusedChange(`no block ${id}`)
  if (block.kind === 'upcoming') throw new RefusedChange('an upcoming block is wired to a schedule field: change its "of" and "field" together')
  if (block.kind !== 'table' && block.kind !== 'list' && block.kind !== 'record') throw new RefusedChange(`${a(block.kind)} block is of no table`)
  if (block.of === of) return null
  if (block.kind === 'record') {
    if (countInside(at, id) > 0) throw new RefusedChange('a record block that holds blocks keeps its table: they are wired to its fields')
    return { of, filters: null, sort: null, groupBy: null }
  }
  const cleared = Object.fromEntries(BLOCK_CONFIG[block.kind].filter((key) => !['of', 'fields', 'search', 'readOnly', 'children', 'numbering'].includes(key)).map((key) => [key, null]))
  return { ...cleared, of, fields: 'all' }
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Whether a field can fill a slot: it is of the kind the slot needs, and a reference holds one record or several as the slot does. */
function fills(field: Field, slot: FieldSlot): boolean {
  return field.kind === slot.kind && field.several === (slot.several === true)
}

/** The fields of a table that can fill a field slot. */
export function fieldsFor(at: StructureSource, slot: FieldSlot, table: string): Field[] {
  return at.fields(table, { includeHidden: true }).filter((field) => fills(field, slot))
}

/** A table's fields of the same name and kind as a slot's, by field slot. */
export function matchFields(at: StructureSource, slot: TableSlot, table: string): Filling {
  const filling: Filling = {}
  for (const needed of slot.fields) {
    const found = fieldsFor(at, needed, table).find((field) => same(field.name, needed.name))
    if (found) filling[needed.id] = found.id
  }
  return filling
}

/**
 * What a document can fill a custom block's slots with unasked: for each table
 * slot the table of the same name, or failing that the only table that has
 * every field the slot needs, and in it the fields of the same name and
 * kind. A slot left out is one to ask about.
 */
export function matchSlots(at: StructureSource, customBlock: CustomBlock): Filling {
  const tables = at.tables()
  let filling: Filling = {}
  for (const slot of customBlock.slots) {
    const whole = tables.filter((table) => slot.fields.length > 0 && Object.keys(matchFields(at, slot, table.id)).length === slot.fields.length)
    const table = tables.find((each) => same(each.name, slot.name)) ?? (whole.length === 1 ? whole[0] : undefined)
    if (table) filling = { ...filling, [slot.id]: table.id, ...matchFields(at, slot, table.id) }
  }
  return filling
}

/** A slot a filling leaves a custom block without, and why, in words. */
export interface Fault {
  slot: string
  says: string
}

export function faults(at: StructureSource, customBlock: CustomBlock, filling: Filling): Fault[] {
  const tables = new Set(at.tables().map((table) => table.id))
  const found: Fault[] = []
  for (const slot of customBlock.slots) {
    const table = filling[slot.id]
    if (table === undefined || !tables.has(table)) {
      found.push({ slot: slot.id, says: `${slot.name || 'A table'} needs a table` })
      continue
    }
    for (const needed of slot.fields) {
      const field = filling[needed.id] === undefined ? null : at.field(filling[needed.id]!)
      if (!field || field.parent !== table) found.push({ slot: needed.id, says: `${needed.name || 'A field'} needs a field of the table that fills ${slot.name || 'its table'}` })
      else if (!fills(field, needed)) found.push({ slot: needed.id, says: `${needed.name || 'A field'} needs a field of the same kind` })
      else if (needed.target !== undefined && field.target?.level !== filling[needed.target]) found.push({ slot: needed.id, says: `${needed.name || 'A field'} needs a reference to the table that fills ${customBlock.slots.find((each) => each.id === needed.target)?.name || 'its target'}` })
    }
  }
  return found
}

/** What keeps a custom block from being placed with a filling, in words, one line for each slot at fault. None means it can be placed wired. */
export function unfilled(at: StructureSource, customBlock: CustomBlock, filling: Filling): string[] {
  return faults(at, customBlock, filling).map((fault) => fault.says)
}

export const KIND_NAMES: Record<BlockKind, string> = { table: 'Table', list: 'List', upcoming: 'Upcoming', record: 'Record', field: 'Field', text: 'Text', stack: 'Stack', tabs: 'Tabs', columns: 'Columns', code: 'Coded' }

/** What a block is called where it is listed: its name, and without one what it is and what it is wired to. */
export function called(at: StructureSource, block: Block): string {
  if (block.name !== '') return block.name
  if (block.kind === 'field') return at.field(block.field)?.name || 'Untitled'
  return 'of' in block ? `${KIND_NAMES[block.kind]} of ${at.tables().find((each) => each.id === block.of)?.name || 'Untitled'}` : KIND_NAMES[block.kind]
}
