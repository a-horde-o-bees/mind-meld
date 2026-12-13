import type * as Y from 'yjs'
import type { Loss } from '../lib/delete-prompt'
import { broken, ruled } from '../lib/rules'
import { UNSETTLED } from '../lib/unsettled'
import type { Filter } from '../lib/arrange'
import * as blocks from './blocks'
import { called, inside, many } from './structure-source'
import * as records from './records'
import { recordTitle } from './rows'
import * as saving from './custom-blocks'

/**
 * What a change does beyond what it names, measured on the document as it
 * stands when the change is made. The channel refuses a list of changes that
 * has any of these until the call accepts them, so a person or an agent learns
 * what a change costs before it is made.
 */
export interface Consequence {
  /** The position in the list of the change that has it, from 0. */
  change: number
  op: string
  /** What the change names. */
  of: { kind: 'table' | 'field' | 'choice' | 'block' | 'record' | 'document' | 'template' | 'custom block' | 'collection' | 'history'; id: string; name: string }
  /** It deletes part of the document's structure, which is asked about whatever else goes with it. */
  structure?: true
  /** Filled-in records deleted with it, not counting a record the change names. */
  records?: number
  /** How many of those belong to a record that goes, rather than being named or in the table deleted. */
  belonging?: number
  /** Values emptied in records that stay. */
  emptied?: number
  /** Values kept stored that no longer fit the field's kind, flagged until someone writes or clears them. */
  unfit?: number
  /** Records that keep only the first of the records they point at. */
  trimmed?: number
  /** Records whose reference points into the table it pointed at before, and is left empty. */
  unpointed?: number
  /** Records newly flagged by each of the field's rules. */
  flagged?: { required?: number; unique?: number; limits?: number }
  /** Calculated fields that stop working, by name. */
  stopped?: string[]
  /** Blocks left lacking a table, field or choice they are wired to, filter, sort or group by, by name. */
  lacking?: string[]
  /** Blocks inside a deleted block, at every depth, that go with it. */
  inside?: number
  /** Blocks whose rows open a block that goes, and then open nothing, by name. */
  openedBy?: string[]
  /** A placed copy is replaced, by a newer version of its custom block or by the same one placed again, and what was changed in it since it was placed is lost. */
  replaced?: 'newer' | 'again'
  /** Documents deleted with a collection: deleting it, or its last editor leaving it. */
  documents?: number
  /** History is discarded from before this instant, in milliseconds since 1970 began in UTC. */
  before?: number
  /** A collection is to keep history for fewer days than it does: `days` instead of `was`. */
  keeps?: { days: number; was: number }
}

type Args = Record<string, unknown>
type Found = Omit<Consequence, 'change' | 'op'>

const text = (args: Args, key: string): string | undefined => (typeof args[key] === 'string' ? (args[key] as string) : undefined)
const nonZero = <T extends object>(counts: T): Partial<T> => Object.fromEntries(Object.entries(counts).filter(([, n]) => n !== 0 && n !== undefined && !(Array.isArray(n) && n.length === 0))) as Partial<T>
const fresh = <T>(before: Set<T>, after: Set<T>): number => [...after].filter((each) => !before.has(each)).length

// What the blocks lack, each by block id: the tables and fields they name that are gone, and the choices their filters name that are gone.
function lackingByBlock(doc: Y.Doc): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>()
  for (const block of blocks.listBlocks(doc)) {
    const { id: _id, in: _in, order: _order, ...config } = block
    const lacks = new Set(blocks.lacks(doc, config as blocks.BlockConfig).map((lack) => lack.id))
    for (const filter of ((block as { filters?: Filter[] }).filters ?? [])) {
      if ((filter.test === 'is' || filter.test === 'isNot') && typeof filter.value === 'string' && records.getField(doc, filter.field)?.kind === 'choice' && !records.getChoice(doc, filter.value)) lacks.add(filter.value)
    }
    found.set(block.id, lacks)
  }
  return found
}

// What any change to the structure can stop or leave lacking, read before it and compared after.
function around(doc: Y.Doc): () => Pick<Found, 'stopped' | 'lacking'> {
  const working = records.workingCalculations(doc)
  const lacking = lackingByBlock(doc)
  // Named as they are called before the change, which may take the table or field an unnamed block is called by.
  const source = blocks.structureSourceOf(doc)
  const names = new Map(blocks.listBlocks(doc).map((block) => [block.id, called(source, block)]))
  return () => {
    const still = records.workingCalculations(doc)
    const stopped = [...working].filter((id) => !still.has(id) && records.getField(doc, id)).map((id) => records.getField(doc, id)!.name || 'Untitled')
    const now = lackingByBlock(doc)
    const left = blocks.listBlocks(doc).filter((block) => fresh(lacking.get(block.id) ?? new Set(), now.get(block.id) ?? new Set()) > 0)
    return nonZero({ stopped, lacking: left.map((block) => names.get(block.id) ?? called(blocks.structureSourceOf(doc), block)) })
  }
}

