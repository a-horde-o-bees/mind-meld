import * as Y from 'yjs'
import { BLOCK_CONFIG, HOLDERS, parseBlock, settle, type Block, type BlockKind, type BlockConfig } from '../lib/block'
import { orderForIndex } from '../lib/fractional'
import { makeId } from '../lib/id'
import * as source from './structure-source'
import { a, checkBlock, checkHolder, inside, many, type Lack, type Offer, type StructureSource } from './structure-source'
import { getField, listChoices, listFields, listTables, nameField, RefusedChange } from './records'

/**
 * A document's blocks: everything it shows. Each is an entry of its own,
 * keyed by id, that names the block it sits in and carries an order key, as
 * records and fields are stored. Each part of its configuration is a key of its own in the
 * entry, so two people setting different things on one block both keep theirs,
 * and a part that only makes sense whole is one value.
 */
const blocksMap = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('blocks')

// A text block's words are a top-level type of their own, as a record's formatted text is: created inside the
// entry by whichever device typed first, a second device typing first too would replace it.
const TEXT_PREFIX = 'bt|'

// Parts of a block's configuration that are lists or objects are stored as JSON: each is replaced whole.
const WHOLE = new Set(['fields', 'filters', 'sort', 'groupBy', 'aggregates', 'numbering', 'uses'])

function stored(entry: Y.Map<unknown>): Record<string, unknown> {
  const raw: Record<string, unknown> = {}
  for (const [key, value] of entry) {
    if (!WHOLE.has(key) || typeof value !== 'string' || value === 'all') raw[key] = value
    else {
      try {
        raw[key] = JSON.parse(value)
      } catch {
        // What cannot be read is left out, and the rest of the block stands.
      }
    }
  }
  return raw
}

/** Whether anything has been set up: a document with nothing set up offers its templates. */
export function hasStructure(doc: Y.Doc): boolean {
  return listTables(doc).length > 0 || listFields(doc, null, { includeHidden: true }).length > 0 || blocksMap(doc).size > 0
}

/** Every block the document holds, each where it stands, in no order. */
export function listBlocks(doc: Y.Doc): Block[] {
  const read: Block[] = []
  for (const [id, entry] of blocksMap(doc)) {
    const config = parseBlock(stored(entry))
    const order = entry.get('order')
    if (!config || typeof order !== 'string') continue
    const within = entry.get('in')
    read.push({ ...config, id, order, in: typeof within === 'string' ? within : null, name: config.name ?? '' } as Block)
  }
  const kinds = new Map(read.map((block) => [block.id, block.kind]))
  return settle(read, (id) => HOLDERS.includes(kinds.get(id)!))
}

export function getBlock(doc: Y.Doc, id: string): Block | null {
  return listBlocks(doc).find((block) => block.id === id) ?? null
}

/** The document's tables, fields and blocks as storage holds them now, for what `structure-source.ts` works out from them. */
export function structureSourceOf(doc: Y.Doc): StructureSource {
  return {
    tables: () => listTables(doc),
    fields: (table, options) => listFields(doc, table, options),
    field: (id) => getField(doc, id),
    choices: (field) => listChoices(doc, field),
    nameField: (table) => nameField(doc, table),
    blocks: () => listBlocks(doc),
    block: (id) => getBlock(doc, id),
  }
}

export const blocksIn = (doc: Y.Doc, holder: string | null): Block[] => source.blocksIn(structureSourceOf(doc), holder)
export const openingBlocks = (doc: Y.Doc): Block[] => source.openingBlocks(structureSourceOf(doc))
export const openingOn = (doc: Y.Doc, chosen: string | null): Block | null => source.openingOn(structureSourceOf(doc), chosen)
export const recordBlockOf = (doc: Y.Doc, table: string): Block | null => source.recordBlockOf(structureSourceOf(doc), table)
export const blocksTopToBottom = (doc: Y.Doc): Block[] => source.blocksTopToBottom(structureSourceOf(doc))
export const handedIn = (doc: Y.Doc, holder: string | null): string | null => source.handedIn(structureSourceOf(doc), holder)
export const lacks = (doc: Y.Doc, block: BlockConfig): Lack[] => source.lacks(structureSourceOf(doc), block)
export const fitsIn = (doc: Y.Doc, block: BlockConfig, holder: string | null): boolean => source.fitsIn(structureSourceOf(doc), block, holder)
export const offers = (doc: Y.Doc, holder: string | null): Offer[] => source.offers(structureSourceOf(doc), holder)
export const opensTargets = (doc: Y.Doc, id: string): Block[] => source.opensTargets(structureSourceOf(doc), id)
export const throughFields = (doc: Y.Doc, id: string): string[] => source.throughFields(structureSourceOf(doc), id)
export const holdersFor = (doc: Y.Doc, id: string): Block[] => source.holdersFor(structureSourceOf(doc), id)
export const countInside = (doc: Y.Doc, id: string): number => source.countInside(structureSourceOf(doc), id)
export const rewiring = (doc: Y.Doc, id: string, of: string): Record<string, unknown> | null => source.rewiring(structureSourceOf(doc), id, of)

