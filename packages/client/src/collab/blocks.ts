import * as Y from 'yjs'
import { BLOCK_PROPS, CODE_MOST, HOLDERS, fieldsNamedBy, parseBlock, settle, type Block, type BlockKind, type BlockProps, type Shown } from '../lib/block'
import { byOrder, orderForIndex } from '../lib/fractional'
import { makeId } from '../lib/id'
import { getField, listFields, listTables, nameField, nests, SchemaError } from './records'

/**
 * A document's blocks: everything it shows. Each is an entry of its own,
 * keyed by id, that names the block it sits in and carries an order key, as
 * records and fields are stored. Each property is a key of its own in the
 * entry, so two people setting different things on one block both keep theirs,
 * and a property that only makes sense whole is one value.
 */
/** Whether a block shows many records of a table, a row for each, and so can narrow through a reference and open a block from a row. */
export const many = <T extends { kind: BlockKind }>(block: T): block is Extract<T, { kind: 'table' | 'list' | 'upcoming' }> => block.kind === 'table' || block.kind === 'list' || block.kind === 'upcoming'

// A kind as an error message names it: "a table", "an upcoming".
const a = (kind: BlockKind) => `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}`

const blocksMap = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('blocks')

// A text block's words are a top-level type of their own, as a record's formatted text is: created inside the
// entry by whichever device typed first, a second device typing first too would replace it.
const TEXT_PREFIX = 'bt|'

// Properties that are lists or objects are stored as JSON: each is replaced whole.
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

/** Whether anything has been set up: a document with nothing set up offers its starting shapes. */
export function hasShape(doc: Y.Doc): boolean {
  return listTables(doc).length > 0 || listFields(doc, null, { includeHidden: true }).length > 0 || blocksMap(doc).size > 0
}

/** Every block the document holds, each where it stands, in no order. */
export function listBlocks(doc: Y.Doc): Block[] {
  const read: Block[] = []
  for (const [id, entry] of blocksMap(doc)) {
    const props = parseBlock(stored(entry))
    const order = entry.get('order')
    if (!props || typeof order !== 'string') continue
    const within = entry.get('in')
    read.push({ ...props, id, order, in: typeof within === 'string' ? within : null, name: props.name ?? '' } as Block)
  }
  const kinds = new Map(read.map((block) => [block.id, block.kind]))
  return settle(read, (id) => HOLDERS.includes(kinds.get(id)!))
}

export function getBlock(doc: Y.Doc, id: string): Block | null {
  return listBlocks(doc).find((block) => block.id === id) ?? null
}

/** The blocks that sit in a block, or with null at the top of the document, in order. */
export function blocksIn(doc: Y.Doc, holder: string | null): Block[] {
  return listBlocks(doc).filter((block) => block.in === holder).sort(byOrder)
}

/**
 * The blocks a document is opened through, in the order its switcher lists
 * them: those at the top that no block's row opens. The document opens on the
 * first.
 */
export function openingBlocks(doc: Y.Doc): Block[] {
  const all = listBlocks(doc)
  const opened = new Set(all.flatMap((block) => (many(block) && block.opens ? [block.opens] : [])))
  return all.filter((block) => block.in === null && !opened.has(block.id) && block.kind !== 'record' && block.kind !== 'field').sort(byOrder)
}

/** What an opening block is called in the switcher: its name, and without one the first is Default. */
export function openingName(block: Block, at: number): string {
  return block.name || (at === 0 ? 'Default' : 'Untitled')
}

/** The block the document shows: the one this device chose, where it is still one the document opens through, or the first. */
export function openingOn(doc: Y.Doc, chosen: string | null): Block | null {
  const opening = openingBlocks(doc)
  return opening.find((block) => block.id === chosen) ?? opening[0] ?? null
}

/**
 * The block that lays out a record of a table wherever something points at
 * the record without saying how to show it: the first record block of that
 * table at the top of the document.
 */
