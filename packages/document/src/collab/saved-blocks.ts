import * as Y from 'yjs'
import { parseBlock, renamed, type BlockConfig } from '../lib/block'
import { byOrder, keyBetween } from '../lib/fractional'
import { makeId } from '../lib/id'
import type { Filter } from '../lib/arrange'
import { addBlock, blockText, blocksIn, deleteBlock, fitsIn, getBlock, lacks, listBlocks, many, outlineOf, type Block } from './blocks'
import * as outline from './outline'
import { UNKNOWN_WRITER } from '../lib/writers'
import { readMarkdown, writeMarkdown } from './markdown'
import { addChoice, addField, addTable, FIELD_KINDS, getField, listChoices, listFields, listTables, RefusedChange, setFieldSeveral, setFieldTarget, type Field, type FieldKind } from './records'

/**
 * A block saved to be placed again: it, every block inside it and every block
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
  /** Its configuration, naming slots for tables and fields and pieces for blocks. */
  block: BlockConfig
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

function configurationOf(block: Block): BlockConfig {
  const { id: _id, in: _in, order: _order, ...config } = block
  return config as BlockConfig
}

/**
 * A block as it is saved outside its document, and what filled its slots
 * there. A filter that names a record, a person or a document is left
 * behind, since it names data. `reuse` is what filled the slots of the saved
 * block this one is saved over: a table or a field that filled one keeps
 * that slot, so a copy placed from the older one is still wired when it takes
 * the newer.
 */
export function liftBlock(doc: Y.Doc, id: string, reuse: Filling = {}): { saved: SavedBlock; wired: Filling; pieces: string[] } {
  const all = listBlocks(doc).sort(byOrder)
  const root = all.find((each) => each.id === id)
  if (!root) throw new RefusedChange(`no block ${id}`)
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
  const was = new Map(Object.entries(reuse).map(([slot, held]) => [held, slot]))
  const used = new Set(Object.keys(reuse))
  // The slot something filled before, or the first of its kind that nothing has had.
  const slotId = (held: string, fits: (slot: string) => boolean, numbered: (at: number) => string): string => {
    const before = was.get(held)
    if (before !== undefined && fits(before)) return before
    let at = 1
    while (used.has(numbered(at))) at += 1
    used.add(numbered(at))
    return numbered(at)
  }
  const tableSlot = (table: string): TableSlot | null => {
    const found = slots.find((slot) => wired[slot.id] === table)
    if (found) return found
    const held = listTables(doc).find((each) => each.id === table)
    if (!held) return null
    const slot: TableSlot = { id: slotId(table, (before) => !before.includes('.'), (at) => `t${at}`), name: held.name, fields: [] }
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
    const slot: FieldSlot = { id: slotId(id, (before) => before.startsWith(`${table.id}.`), (at) => `${table.id}.f${at}`), name: field.name, kind: field.kind, ...(field.several ? { several: true as const } : {}) }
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
    const config = renamed(configurationOf(block), { table: (table) => tableSlot(table)?.id ?? null, field: (field) => fieldSlot(field)?.slot.id ?? null, block: (other) => pieces.get(other) ?? null, filter })
    if (!config) throw new RefusedChange(`block ${block.id} is wired to a table or a field that is gone`)
    const text = block.kind === 'text' ? readMarkdown(blockText(doc, block.id)) : ''
    return { id: pieces.get(block.id)!, in: block === root || block.in === null ? null : pieces.get(block.in)!, block: config, ...(text === '' ? {} : { text }) }
  })
  // A reference keeps what it points at only where the block needs that table for something else too.
  for (const [slot, table] of targets) {
    const target = slots.find((each) => wired[each.id] === table)
    if (target) slot.target = target.id
  }
  return { saved: { name: root.name, blocks, slots }, wired, pieces: taken.map((block) => block.id) }
}

