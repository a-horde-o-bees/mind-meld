import { readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { channelOf } from './channel'
import { LossRefusal, OperationError } from './operations'
import { addField, addTable, setFieldOwned, setFieldTarget } from './records'

function tasks(): Y.Doc {
  const doc = new Y.Doc()
  addTable(doc, 'Tasks', 'tasks')
  addField(doc, { id: 'title', name: 'Task', kind: 'text', parent: 'tasks' })
  addField(doc, { id: 'who', name: 'Who', kind: 'person', parent: 'tasks' })
  return doc
}

describe('the channel a block reaches a document through', () => {
  it('reads and changes records as the typed layer does', () => {
    const data = channelOf(tasks())
    const [made] = data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Water plants' } }])
    data.change([{ op: 'set_values', record: made!.id, values: { title: 'Water the plants' } }])
    expect(data.read({ table: 'tasks' })).toEqual([{ id: made!.id, values: { title: 'Water the plants' } }])
    expect(data.schema().tables.map((table) => table.name)).toEqual(['Tasks'])
  })

  it('makes a list of changes whole or not at all', () => {
    const data = channelOf(tasks())
    expect(() =>
      data.change([
        { op: 'add_record', table: 'tasks', values: { title: 'Kept only if the next is' } },
        { op: 'set_values', record: 'nobody', values: { title: 'x' } },
      ]),
    ).toThrow(OperationError)
    expect(data.read({ table: 'tasks' })).toEqual([])
  })

  it('refuses a delete that takes filled-in records with it, counting them, until the change says it knows', () => {
    const doc = tasks()
    addField(doc, { id: 'part', name: 'Part of', kind: 'reference', parent: 'tasks' })
    setFieldTarget(doc, 'part', 'tasks')
    setFieldOwned(doc, 'part', true)
    const data = channelOf(doc)
    const [whole] = data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Garden' } }])
    data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Water plants', part: whole!.id } }])
    let refused: unknown
    try {
      data.change([{ op: 'delete_record', record: whole!.id }])
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(LossRefusal)
    expect((refused as LossRefusal).loss).toMatchObject({ records: 1, values: 0 })
    expect(data.read({ table: 'tasks' })).toHaveLength(2)
    data.change([{ op: 'delete_record', record: whole!.id, confirm: true }])
    expect(data.read({ table: 'tasks' })).toEqual([])
  })

  it('changes the shape too, refusing to delete a choice records hold, counting them, until the change says it knows', () => {
    const data = channelOf(tasks())
    const [, urgent] = data.change([
      { op: 'add_field', table: 'tasks', name: 'Priority', kind: 'choice', as: 'priority' },
      { op: 'change_field', field: '@priority', name: 'Urgency', index: 0 },
      { op: 'add_choice', field: '@priority', name: 'Urgent', as: 'urgent' },
      { op: 'add_record', table: 'tasks', values: { '@priority': '@urgent' } },
    ])
    let refused: unknown
    try {
      data.change([{ op: 'delete_choice', choice: urgent!.id }])
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(LossRefusal)
    expect((refused as LossRefusal).loss).toMatchObject({ records: 0, values: 1 })
    expect(data.schema().tables[0]!.fields[0]).toMatchObject({ name: 'Urgency', choices: [{ id: urgent!.id }] })
    data.change([{ op: 'delete_choice', choice: urgent!.id, confirm: true }])
    expect(data.schema().tables[0]!.fields[0]).toMatchObject({ name: 'Urgency', choices: [] })
  })

  it('asks who is in the collection at each change, not when it was made', () => {
    const people: Record<string, string> = {}
    const data = channelOf(tasks(), () => ({ people }))
    expect(() => data.change([{ op: 'add_record', table: 'tasks', values: { who: 'u1' } }])).toThrow('member of this collection')
    people.u1 = 'Ana'
    data.change([{ op: 'add_record', table: 'tasks', values: { who: 'u1' } }])
    expect(data.read({ table: 'tasks' }).map((record) => record.values.who)).toEqual(['u1'])
  })
})

describe('watching a document through its channel', () => {
  it('is told of every change, its own and anyone else\'s, until it stops watching', () => {
    const doc = tasks()
    const data = channelOf(doc)
    let told = 0
    const stop = data.watch(() => (told += 1))
    data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Mine' } }])
    expect(told).toBe(1)
    // Someone else's change arrives as an update from their copy.
    const theirs = new Y.Doc()
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc))
    channelOf(theirs).change([{ op: 'add_record', table: 'tasks', values: { title: 'Theirs' } }])
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(doc)))
    expect(told).toBe(2)
    stop()
    data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Unheard' } }])
    expect(told).toBe(2)
  })
})