/** The blocks that name one a row opens that is not there, as "block → missing". */
export function missingBlocks(doc: Y.Doc): string[] {
  const all = listBlocks(doc)
  return all.flatMap((block) => (many(block) && block.opens && !all.some((each) => each.id === block.opens) ? [`${block.id} → ${block.opens}`] : []))
}

const check = (doc: Y.Doc, block: BlockConfig, holder: string | null) => checkBlock(structureSourceOf(doc), block, holder)
const requireHolder = (doc: Y.Doc, holder: string | null) => checkHolder(structureSourceOf(doc), holder)

// A block that already lacked something may be changed while it lacks no more than it did: it cannot be held to rules it could not meet before the change.
function stillLacking(doc: Y.Doc, was: BlockConfig, next: BlockConfig): boolean {
  const before = new Set(lacks(doc, was).map((lack) => lack.id))
  const after = lacks(doc, next)
  return after.length > 0 && after.every((lack) => before.has(lack.id))
}

function write(entry: Y.Map<unknown>, block: BlockConfig): void {
  const given = block as unknown as Record<string, unknown>
  for (const key of ['name', ...BLOCK_CONFIG[block.kind]]) {
    const value = given[key]
    if (value === undefined) {
      if (entry.has(key)) entry.delete(key)
    } else {
      const next = WHOLE.has(key) && value !== 'all' ? JSON.stringify(value) : value
      if (entry.get(key) !== next) entry.set(key, next)
    }
  }
}

function requireBlock(doc: Y.Doc, id: string): Block {
  const block = getBlock(doc, id)
  if (!block) throw new RefusedChange(`no block ${id}`)
  return block
}

// What was given, as its kind reads it. A part of the configuration the kind does not carry is refused, not dropped: it would otherwise
// look set to whoever gave it.
function understood(given: unknown): BlockConfig {
  const block = parseBlock(given)
  if (!block) throw new RefusedChange('a block needs a kind, and what its kind is wired to: "of" a table for a table, list or record, "field" for a field, both for an upcoming block')
  const unknown = Object.keys(given as object).filter((key) => !['kind', 'name', ...BLOCK_CONFIG[block.kind]].includes(key))
  if (unknown.length > 0) throw new RefusedChange(`${a(block.kind)} block has no ${unknown.map((key) => `"${key}"`).join(', ')}`)
  return block
}

/**
 * Add a block inside another, or with no holder at the top of the document,
 * after the blocks already there or at `index` among them. A template
 * passes its own id, so applying it twice combines into one block.
 */
export function addBlock(doc: Y.Doc, given: unknown, place: { in?: string | null; index?: number; id?: string; /** Let it in though it names tables or fields that are not there: it is placed lacking them. */ unwired?: boolean } = {}): Block {
  const block = understood(given)
  const holder = place.in ?? null
  const id = place.id ?? makeId()
  if (id === '' || id.includes('|')) throw new RefusedChange('a block id is a name without "|"')
  requireHolder(doc, holder)
  if (!(place.unwired && lacks(doc, block).length > 0)) check(doc, block, holder)
  const beside = blocksIn(doc, holder).filter((each) => each.id !== id)
  const order = orderForIndex(beside.map((each) => each.order), Math.max(0, Math.min(place.index ?? beside.length, beside.length)))
  doc.transact(() => {
    // In the document before anything is put in it: a map is only read once it is part of one.
    const entry = blocksMap(doc).set(id, new Y.Map<unknown>())
    entry.set('kind', block.kind)
    entry.set('order', order)
    if (holder !== null) entry.set('in', holder)
    write(entry, block)
  })
  return requireBlock(doc, id)
}