// By rule, the records of a field's table that a rule flags in it, with the ones it holds something in and those whose value does not fit its kind.
function flags(doc: Y.Doc, id: string): { required: Set<string>; unique: Set<string>; limits: Set<string>; unfit: Set<string>; held: Set<string> } {
  const found = { required: new Set<string>(), unique: new Set<string>(), limits: new Set<string>(), unfit: new Set<string>(), held: new Set<string>() }
  const field = records.getField(doc, id)
  if (!field) return found
  const all = records.listRecords(doc, field.parent === null ? null : records.inTable(field.parent))
  const repeated = field.unique && records.canBeUnique(field) ? records.duplicates(all, id) : new Set<string>()
  for (const record of all) {
    // An unsettled value is held to no rule until it is settled.
    const value = ruled(record, id)
    if (value !== undefined && value !== null && value !== '' && value !== UNSETTLED) found.held.add(record.id)
    // A value kept unfit is stored, so it is said as unfit and not as nothing.
    if (record.unfit?.[id] === undefined && broken({ kind: field.kind, required: field.required, limits: null }, value) !== null) found.required.add(record.id)
    if (broken({ kind: field.kind, required: false, limits: field.limits }, value) !== null) found.limits.add(record.id)
    if (repeated.has(record.id)) found.unique.add(record.id)
    if (record.unfit?.[id] !== undefined) found.unfit.add(record.id)
  }
  return found
}

function lost(loss: Loss): Pick<Found, 'records' | 'belonging' | 'emptied'> {
  return nonZero({ records: loss.records, belonging: loss.belonging, emptied: loss.values })
}

/**
 * Read what a change will do before it is made, and answer with how to work
 * out its consequence once it has been: null when it has none. Called with
 * the change's ids already resolved; a change that cannot be made is left for
 * making it to refuse.
 */
export function foresee(doc: Y.Doc, op: string, args: Args): (() => Found | null) | null {
  switch (op) {
    case 'delete_record': {
      const id = text(args, 'record')
      const record = id === undefined ? null : records.getRecord(doc, id)
      if (!record) return null
      const loss = lost(records.lossOf(doc, { record: record.id }))
      const of = { kind: 'record' as const, id: record.id, name: recordTitle(doc, record) || 'Untitled' }
      return () => (Object.keys(loss).length === 0 ? null : { of, ...loss })
    }
    case 'delete_table': {
      const id = text(args, 'table')
      const table = records.listTables(doc).find((each) => each.id === id)
      if (!table) return null
      const loss = lost(records.lossOf(doc, { table: table.id }))
      const after = around(doc)
      return () => ({ of: { kind: 'table', id: table.id, name: table.name || 'Untitled' }, structure: true, ...loss, ...after() })
    }
    case 'delete_field': {
      const field = records.getField(doc, text(args, 'field') ?? '')
      if (!field) return null
      const loss = lost(records.lossOf(doc, { field: field.id }))
      const after = around(doc)
      return () => ({ of: { kind: 'field', id: field.id, name: field.name || 'Untitled' }, structure: true, ...loss, ...after() })
    }
    case 'delete_choice': {
      const choice = records.getChoice(doc, text(args, 'choice') ?? '')
      if (!choice) return null
      const loss = lost(records.lossOf(doc, { choice: choice.id }))
      const after = around(doc)
      return () => ({ of: { kind: 'choice', id: choice.id, name: choice.name || 'Untitled' }, structure: true, ...loss, ...after() })
    }
    case 'delete_block': {
      const block = blocks.getBlock(doc, text(args, 'block') ?? '')
      if (!block) return null
      const all = blocks.listBlocks(doc)
      const within = inside(all, block.id)
      const doomed = new Set([block.id, ...within])
      const source = blocks.structureSourceOf(doc)
      const openedBy = all.filter((each) => !doomed.has(each.id) && many(each) && each.opens !== undefined && doomed.has(each.opens)).map((each) => called(source, each))
      const found: Found = { of: { kind: 'block', id: block.id, name: called(source, block) }, structure: true, ...nonZero({ inside: within.length, openedBy }) }
      return () => found
    }
    case 'change_field': {
      const field = records.getField(doc, text(args, 'field') ?? '')
      if (!field) return null
      const was = flags(doc, field.id)
      const trimmed = args.several === false && field.several ? records.lossOf(doc, { trim: field.id }).values : 0
      const after = around(doc)
      return () => {
        const now = flags(doc, field.id)
        const counts = nonZero({
          unfit: fresh(was.unfit, now.unfit),
          trimmed,
          unpointed: args.target !== undefined ? [...was.held].filter((id) => !now.held.has(id)).length : 0,
        })
        const flagged = nonZero({ required: fresh(was.required, now.required), unique: fresh(was.unique, now.unique), limits: fresh(was.limits, now.limits) })
        const found = { ...counts, ...(Object.keys(flagged).length > 0 ? { flagged } : {}), ...after() }
        return Object.keys(found).length === 0 ? null : { of: { kind: 'field', id: field.id, name: records.getField(doc, field.id)?.name || 'Untitled' }, ...found }
      }
    }
    case 'place_block': {
      const replace = text(args, 'replace')
      const block = replace === undefined ? null : blocks.getBlock(doc, replace)
      const origin = replace === undefined ? null : saving.originOf(doc, replace)
      if (!block || !origin) return null
      const from = typeof args.from === 'object' && args.from !== null ? (args.from as Args) : {}
      const found: Found = { of: { kind: 'block', id: block.id, name: called(blocks.structureSourceOf(doc), block) }, replaced: from.block === origin.block && from.version === origin.version ? 'again' : 'newer' }
      return () => found
    }
    default:
      return null
  }
}