export function recordBlockOf(doc: Y.Doc, table: string): Block | null {
  return blocksIn(doc, null).find((block) => block.kind === 'record' && block.of === table) ?? null
}

/** Every block with what it holds straight after it, the blocks in one holder in their order: the document as it is read from the top. */
export function outlineBlocks(doc: Y.Doc): Block[] {
  const all = listBlocks(doc).sort(byOrder)
  const under = (holder: string | null): Block[] => all.filter((block) => block.in === holder).flatMap((block) => [block, ...under(block.id)])
  return under(null)
}

/** The blocks that name one a row opens that is not there, as "block → missing". */
export function missingBlocks(doc: Y.Doc): string[] {
  const all = listBlocks(doc)
  return all.flatMap((block) => (many(block) && block.opens && !all.some((each) => each.id === block.opens) ? [`${block.id} → ${block.opens}`] : []))
}

/**
 * The table whose record the blocks inside a block are handed, or null when
 * they are handed none. A record block hands its own, and a block that only
 * arranges others passes on what it was handed.
 */
export function handedIn(doc: Y.Doc, holder: string | null): string | null {
  const byId = new Map(listBlocks(doc).map((block) => [block.id, block]))
  for (let at = holder === null ? undefined : byId.get(holder); at; at = at.in === null ? undefined : byId.get(at.in)) {
    if (at.kind === 'record') return at.of
  }
  return null
}