/** A saved block under a name, which a copy of it is then called too where the block had none of its own. */
export function calledAs(saved: SavedBlock, name: string): SavedBlock {
  const [first, ...rest] = saved.blocks
  if (!first || first.block.name) return { ...saved, name: saved.name || name }
  return { ...saved, name, blocks: [{ ...first, block: { ...first.block, name } }, ...rest] }
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export const fieldsFor = (doc: Y.Doc, slot: FieldSlot, table: string): Field[] => outline.fieldsFor(outlineOf(doc), slot, table)
export const matchFields = (doc: Y.Doc, slot: TableSlot, table: string): Filling => outline.matchFields(outlineOf(doc), slot, table)
export const matchSlots = (doc: Y.Doc, saved: SavedBlock): Filling => outline.matchSlots(outlineOf(doc), saved)

/**
 * A filling that says every slot, as place_block takes it: the slots it
 * leaves out are given as "", which names nothing and so fills nothing.
 * place_block would otherwise fill them with what the document has of the
 * same name.
 */
export function exactFilling(saved: SavedBlock, filling: Filling): Filling {
  return { ...Object.fromEntries(saved.slots.flatMap((slot) => [slot.id, ...slot.fields.map((field) => field.id)]).map((slot) => [slot, ''])), ...filling }
}

export const unfilled = (doc: Y.Doc, saved: SavedBlock, filling: Filling): string[] => outline.unfilled(outlineOf(doc), saved, filling)

/** Where a placed copy came from: the saved block and its version, what filled its slots, and the blocks that were placed. */
export interface Origin {
  /** The collection it was saved to. */
  collection: string
  block: string
  version: string
  filling: Filling
  /** Every block of the copy, the saved block's own first. */
  pieces: string[]
  /** On a copy placed without everything it needs: what each id its blocks name in place of a table or field stands for. */
  lacking?: Record<string, Lacked>
}

/** Which saved block a copy is of. Who saved it is not said here: a copy reads that from what its collection recorded, under `version`. */
export type From = Pick<Origin, 'collection' | 'block' | 'version'>

/** A table a copy was placed without, by what the saved block calls it, or with `field` a field of it. */
export interface Lacked {
  table: string
  field?: string
}

// By the id of the copy's own block. Kept beside the blocks and not in them, so a block's configuration stays what its kind defines.
const origins = (doc: Y.Doc) => doc.getMap<string>('placed')

/** Where a block was placed from, or null for one that was not placed from a saved block, or whose block is gone. */
export function originOf(doc: Y.Doc, id: string): Origin | null {
  const raw = origins(doc).get(id)
  if (typeof raw !== 'string' || !getBlock(doc, id)) return null
  try {
    return readOrigin(JSON.parse(raw))
  } catch {
    return null
  }
}

/** Where a block came from, read from what was given, or null when it is not something `originOf` could read back. */
export function readOrigin(raw: unknown): Origin | null {
  if (!isObject(raw)) return null
  const texts = [raw.collection, raw.block, raw.version]
  if (!texts.every((each) => typeof each === 'string') || typeof raw.filling !== 'object' || raw.filling === null || !Array.isArray(raw.pieces)) return null
  // Who saved it, as a copy placed earlier carries it, is whatever the placing app wrote.
  const { by: _by, ...origin } = raw
  return origin as unknown as Origin
}

/** Say where a block came from: the saved block it was placed from, or the one it was itself saved as. */
export function setOrigin(doc: Y.Doc, id: string, origin: Origin): void {
  if (!getBlock(doc, id)) throw new RefusedChange(`no block ${id}`)
  origins(doc).set(id, JSON.stringify(origin))
}

interface Wired {
  id: string
  block: BlockConfig
  holder: string | null
  text?: string
}

/** A saved block's pieces as they go into a document under the ids given, or the reason they cannot. */
function wire(doc: Y.Doc, saved: SavedBlock, filling: Filling, holder: string | null, ids: Map<string, string>, lacking: boolean): Wired[] {
  const problems = unfilled(doc, saved, filling)
  if (problems.length > 0 && !lacking) throw new RefusedChange(problems.join('; '))
  const slotOf = new Map(saved.slots.flatMap((table) => table.fields.map((field) => [field.id, field] as const)))
  const filter = (each: Filter): Filter | null => {
    const slot = slotOf.get(each.field)
    if (slot?.kind !== 'choice' || !('value' in each) || typeof each.value !== 'string') return each
    const name = slot.choices?.[each.value]
    const choice = name === undefined || !getField(doc, filling[slot.id]!) ? undefined : listChoices(doc, filling[slot.id]!).find((one) => same(one.name, name))
    return choice ? { ...each, value: choice.id } : null
  }
  const wired = saved.blocks.map((piece, index): Wired => {
    const block = renamed(piece.block, { table: (slot) => filling[slot] ?? null, field: (slot) => filling[slot] ?? null, block: (other) => ids.get(other) ?? null, filter })
    if (!block) throw new RefusedChange('the saved block names a slot it does not have')
    const within = index === 0 ? holder : piece.in === null ? null : ids.get(piece.in)
    if (within === undefined) throw new RefusedChange('the saved block names a block it does not have')
    return { id: ids.get(piece.id)!, block, holder: within, ...(piece.text === undefined ? {} : { text: piece.text }) }
  })
  if (wired.length === 0) throw new RefusedChange('the saved block holds no block')
  // A copy placed lacking something is held to where it fits once it is wired.
  if (!lacking && !fitsIn(doc, wired[0]!.block, holder)) throw new RefusedChange('the saved block does not fit there')
  return wired
}

function put(doc: Y.Doc, wired: Wired[], index: number | undefined, origin: Origin | undefined): void {
  wired.forEach(({ id, block, holder, text }, at) => {
    addBlock(doc, block, { id, in: holder, unwired: origin?.lacking !== undefined, ...(at === 0 && index !== undefined ? { index } : {}) })
    if (text !== undefined) writeMarkdown(blockText(doc, id), text)
  })
  if (origin) origins(doc).set(wired[0]!.id, JSON.stringify(origin))
}

/** Make a change of several steps on a copy first, so a step that cannot be made leaves none of the others behind, then in the document as one change. */
function rehearsed(doc: Y.Doc, run: (into: Y.Doc) => void): void {
  const draft = new Y.Doc()
  Y.applyUpdate(draft, Y.encodeStateAsUpdate(doc))
  try {
    run(draft)
  } finally {
    draft.destroy()
  }
  doc.transact(() => run(doc))
}

/** Whether a field can be made for a slot: the slot says all there is to know of it. A reference to a table the block does not need, and a calculation, are set up by hand. */
export function canMake(slot: FieldSlot): boolean {
  return slot.kind !== 'calculated' && (slot.kind !== 'reference' || slot.target !== undefined)
}

/**
 * Make what the document lacks for some slots, under the ids given: a table
 * for a table slot, with a field for every field slot of it, and a field for
 * a field slot of a table that is there. A choice field is made with the
 * choices the block's filters name. Says what now fills those slots.
 */
function makeSlots(doc: Y.Doc, saved: SavedBlock, filling: Filling, made: Map<string, string>): Filling {
  const filled: Filling = {}
  for (const slot of saved.slots) if (made.has(slot.id)) filled[slot.id] = addTable(doc, slot.name || 'Untitled', made.get(slot.id)).id
  const tableFor = (slot: string) => filled[slot] ?? filling[slot]
  for (const slot of saved.slots) {
    const table = tableFor(slot.id)
    for (const needed of slot.fields) {
      const id = made.get(needed.id)
      if (id === undefined) continue
      const target = needed.target === undefined ? undefined : tableFor(needed.target)
      if (table === undefined || !canMake(needed) || (needed.kind === 'reference' && target === undefined)) throw new RefusedChange(`${needed.name || 'A field'} cannot be made: choose a field for it`)
      addField(doc, { id, name: needed.name || 'Untitled', kind: needed.kind, parent: table })
      if (target !== undefined) setFieldTarget(doc, id, target)
      if (needed.several) setFieldSeveral(doc, id, true)
      for (const name of new Set(Object.values(needed.choices ?? {}))) addChoice(doc, id, name)
      filled[needed.id] = id
    }
  }
  return filled
}

/** Where a copy is placed, and the saved block it is a copy of where that is saved somewhere. */
export interface Placing {
  in?: string | null
  index?: number
  from?: From
  /** Slots to make something for in place of filling them: a table slot gets a table with every field it needs, a field slot a field. */
  make?: string[]
  /** Place it though slots are left with nothing: the copy then lacks them, and shows nothing of the document where it does, until it is placed again wired. */
  unwired?: boolean
}

/**
 * What stands in a copy's blocks for the slots a filling leaves with
 * nothing: an id that names nothing in the document, for each such slot and
 * for every field slot of a table slot left so. Says the filling with those
 * in it, and what each stands for.
 */
function standIns(doc: Y.Doc, saved: SavedBlock, filling: Filling, spare: Map<string, string>): { filling: Filling; lacking: Record<string, Lacked> } {
  const at = new Set(outline.faults(outlineOf(doc), saved, filling).map((fault) => fault.slot))
  const stood: Filling = {}
  const lacking: Record<string, Lacked> = {}
  for (const slot of saved.slots) {
    const table = slot.name || 'Untitled'
    if (at.has(slot.id)) lacking[(stood[slot.id] = spare.get(slot.id)!)] = { table }
    for (const needed of slot.fields) if (at.has(slot.id) || at.has(needed.id)) lacking[(stood[needed.id] = spare.get(needed.id)!)] = { table, field: needed.name || 'Untitled' }
  }
  return { filling: { ...filling, ...stood }, lacking }
}

/** An id for every slot, settled before anything is placed, so a rehearsal and the change itself stand the same ids in. */
const spareIds = (saved: SavedBlock) => new Map(saved.slots.flatMap((table) => [table.id, ...table.fields.map((field) => field.id)]).map((slot) => [slot, makeId()]))

/** A copy's blocks and where it came from, for a filling that may leave slots with nothing when that is allowed. */
function copied(into: Y.Doc, saved: SavedBlock, full: Filling, holder: string | null, ids: Map<string, string>, pieces: string[], from: Placing['from'], spare: Map<string, string> | null): { wired: Wired[]; origin: Origin | undefined } {
  const stood = spare ? standIns(into, saved, full, spare) : null
  const lacking = stood !== null && Object.keys(stood.lacking).length > 0
  const wired = wire(into, saved, lacking ? stood.filling : full, holder, ids, lacking)
  // What it lacks is kept with the copy even where nothing says which saved block it came from, since that is all that says what its blocks are missing.
  const kept = lacking ? { filling: Object.fromEntries(Object.entries(full).filter(([slot]) => stood.filling[slot] === full[slot])), lacking: stood.lacking } : { filling: full }
  const whence = from ? { collection: from.collection, block: from.block, version: from.version } : {}
  return { wired, origin: from || lacking ? { collection: '', block: '', version: '', ...whence, ...kept, pieces } : undefined }
}

/**
 * Place a copy of a saved block in a document, wired to what fills its slots,
 * and say what its blocks are now called, the saved block's own first. A
 * filter on a choice keeps the choice of the same name, and goes where the
 * field has none. Nothing is placed unless all of it can be.
 */
export function placeBlock(doc: Y.Doc, saved: SavedBlock, filling: Filling, at: Placing = {}): string[] {
  const ids = new Map(saved.blocks.map((piece) => [piece.id, makeId()]))
  const pieces = saved.blocks.map((piece) => ids.get(piece.id)!)
  const made = makeIds(saved, at.make ?? [])
  const spare = at.unwired ? spareIds(saved) : null
  rehearsed(doc, (into) => {
    const full = within(saved, { ...filling, ...makeSlots(into, saved, filling, made) })
    const { wired, origin } = copied(into, saved, full, at.in ?? null, ids, pieces, at.from, spare)
    put(into, wired, at.index, origin)
  })
  return pieces
}

/** An id for everything to be made, settled before anything is, so a rehearsal and the change itself make the same things. */
function makeIds(saved: SavedBlock, make: string[]): Map<string, string> {
  const slots = saved.slots.flatMap((table) => (make.includes(table.id) ? [table.id, ...table.fields.map((field) => field.id)] : table.fields.flatMap((field) => (make.includes(field.id) ? [field.id] : []))))
  return new Map(slots.map((slot) => [slot, makeId()]))
}

/** A filling with only the slots the saved block has. */
function within(saved: SavedBlock, filling: Filling): Filling {
  return Object.fromEntries(Object.entries(filling).filter(([slot]) => saved.slots.some((table) => table.id === slot || table.fields.some((field) => field.id === slot))))
}

/**
 * Put a newer version of a saved block where a copy of an older one stands:
 * the copy's blocks go, with what they held, and the newer one takes its
 * place. A block the copy's rows opened stays where a row outside the copy
 * opens it too.
 */
export function replaceCopy(doc: Y.Doc, id: string, saved: SavedBlock, filling: Filling, from: From, make: string[] = [], unwired = false): string[] {
  const origin = originOf(doc, id)
  const root = getBlock(doc, id)
  if (!origin || !root) throw new RefusedChange(`block ${id} was not placed from a saved block`)
  const index = blocksIn(doc, root.in).findIndex((each) => each.id === id)
  const ids = new Map(saved.blocks.map((piece) => [piece.id, makeId()]))
  const pieces = saved.blocks.map((piece) => ids.get(piece.id)!)
  const made = makeIds(saved, make)
  const spare = unwired ? spareIds(saved) : null
  rehearsed(doc, (into) => {
    const outside = listBlocks(into).filter((block) => !origin.pieces.includes(block.id))
    for (const piece of origin.pieces) {
      if (!getBlock(into, piece) || outside.some((block) => many(block) && block.opens === piece)) continue
      deleteBlock(into, piece)
    }
    origins(into).delete(id)
    const full = within(saved, { ...filling, ...makeSlots(into, saved, filling, made) })
    const { wired, origin: next } = copied(into, saved, full, root.in, ids, pieces, from, spare)
    put(into, wired, index, next)
  })
  return pieces
}

/**
 * What a block lacks, in words: for a copy placed without everything it
 * needs, the tables it was placed without and the fields it was placed
 * without in tables that are there, and for any other block that a table or
 * a field it showed is gone.
 */
export function lackingOf(doc: Y.Doc, id: string): string[] {
  const block = getBlock(doc, id)
  if (!block) return []
  const missing = lacks(doc, configurationOf(block))
  if (missing.length === 0) return []
  const said = copyOf(doc, id)?.origin.lacking ?? {}
  const tables = new Set(missing.flatMap((lack) => (said[lack.id] && said[lack.id]!.field === undefined ? [said[lack.id]!.table] : [])))
  const words = missing.flatMap((lack) => {
    const was = said[lack.id]
    if (!was) return [`a ${lack.what} that is gone`]
    if (was.field === undefined) return [`a table for ${was.table}`]
    // A table it lacks says it all: its fields come with whatever fills it.
    return tables.has(was.table) ? [] : [`a field for ${was.field} in ${was.table}`]
  })
  return [...new Set(words)]
}

/** The placed copy a block is part of, by the copy's own block, or null for a block that is part of none. */
export function copyOf(doc: Y.Doc, id: string): { root: string; origin: Origin } | null {
  for (const root of origins(doc).keys()) {
    const origin = originOf(doc, root)
    if (origin?.pieces.includes(id)) return { root, origin }
  }
  return null
}

/** A saved block as a collection holds it for everyone in it, or an account's own collection for that person alone. */
export interface SavedEntry {
  id: string
  /** Changes each time it is saved over, which is how a copy placed earlier knows of a newer one. */
  version: string
  order: string
  saved: SavedBlock
  /**
   * Who sent what it holds now, as a writer id of `lib/writers.ts`: what the
   * collection's room recorded, never what an app or an agent said. Absent
   * until the room has recorded this version, as on a device that saved it
   * offline.
   */
  by?: string
}

/** Whether a saved block holds a block someone coded. */
export function hasCode(saved: SavedBlock): boolean {
  return saved.blocks.some((piece) => piece.block.kind === 'code')
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A saved block read from what was stored, or null when it is not one that could be placed. */
export function readSaved(raw: unknown): SavedBlock | null {
  if (!isObject(raw) || typeof raw.name !== 'string' || !Array.isArray(raw.blocks) || !Array.isArray(raw.slots) || raw.blocks.length === 0) return null
  const blocks: SavedPiece[] = []
  for (const piece of raw.blocks) {
    const block = isObject(piece) ? parseBlock(piece.block) : null
    if (!isObject(piece) || !block || typeof piece.id !== 'string') return null
    // Every piece stands in one that came before it, so they can be placed in the order given.
    const within = blocks.length === 0 || piece.in === null ? null : blocks.some((each) => each.id === piece.in) ? (piece.in as string) : undefined
    if (within === undefined) return null
    blocks.push({ id: piece.id, in: within, block, ...(typeof piece.text === 'string' ? { text: piece.text } : {}) })
  }
  const slots: TableSlot[] = []
  for (const slot of raw.slots) {
    if (!isObject(slot) || typeof slot.id !== 'string' || typeof slot.name !== 'string' || !Array.isArray(slot.fields)) return null
    const fields: FieldSlot[] = []
    for (const field of slot.fields) {
      const kind = isObject(field) ? FIELD_KINDS.find((each) => each === field.kind) : undefined
      if (!isObject(field) || !kind || typeof field.id !== 'string' || typeof field.name !== 'string') return null
      const choices = isObject(field.choices) ? Object.fromEntries(Object.entries(field.choices).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : undefined
      fields.push({ id: field.id, name: field.name, kind, ...(field.several === true ? { several: true as const } : {}), ...(typeof field.target === 'string' ? { target: field.target } : {}), ...(choices ? { choices } : {}) })
    }
    slots.push({ id: slot.id, name: slot.name, fields })
  }
  return { name: raw.name, blocks, slots }
}

// In a collection's list, beside its documents and its templates.
const savedMap = (list: Y.Doc) => list.getMap<Y.Map<unknown>>('blocks')

/** The blocks saved to a collection, in the order they were saved. One that cannot be read is left out. */
export function listSaved(list: Y.Doc): SavedEntry[] {
  const entries: SavedEntry[] = []
  for (const [id, entry] of savedMap(list)) {
    const [version, order, stored] = [entry.get('version'), entry.get('order'), entry.get('saved')]
    if (typeof version !== 'string' || typeof order !== 'string' || typeof stored !== 'string') continue
    try {
      const saved = readSaved(JSON.parse(stored))
      const by = saverStamp(entry.get(SAVER))
      if (saved) entries.push({ id, version, order, saved, ...(by?.version === version ? { by: by.by } : {}) })
    } catch {
      // Not JSON: left out like any other that cannot be read.
    }
  }
  return entries.sort(byOrder)
}

/** Save a block to a collection. Who saved it is recorded by the collection's room, from who sent the change. */
export function saveBlock(list: Y.Doc, saved: SavedBlock): SavedEntry {
  const added: SavedEntry = { id: makeId(), version: makeId(), order: keyBetween(listSaved(list).at(-1)?.order ?? null, null), saved }
  list.transact(() => {
    const entry = savedMap(list).set(added.id, new Y.Map<unknown>())
    entry.set('version', added.version)
    entry.set('order', added.order)
    entry.set('saved', JSON.stringify(saved))
  })
  return added
}

/** Save a block over one saved to the collection, which every copy placed from it then shows as a newer version. */
export function saveOver(list: Y.Doc, id: string, saved: SavedBlock): SavedEntry {
  const entry = savedMap(list).get(id)
  const order = entry?.get('order')
  if (!entry || typeof order !== 'string') throw new RefusedChange('that saved block is gone')
  const version = makeId()
  list.transact(() => {
    entry.set('version', version)
    entry.set('saved', JSON.stringify(saved))
  })
  return { id, version, order, saved }
}

// Beside what a saved block holds: who sent it, with the version that was then, written by the collection's room alone.
const SAVER = 'saver'

function saverStamp(raw: unknown): { version: string; by: string } | null {
  if (typeof raw !== 'string') return null
  try {
    const stamp = JSON.parse(raw) as unknown
    return isObject(stamp) && typeof stamp.version === 'string' && typeof stamp.by === 'string' ? { version: stamp.version, by: stamp.by } : null
  } catch {
    return null
  }
}

/** Where something was written in a document: the number it was written under and the clock it was written at. */
export interface WrittenAt {
  client: number
  clock: number
}

/**
 * Record who saved each of a collection's saved blocks, or only those named:
 * who sent what it holds and its version, as `writerAt` says from where they
 * were written. Where the two were sent by different writers nobody is said
 * to have saved it. Who a saved block says saved it, as an earlier app wrote
 * it, is taken out. For the collection's room alone to call, inside its own
 * writing: whatever anyone else writes there is written over the next time
 * the room looks.
 */
export function recordSavers(list: Y.Doc, writerAt: (at: WrittenAt) => string, ids?: Iterable<string>): void {
  const map = savedMap(list)
  list.transact(() => {
    for (const id of ids ?? [...map.keys()]) {
      const entry = map.get(id)
      if (!(entry instanceof Y.Map)) continue
      if (entry.has('by')) entry.delete('by')
      const [version, held, versioned] = [entry.get('version'), entry._map.get('saved'), entry._map.get('version')]
      if (typeof version !== 'string' || !held || !versioned) {
        if (entry.has(SAVER)) entry.delete(SAVER)
        continue
      }
      const writer = writerAt(held.id)
      const stamp = JSON.stringify({ version, by: writer === writerAt(versioned.id) ? writer : UNKNOWN_WRITER })
      if (entry.get(SAVER) !== stamp) entry.set(SAVER, stamp)
    }
  })
}

/** The saved blocks a change to a collection's list touched, by id: the ones it added, took away or changed inside. */
export function savedTouched(list: Y.Doc, tr: Y.Transaction): string[] {
  const map = savedMap(list) as Y.AbstractType<any>
  const ids: string[] = []
  for (const [type, keys] of tr.changed) {
    if (type === map) ids.push(...[...keys].filter((key): key is string => key !== null))
    else if (type._item?.parent === map && typeof type._item.parentSub === 'string') ids.push(type._item.parentSub)
  }
  return ids
}

/** Who the collection recorded saving the block a copy was placed from, or undefined where that is not known: it is gone, has been saved over since, or is not recorded yet. */
export function saverOf(origin: Origin, entries: SavedEntry[]): string | undefined {
  const one = entries.find((each) => each.id === origin.block)
  return one?.version === origin.version ? one.by : undefined
}

/**
 * Whether a copy's code is what `me` saved, with `blockOf` reading the
 * document's blocks by id, which is when a copy need not say
 * it holds code: what it was placed from is recorded as saved by `me`, and its
 * coded blocks still hold the markup and script that was saved. A copy whose
 * saved block was saved over or is gone, whose saving is not recorded yet, or
 * whose code was changed since is not.
 */
export function codeSavedBy(blockOf: (id: string) => Block | null | undefined, origin: Origin, entries: SavedEntry[], me: string | undefined): boolean {
  if (me === undefined || saverOf(origin, entries) !== me) return false
  const saved = entries.find((each) => each.id === origin.block)!.saved
  if (saved.blocks.length !== origin.pieces.length) return false
  return saved.blocks.every((piece, at) => {
    const block = blockOf(origin.pieces[at]!)
    if (piece.block.kind !== 'code' && block?.kind !== 'code') return true
    return piece.block.kind === 'code' && block?.kind === 'code' && piece.block.html === block.html && piece.block.script === block.script
  })
}

export function deleteSaved(list: Y.Doc, id: string): void {
  savedMap(list).delete(id)
}

/** The saved block a placed copy can be brought up to: the one it was placed from, where that has been saved over since. */
export function newerFor(origin: Origin | null, collection: string, entries: SavedEntry[]): SavedEntry | null {
  if (!origin || origin.collection !== collection) return null
  return entries.find((each) => each.id === origin.block && each.version !== origin.version) ?? null
}