/**
 * Change what a block is wired to or how it is set up. Only what is given
 * changes: a part given as null is cleared, and one left out stays. A
 * block keeps its kind.
 */
export function changeBlock(doc: Y.Doc, id: string, patch: Record<string, unknown>): void {
  const { id: _id, in: holder, order: _order, ...was } = requireBlock(doc, id)
  if ('kind' in patch && patch.kind !== was.kind) throw new RefusedChange('a block keeps its kind: add another and delete this one')
  const merged = Object.fromEntries(Object.entries({ ...was, ...patch }).filter(([, value]) => value !== null && value !== undefined))
  const next = understood(merged)
  if (!stillLacking(doc, was as BlockConfig, next)) check(doc, next, holder)
  // Only the keys given are written, so a part someone else set meanwhile is left as they set it.
  const entry = blocksMap(doc).get(id)!
  doc.transact(() => {
    const given = next as unknown as Record<string, unknown>
    const only = Object.fromEntries(Object.keys(patch).filter((key) => key !== 'kind').map((key) => [key, given[key]]))
    for (const [key, value] of Object.entries(only)) {
      if (value === undefined) {
        if (entry.has(key)) entry.delete(key)
      } else entry.set(key, WHOLE.has(key) && value !== 'all' ? JSON.stringify(value) : value)
    }
  })
}

/**
 * Put a block inside another, or with null at the top, at `index` among the
 * blocks there or after them. A block cannot go inside itself or anything it
 * holds, and still has to be handed what it needs where it lands.
 */
export function moveBlock(doc: Y.Doc, id: string, to: { in?: string | null; index?: number }): void {
  const { id: _id, in: was, order: _order, ...block } = requireBlock(doc, id)
  const holder = to.in === undefined ? was : to.in
  if (holder !== null && (holder === id || inside(listBlocks(doc), id).includes(holder))) throw new RefusedChange('a block cannot sit inside itself')
  requireHolder(doc, holder)
  if (lacks(doc, block as BlockConfig).length === 0) check(doc, block as BlockConfig, holder)
  const beside = blocksIn(doc, holder).filter((each) => each.id !== id)
  const order = orderForIndex(beside.map((each) => each.order), Math.max(0, Math.min(to.index ?? beside.length, beside.length)))
  doc.transact(() => {
    const entry = blocksMap(doc).get(id)!
    if (holder === null) {
      // An explicit null, not a delete: it has to win over a move someone else made into a block meanwhile.
      if (entry.get('in') !== null) entry.set('in', null)
    } else if (entry.get('in') !== holder) entry.set('in', holder)
    entry.set('order', order)
  })
}

/** Remove a block with every block inside it. A row that opened one of them opens nothing. */
export function deleteBlock(doc: Y.Doc, id: string): void {
  requireBlock(doc, id)
  const all = listBlocks(doc)
  const doomed = new Set([id, ...inside(all, id)])
  doc.transact(() => {
    for (const block of all) {
      if (!doomed.has(block.id) && many(block) && block.opens && doomed.has(block.opens)) blocksMap(doc).get(block.id)!.delete('opens')
    }
    for (const each of doomed) {
      blocksMap(doc).delete(each)
      // A top-level type cannot be removed from a document, so its content is emptied.
      if (doc.share.has(`${TEXT_PREFIX}${each}`)) {
        const fragment = doc.getXmlFragment(`${TEXT_PREFIX}${each}`)
        if (fragment.length > 0) fragment.delete(0, fragment.length)
      }
    }
  })
}

/** The words a text block holds, for an editor to bind to. */
export function blockText(doc: Y.Doc, id: string): Y.XmlFragment {
  if (requireBlock(doc, id).kind !== 'text') throw new RefusedChange(`block ${id} is not a text block`)
  return doc.getXmlFragment(`${TEXT_PREFIX}${id}`)
}

export { many, openingName, type Lack, type Offer } from './structure-source'
export type { Block, BlockKind, BlockConfig }