// What a module takes from one of the collab modules, by the names it imports.
const taken = (file: string, from = 'records'): string[] => {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const found = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from '\\.\\./collab/${from}'`).exec(source)
  return (found?.[1] ?? '').split(',').map((name) => name.trim().replace(/^type\s+/, '')).filter((name) => name !== '')
}

// countUnfit only reads, so of the names that start with count only countBy writes.
const writes = (names: string[]) => names.filter((name) => /^(add|set|change|delete|remove|move|rename|place|replace|keep|clear|settle|flag|apply|restore)[A-Z]|^(countBy|rewire)$/.test(name))

// Saved blocks are kept in a collection's index, which is not a document and has no channel.
const INDEX_WRITES = ['keepBlock', 'keepOver', 'deleteKept']

describe('the views that draw blocks', () => {
  it('change records only through the channel: they take nothing from record storage that writes', () => {
    const names = taken('../components/RecordsView.tsx')
    // Proof the import was found, so an empty answer is not a pass.
    expect(names).toContain('listRecords')
    expect(writes(names)).toEqual([])
  })

  it('read tables, fields, choices and records only through the channel', () => {
    const names = taken('../components/RecordsView.tsx').filter((name) => /^[a-z]/.test(name))
    // What is left either takes no document (duplicates, holds, inTable, nests) or reads what the channel does not
    // carry: formatted text where it is typed, the name remembered for someone who left, and whether a document
    // nobody has given a shape holds a record of its own.
    expect(names.sort()).toEqual(['duplicates', 'holds', 'inTable', 'listRecords', 'nests', 'rememberedName', 'richText'])
  })
})

describe('the panels that change a document\'s shape and settle its conflicts', () => {
  it('change it only through the channel: they take nothing that writes from record storage or the conflicts it flags', () => {
    const shape = taken('../components/ShapePanel.tsx')
    const conflicts = taken('../components/ConflictsPanel.tsx')
    const collisions = taken('../components/ConflictsPanel.tsx', 'collisions')
    // Proof each import was found, so an empty answer is not a pass.
    expect(shape).toContain('listFields')
    expect(conflicts).toContain('listConflicts')
    expect(collisions).toContain('listCollisions')
    expect([...writes(shape), ...writes(conflicts), ...writes(collisions)]).toEqual([])
  })
})

describe('the editors of blocks and of saved blocks', () => {
  it('change a document only through the channel: they take nothing that writes one from blocks or saved blocks', () => {
    const editor = taken('../components/BlocksEditor.tsx', 'blocks')
    const shelf = taken('../components/SavedBlocks.tsx', 'saved-blocks')
    const shelfBlocks = taken('../components/SavedBlocks.tsx', 'blocks')
    // Proof each import was found, so an empty answer is not a pass.
    expect(editor).toContain('listBlocks')
    expect(shelf).toContain('originOf')
    expect(shelfBlocks).toContain('getBlock')
    expect(writes(shelf).sort()).toEqual([...INDEX_WRITES].sort())
    expect([...writes(editor), ...writes(shelfBlocks)]).toEqual([])
  })
})

describe('the history and the choice of a starting shape', () => {
  it('change a document only through the channel: history takes no restore, and the starter chooser no template, that writes', () => {
    const history = taken('../components/HistoryView.tsx', 'restore')
    const starters = taken('../components/RecordsView.tsx', 'templates')
    // Proof each import was found, so an empty answer is not a pass. Why a restore cannot be made is a read, which disables its button.
    expect(history).toContain('fieldBlocked')
    expect(starters).toContain('BASIC')
    expect([...writes(history), ...writes(starters)]).toEqual([])
  })
})

// Every module under src apart from tests, with the names it takes from each module it imports or re-exports from, that module given by its path under src.
const SRC = new URL('../', import.meta.url)
const imports = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split('\\').join('/'))
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .flatMap((file) => {
    const source = readFileSync(new URL(file, SRC), 'utf8')
    const from = (spec: string) => (spec.startsWith('.') ? posix.join(posix.dirname(file), spec) : spec)
    const named = [...source.matchAll(/(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'([^']+)'/g)].map((found) => ({
      file,
      from: from(found[2]!),
      names: found[1]!.split(',').map((name) => name.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!).filter((name) => name !== ''),
    }))
    const whole = [...source.matchAll(/(?:import|export)\s+\*(?:\s+as\s+\w+)?\s+from\s*'([^']+)'/g)].map((found) => ({ file, from: from(found[1]!), names: ['*'] }))
    return [...named, ...whole]
  })

// The modules that take `name` from `module`, a module that takes all of it included.
const importers = (name: string, module: string): string[] =>
  [...new Set(imports.filter((each) => each.from === module && (each.names.includes(name) || each.names.includes('*'))).map((each) => each.file))].sort()

describe('filling a document directly, which is done only as it is made', () => {
  it('is reached only from making a document and from the channel: nothing else takes a fill', () => {
    // Proof the scan finds the modules that take a fill, and reads the components, so an empty answer is not a pass.
    expect(importers('applyTemplate', 'collab/templates')).toContain('collab/operations.ts')
    expect(importers('applyShape', 'collab/templates')).toContain('collab/transfer.ts')
    expect(importers('starterOf', 'collab/transfer')).toContain('components/NewDocumentMenu.tsx')

    expect(importers('applyTemplate', 'collab/templates').filter((file) => !['collab/operations.ts', 'collab/transfer.ts'].includes(file))).toEqual([])
    expect(importers('applyShape', 'collab/templates').filter((file) => file !== 'collab/transfer.ts')).toEqual([])
    expect(importers('seedCopy', 'collab/transfer')).toEqual([])
  })
})

describe('a change the channel refuses', () => {
  it('says which change of the list it was, and carries the reason alone for a person', () => {
    const data = channelOf(tasks())
    let refused: unknown
    try {
      data.change([{ op: 'add_record', table: 'tasks' }, { op: 'change_block', block: 'nowhere', set: { name: 'x' } }])
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(OperationError)
    expect((refused as OperationError).message).toBe('change 1 (change_block): no block nowhere')
    expect((refused as OperationError).reason).toBe('no block nowhere')
  })

  it('carries the reason alone on a refused removal too', () => {
    const doc = tasks()
    const data = channelOf(doc)
    const [made] = data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Kept' } }])
    let refused: unknown
    try {
      data.change([{ op: 'delete_field', field: 'title' }])
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(LossRefusal)
    expect((refused as LossRefusal).message).toMatch(/^change 0 \(delete_field\): it would lose what people filled in/)
    expect((refused as LossRefusal).reason).toMatch(/^it would lose what people filled in/)
    expect(data.read({ record: made!.id })[0]!.values.title).toBe('Kept')
  })
})