// The table whose record a block has to be handed to show anything, or null when it needs none.
function needs(doc: Y.Doc, block: BlockProps): string | null {
  if (block.kind === 'field') return getField(doc, block.field)?.parent ?? null
  if (many(block) && block.through) return getField(doc, block.through)?.target?.level ?? null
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
export function lacks(doc: Y.Doc, block: BlockProps): Lack[] {
  const tables = new Set(listTables(doc).map((table) => table.id))
  const named = block.kind === 'code' ? Object.values(block.uses ?? {}).map((wire) => wire.table) : 'of' in block ? [block.of] : []
  const gone = (ids: string[], what: Lack['what'], there: (id: string) => boolean) => [...new Set(ids)].filter((id) => !there(id)).map((id): Lack => ({ id, what }))
  return [...gone(named, 'table', (id) => tables.has(id)), ...gone(fieldsNamedBy(block), 'field', (id) => getField(doc, id) !== null)]
}

// A block that already lacked something may be changed while it lacks no more than it did: it cannot be held to rules it could not meet before the change.
function stillLacking(doc: Y.Doc, was: BlockProps, next: BlockProps): boolean {
  const before = new Set(lacks(doc, was).map((lack) => lack.id))
  const after = lacks(doc, next)
  return after.length > 0 && after.every((lack) => before.has(lack.id))
}

function check(doc: Y.Doc, block: BlockProps, holder: string | null): void {
  for (const id of fieldsNamedBy(block)) if (!getField(doc, id)) throw new SchemaError(`no field ${id}`)
  const handed = handedIn(doc, holder)
  if (block.kind === 'field') {
    if (handed === null || getField(doc, block.field)!.parent !== handed) throw new SchemaError(`a field block sits in a block that hands it a record of its field's table`)
    return
  }
  if (block.kind === 'text' || block.kind === 'stack' || block.kind === 'tabs' || block.kind === 'columns') return
  if (block.kind === 'code') {
    for (const [name, wire] of Object.entries(block.uses ?? {})) {
      if (!listTables(doc).some((table) => table.id === wire.table)) throw new SchemaError(`no table ${wire.table}`)
      for (const id of Object.values(wire.fields ?? {})) if (getField(doc, id)!.parent !== wire.table) throw new SchemaError(`field ${id} is not a field of table ${wire.table}, which the script calls "${name}"`)
    }
    for (const part of ['html', 'script'] as const) if ((block[part]?.length ?? 0) > CODE_MOST) throw new SchemaError(`a coded block's ${part} holds at most ${CODE_MOST} characters`)
    return
  }
  if (!listTables(doc).some((table) => table.id === block.of)) throw new SchemaError(`no table ${block.of}`)
  // A record block inside another block lays out the record it is handed there, so it is of that record's table.
  if (block.kind === 'record') {
    if (holder !== null && handed !== block.of) throw new SchemaError(`a record block inside another is of the table whose record it is handed there`)
    return
  }
  const within = new Set(listFields(doc, block.of, { includeHidden: true }).map((field) => field.id))
  for (const id of fieldsNamedBy(block)) if (!within.has(id)) throw new SchemaError(`field ${id} is not a field of table ${block.of}`)
  if (block.through) {
    const through = getField(doc, block.through)!
    if (through.kind !== 'reference' || through.target === null) throw new SchemaError(`field ${block.through} is not a reference`)
    if (handed === null || handed !== needs(doc, block)) throw new SchemaError(`"through" is for a block inside one that hands it a record of the table field ${block.through} points at`)
  }
  if (block.opens) {
    // Blocks are made in any order, so one that is not there yet is checked when the list of changes is whole.
    const target = getBlock(doc, block.opens)
    if (target && !(target.in === null && (target.kind === 'record' || (block.kind !== 'upcoming' && (target.kind === 'table' || target.kind === 'list'))) && target.of === block.of)) {
      throw new SchemaError(
        block.kind === 'upcoming'
          ? `a line of an upcoming block opens a record block of the same table at the top of the document, and ${block.opens} is not one`
          : `a row opens a block at the top of the document that shows records of the same table, and ${block.opens} is not one`,
      )
    }
  }
  if (block.kind === 'upcoming') {
    if (getField(doc, block.field)!.kind !== 'schedule') throw new SchemaError(`field ${block.field} is not a schedule`)
    return
  }
  if (block.nestBy && !nests(getField(doc, block.nestBy)!)) throw new SchemaError(`field ${block.nestBy} cannot nest: it is not a reference that holds one record of its own table`)
  if (block.kind === 'list' && block.tick && getField(doc, block.tick)!.kind !== 'checkbox') throw new SchemaError(`field ${block.tick} is not a checkbox`)
}

function write(entry: Y.Map<unknown>, block: BlockProps): void {
  const given = block as unknown as Record<string, unknown>
  for (const key of ['name', ...BLOCK_PROPS[block.kind]]) {
    const value = given[key]
    if (value === undefined) {
      if (entry.has(key)) entry.delete(key)
    } else {
      const next = WHOLE.has(key) && value !== 'all' ? JSON.stringify(value) : value
      if (entry.get(key) !== next) entry.set(key, next)
    }
  }
}

function requireHolder(doc: Y.Doc, holder: string | null): void {
  if (holder === null) return
  const block = getBlock(doc, holder)
  if (!block) throw new SchemaError(`no block ${holder}`)
  if (!HOLDERS.includes(block.kind)) throw new SchemaError(`${a(block.kind)} block holds no blocks`)
}

function requireBlock(doc: Y.Doc, id: string): Block {
  const block = getBlock(doc, id)
  if (!block) throw new SchemaError(`no block ${id}`)
  return block
}

// What was given, as its kind reads it. A property the kind does not carry is refused, not dropped: it would otherwise
// look set to whoever gave it.
function understood(given: unknown): BlockProps {
  const block = parseBlock(given)
  if (!block) throw new SchemaError('a block needs a kind, and what its kind is wired to: "of" a table for a table, list or record, "field" for a field, both for an upcoming block')
  const unknown = Object.keys(given as object).filter((key) => !['kind', 'name', ...BLOCK_PROPS[block.kind]].includes(key))
  if (unknown.length > 0) throw new SchemaError(`${a(block.kind)} block has no ${unknown.map((key) => `"${key}"`).join(', ')}`)
  return block
}

/**
 * Add a block inside another, or with no holder at the top of the document,
 * after the blocks already there or at `index` among them. A starting shape
 * passes its own id, so applying it twice merges into one block.
 */
export function addBlock(doc: Y.Doc, given: unknown, place: { in?: string | null; index?: number; id?: string; /** Let it in though it names tables or fields that are not there: it is placed lacking them. */ unwired?: boolean } = {}): Block {
  const block = understood(given)
  const holder = place.in ?? null
  const id = place.id ?? makeId()
  if (id === '' || id.includes('|')) throw new SchemaError('a block id is a name without "|"')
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
 * changes: a property given as null is cleared, and one left out stays. A
 * block keeps its kind.
 */
export function changeBlock(doc: Y.Doc, id: string, patch: Record<string, unknown>): void {
  const { id: _id, in: holder, order: _order, ...was } = requireBlock(doc, id)
  if ('kind' in patch && patch.kind !== was.kind) throw new SchemaError('a block keeps its kind: add another and delete this one')
  const merged = Object.fromEntries(Object.entries({ ...was, ...patch }).filter(([, value]) => value !== null && value !== undefined))
  const next = understood(merged)
  if (!stillLacking(doc, was as BlockProps, next)) check(doc, next, holder)
  // Only the keys given are written, so a property someone else set meanwhile is left as they set it.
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

/** Every block inside a block, at every depth. */
function inside(all: Block[], id: string): string[] {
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

/**
 * Put a block inside another, or with null at the top, at `index` among the
 * blocks there or after them. A block cannot go inside itself or anything it
 * holds, and still has to be handed what it needs where it lands.
 */
export function moveBlock(doc: Y.Doc, id: string, to: { in?: string | null; index?: number }): void {
  const { id: _id, in: was, order: _order, ...block } = requireBlock(doc, id)
  const holder = to.in === undefined ? was : to.in
  if (holder !== null && (holder === id || inside(listBlocks(doc), id).includes(holder))) throw new SchemaError('a block cannot sit inside itself')
  requireHolder(doc, holder)
  if (lacks(doc, block as BlockProps).length === 0) check(doc, block as BlockProps, holder)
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
  if (requireBlock(doc, id).kind !== 'text') throw new SchemaError(`block ${id} is not a text block`)
  return doc.getXmlFragment(`${TEXT_PREFIX}${id}`)
}

/** Whether a block of this kind can be placed in a holder, for an editor to offer only what fits. */
export function fitsIn(doc: Y.Doc, block: BlockProps, holder: string | null): boolean {
  try {
    requireHolder(doc, holder)
    check(doc, block, holder)
    return true
  } catch (err) {
    if (err instanceof SchemaError) return false
    throw err
  }
}

/** A block that could be added somewhere, as an editor's menu says it. */
export interface Offer {
  kind: BlockKind
  /** What sets it apart from the others of its kind, or empty where the kind says it all. */
  label: string
  block: BlockProps
}

/**
 * The blocks that fit in a holder, or with null at the top of the document,
 * each wired the plainest way: the fields of the record handed there, the
 * tables whose records point at that record, narrowed to it, every table on
 * its own, and the blocks that need nothing. A page for one record is offered
 * only at the top, where a row can open it.
 */
export function offers(doc: Y.Doc, holder: string | null): Offer[] {
  const tables = listTables(doc)
  const handed = handedIn(doc, holder)
  const called = (name: string) => name || 'Untitled'
  // A line of a list says what its record is called; a table shows every field.
  const shown = (kind: 'table' | 'list', table: string): Shown => {
    const named = nameField(doc, table)
    return kind === 'list' && named ? [named.id] : 'all'
  }
  const over = (kind: 'table' | 'list'): Offer[] => [
    ...(handed === null
      ? []
      : tables.flatMap((table) =>
          listFields(doc, table.id, { includeHidden: true })
            .filter((field) => field.kind === 'reference' && field.target?.level === handed)
            .map((field): Offer => ({ kind, label: `${called(table.name)}, where ${called(field.name)} is this record`, block: { kind, name: table.name, of: table.id, through: field.id, fields: shown(kind, table.id) } })),
        )),
    ...tables.map((table): Offer => ({ kind, label: handed === null ? called(table.name) : `${called(table.name)}, every record`, block: { kind, name: table.name, of: table.id, fields: shown(kind, table.id) } })),
  ]
  // One for each schedule field, narrowed like a table where a record is handed: a table with no schedule has nothing coming.
  const upcoming = tables.flatMap((table) => {
    const fields = listFields(doc, table.id, { includeHidden: true })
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
    ...(handed === null ? [] : listFields(doc, handed).map((field): Offer => ({ kind: 'field', label: called(field.name), block: { kind: 'field', field: field.id } }))),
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
  return found.filter((offer) => fitsIn(doc, offer.block, holder))
}

/**
 * The blocks a row of a table or list could open: those at the top of the
 * document over the same table. A row that stands for one record opens a
 * record block, and a row that stands for a group opens the group's records
 * as a table or a list.
 */
export function opensTargets(doc: Y.Doc, id: string): Block[] {
  const block = getBlock(doc, id)
  if (!block || !many(block)) return []
  const grouped = block.kind === 'list' && (block.groupBy ?? []).length > 0
  return blocksIn(doc, null).filter((each) => each.id !== id && (grouped ? each.kind === 'table' || each.kind === 'list' : each.kind === 'record') && 'of' in each && each.of === block.of)
}

/** The reference fields a block of many records where it stands could be narrowed through: those of its table that point at the table of the record it is handed. */
export function throughFields(doc: Y.Doc, id: string): string[] {
  const block = getBlock(doc, id)
  if (!block || !many(block)) return []
  const handed = handedIn(doc, block.in)
  if (handed === null) return []
  return listFields(doc, block.of, { includeHidden: true }).filter((field) => field.kind === 'reference' && field.target?.level === handed).map((field) => field.id)
}

/** The blocks a block could be moved into: those that hold blocks, are not inside it, and hand it what it needs. */
export function holdersFor(doc: Y.Doc, id: string): Block[] {
  const all = listBlocks(doc)
  const block = all.find((each) => each.id === id)
  if (!block) return []
  const { id: _id, in: was, order: _order, ...props } = block
  const within = new Set([id, ...inside(all, id)])
  return outlineBlocks(doc).filter((each) => HOLDERS.includes(each.kind) && !within.has(each.id) && each.id !== was && fitsIn(doc, props as BlockProps, each.id))
}

/** How many blocks a block holds, at every depth. */
export function countInside(doc: Y.Doc, id: string): number {
  return inside(listBlocks(doc), id).length
}

/**
 * What to change to point a table, list or record block at another table, or
 * null when it already shows that one. Everything it said in terms of the old
 * table's fields goes, since none of them is a field of the new one, and so
 * does the block its rows opened. A record block that holds blocks keeps its
 * table: they are wired to its fields.
 */
export function rewiring(doc: Y.Doc, id: string, of: string): Record<string, unknown> | null {
  const block = requireBlock(doc, id)
  if (block.kind === 'upcoming') throw new SchemaError('an upcoming block is wired to a schedule field: change its "of" and "field" together')
  if (block.kind !== 'table' && block.kind !== 'list' && block.kind !== 'record') throw new SchemaError(`${a(block.kind)} block is of no table`)
  if (block.of === of) return null
  if (block.kind === 'record') {
    if (countInside(doc, id) > 0) throw new SchemaError('a record block that holds blocks keeps its table: they are wired to its fields')
    return { of, filters: null, sort: null, groupBy: null }
  }
  const cleared = Object.fromEntries(BLOCK_PROPS[block.kind].filter((key) => !['of', 'fields', 'search', 'readOnly', 'children', 'numbering'].includes(key)).map((key) => [key, null]))
  return { ...cleared, of, fields: 'all' }
}

export type { Block, BlockKind, BlockProps }
