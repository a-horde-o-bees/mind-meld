import type { Wire } from '@mind-meld/document/lib/block'
import { question } from '@mind-meld/document/lib/delete-prompt'
import { changeAsking, type Change, type Channel } from '@mind-meld/document/collab/channel'
import { OperationError, type Created, type FieldStructure, type ReadRecord } from '@mind-meld/document/collab/operations'
import type { FieldKind } from '@mind-meld/document/collab/records'
import { UNKNOWN_NAME } from '@mind-meld/document/lib/writers'

/**
 * What a coded block's script reaches a document through. The script names
 * tables and fields as its block wires them and is answered in those names,
 * so it reads the fields it is wired to, of the tables it is wired to, and
 * changes records of those tables and nothing else. Everything a script sends
 * arrives here as something nobody checked, and is checked here.
 */

/** A field as a script is told of it, under the name the script calls it. */
export interface CodedField {
  /** What people call it. */
  name: string
  kind: FieldKind
  choices?: { id: string; name: string }[]
  /** On a reference field: what the script calls the table it points at, where the block is wired to that table. */
  target?: string
  several?: true
}

export interface CodedStructure {
  /** The tables the block is wired to that are still there, by what the script calls each. */
  tables: Record<string, { name: string; fields: Record<string, CodedField> }>
  /** The record the block is handed where it sits inside a record block. */
  record: string | null
  readOnly: boolean
}

/** A record as a script reads it: what it holds in the fields the block is wired to, by what the script calls each. */
export interface CodedRecord {
  id: string
  values: Record<string, unknown>
  due?: Record<string, string | null>
  outcomes?: Record<string, unknown>
  unfit?: Record<string, unknown>
  conflicts?: Record<string, unknown>
}

export interface CodedContext {
  record?: string
  /** Whether nothing can be changed from here: the block only shows, or the document cannot be changed where it is drawn. */
  readOnly?: boolean
  /** Put a question to the person in front of the block and say whether they agreed. Without it nobody is there to agree. */
  ask?: (question: string) => boolean
  /** What to call a writer the document records, as the app calls them. Without it every writer reads as unknown. */
  nameOf?: (writer: string) => string
}

interface WiredTable {
  id: string
  name: string
  nameBy?: string
  /** By what the script calls each. */
  fields: Map<string, FieldStructure>
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const quoted = (names: Iterable<string>) => [...names].map((name) => `"${name}"`).join(', ') || 'nothing'

// The changes a script can ask for: all of them to records, none to tables, fields or blocks.
const RECORD_OPS = ['add_record', 'set_values', 'move_record', 'delete_record', 'count', 'add_link', 'remove_link', 'set_outcome', 'clear_outcome']

export function codedChannel(data: Channel, uses: Record<string, Wire>, context: CodedContext = {}): { structure(): CodedStructure; answer(call: unknown, args: unknown): unknown } {
  const wired = (): Map<string, WiredTable> => {
    const tables = data.structure().tables
    const found = new Map<string, WiredTable>()
    for (const [name, wire] of Object.entries(uses)) {
      const table = tables.find((each) => each.id === wire.table)
      if (!table) continue
      const fields = new Map<string, FieldStructure>()
      for (const [called, id] of Object.entries(wire.fields ?? {})) {
        const field = table.fields.find((each) => each.id === id)
        if (field) fields.set(called, field)
      }
      found.set(name, { id: table.id, name: table.name, ...(table.nameBy === undefined ? {} : { nameBy: table.nameBy }), fields })
    }
    return found
  }

  const structure = (): CodedStructure => {
    const tables = wired()
    const calledBy = new Map([...tables].map(([name, table]) => [table.id, name]))
    return {
      tables: Object.fromEntries(
        [...tables].map(([name, table]) => [
          name,
          {
            name: table.name,
            fields: Object.fromEntries(
              [...table.fields].map(([called, field]): [string, CodedField] => [
                called,
                {
                  name: field.name,
                  kind: field.kind,
                  ...(field.choices ? { choices: field.choices } : {}),
                  ...(field.target !== undefined && calledBy.has(field.target) ? { target: calledBy.get(field.target)! } : {}),
                  ...(field.several ? { several: true as const } : {}),
                },
              ]),
            ),
          },
        ]),
      ),
      record: context.record ?? null,
      readOnly: context.readOnly === true,
    }
  }

  const tableCalled = (tables: Map<string, WiredTable>, name: unknown): WiredTable => {
    const table = typeof name === 'string' ? tables.get(name) : undefined
    if (!table) throw new OperationError(`${typeof name === 'string' ? `"${name}"` : 'that'} is not a table this block is wired to: it is wired to ${quoted(tables.keys())}`)
    return table
  }

  const fieldCalled = (table: WiredTable, name: unknown): FieldStructure => {
    const field = typeof name === 'string' ? table.fields.get(name) : undefined
    if (!field) throw new OperationError(`${typeof name === 'string' ? `"${name}"` : 'that'} is not a field this block is wired to in the table ${table.name || 'Untitled'}: it is wired to ${quoted(table.fields.keys())}`)
    return field
  }

  const translated = (table: WiredTable, record: ReadRecord): CodedRecord => {
    const named = <T>(held: Record<string, T> | undefined): Record<string, T> | undefined => {
      if (!held) return undefined
      const kept: Record<string, T> = {}
      for (const [called, field] of table.fields) if (held[field.id] !== undefined) kept[called] = held[field.id]!
      return Object.keys(kept).length > 0 ? kept : undefined
    }
    // A candidate carries its writer's name beside the id, as an agent reads it.
    const conflicts = record.conflicts && Object.fromEntries(Object.entries(record.conflicts).map(([field, candidates]) => [field, candidates.map((each) => ({ ...each, name: context.nameOf?.(each.by) ?? UNKNOWN_NAME }))]))
    const extra = { due: named(record.due), outcomes: named(record.outcomes), unfit: named(record.unfit), conflicts: named(conflicts) }
    return { id: record.id, values: named(record.values) ?? {}, ...Object.fromEntries(Object.entries(extra).filter(([, held]) => held !== undefined)) }
  }

  const read = (args: unknown): CodedRecord[] => {
    if (!isObject(args)) throw new OperationError('read takes the name of a table this block is wired to')
    const table = tableCalled(wired(), args.table)
    return data.read({ table: table.id }).map((record) => translated(table, record))
  }

  const change = (args: unknown): Created[] => {
    if (context.readOnly) throw new OperationError('nothing can be changed from this block here')
    if (!Array.isArray(args) || args.length === 0) throw new OperationError('give at least one change')
    const tables = wired()
    // Which wired table each record is in, read once for the whole list and only when a change names a record.
    let held: Map<string, { table: WiredTable; record: ReadRecord }> | undefined
    const made = new Map<string, WiredTable>()
    const holding = (id: unknown): { table: WiredTable; record?: ReadRecord } => {
      if (typeof id === 'string' && made.has(id)) return { table: made.get(id)! }
      if (!held) {
        held = new Map()
        for (const table of tables.values()) for (const record of data.read({ table: table.id })) held.set(record.id, { table, record })
      }
      const found = typeof id === 'string' ? held.get(id) : undefined
      if (!found) throw new OperationError(`${typeof id === 'string' ? `record ${id}` : 'that record'} is not in a table this block is wired to`)
      return found
    }
    const values = (table: WiredTable, given: unknown): Record<string, unknown> => {
      if (given === undefined) return {}
      if (!isObject(given)) throw new OperationError('"values" is an object of field names and what each is set to')
      return Object.fromEntries(Object.entries(given).map(([called, value]) => [fieldCalled(table, called).id, value]))
    }

    const list = args.map((raw, at): Record<string, unknown> => {
      try {
        if (!isObject(raw) || typeof raw.op !== 'string') throw new OperationError('a change is an object with an "op"')
        if (!RECORD_OPS.includes(raw.op)) throw new OperationError(`a coded block cannot make "${raw.op}": it changes records and nothing else`)
        if (raw.op === 'add_record') {
          const table = tableCalled(tables, raw.table)
          if (typeof raw.as === 'string') made.set(`@${raw.as}`, table)
          return { op: raw.op, table: table.id, values: values(table, raw.values), ...(typeof raw.as === 'string' ? { as: raw.as } : {}) }
        }
        if (raw.op === 'add_link' || raw.op === 'remove_link') {
          const { table } = holding(raw.from)
          return { op: raw.op, field: fieldCalled(table, raw.field).id, from: raw.from, to: raw.to }
        }
        const { table } = holding(raw.record)
        switch (raw.op) {
          case 'set_values':
            return { op: raw.op, record: raw.record, values: values(table, raw.values) }
          case 'move_record':
            return { op: raw.op, record: raw.record, index: raw.index, ...(raw.among === undefined ? {} : { among: raw.among }), ...(raw.nestBy === undefined ? {} : { nestBy: fieldCalled(table, raw.nestBy).id }) }
          case 'delete_record':
            return { op: raw.op, record: raw.record }
          case 'count':
            return { op: raw.op, record: raw.record, field: fieldCalled(table, raw.field).id, by: raw.by }
          default: {
            const { op, record, field, ...rest } = raw
            return { ...rest, op, record, field: fieldCalled(table, field).id }
          }
        }
      } catch (refused) {
        if (refused instanceof OperationError) throw new OperationError(`change ${at}: ${refused.message}`)
        throw refused
      }
    })

    // Whether what the changes do beyond themselves is meant is for the person in front of the block to say, never the script.
    const created = changeAsking(data, list as unknown as Change[], (consequences) => context.ask?.(question(consequences)) ?? false)
    if (created === null) throw new OperationError('nothing was changed: it would take with it something users filled in, and the user asked chose to keep it')
    return created
  }

  return {
    structure,
    answer(call, args) {
      if (call === 'read') return read(args)
      if (call === 'change') return change(args)
      throw new OperationError('a coded block reads and changes: it can ask for nothing else')
    },
  }
}
