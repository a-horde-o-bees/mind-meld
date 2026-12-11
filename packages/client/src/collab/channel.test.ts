import { readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { channelOf, type Change, type Channel } from './channel'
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

describe('what a removal of a table or a field would lose, as the channel counts it', () => {
  function held(): Channel {
    const doc = tasks()
    const data = channelOf(doc)
    data.change([
      { op: 'add_record', table: 'tasks', values: { title: 'Water plants' } },
      { op: 'add_record', table: 'tasks', values: { title: 'Sow seeds' } },
    ])
    return data
  }
  const refusal = (data: Channel, changes: Change[]): unknown => {
    try {
      data.change(changes)
    } catch (error) {
      return error
    }
    return undefined
  }

  it('refuses to delete a table or a field that holds filled-in records, counting them, and makes neither', () => {
    const data = held()
    const table = refusal(data, [{ op: 'delete_table', table: 'tasks' }])
    expect(table).toBeInstanceOf(LossRefusal)
    expect((table as LossRefusal).loss).toEqual({ records: 2, belonging: 0, values: 0, stopped: [] })
    const field = refusal(data, [{ op: 'delete_field', field: 'title' }])
    expect(field).toBeInstanceOf(LossRefusal)
    expect((field as LossRefusal).loss).toEqual({ records: 0, belonging: 0, values: 2, stopped: [] })
    expect(data.schema().tables.map((each) => each.fields.length)).toEqual([2])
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

// What a module takes from the collab modules, `at` being how it names them: the values it imports from each, by
// module, leaving out types. Anything that would take a module whole, load one as it runs, or name one in a way not
// read as an import fails the reading.
function collabIn(source: string, at = '../collab/'): Record<string, string[]> {
  if (/\bimport\s*\(|\brequire\s*\(/.test(source)) throw new Error('it loads a module as it runs')
  const quoted = `'${at.replace(/[./]/g, (char) => `\\${char}`)}`
  const found: Record<string, string[]> = {}
  let read = 0
  for (const [, clause, from] of source.matchAll(new RegExp(`\\b(?:import|export)\\s+([\\w\\s{},*$]*?)\\s*from\\s*${quoted}([^']+)'`, 'g'))) {
    read += 1
    if (/^type\s/.test(clause!)) continue
    const named = /^\{([^}]*)\}$/.exec(clause!.trim())
    if (!named) throw new Error(`it takes all of collab/${from}: ${clause}`)
    const values = named[1]!
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== '' && !/^type\s/.test(name))
      .map((name) => name.split(/\s+as\s+/)[0]!)
    if (values.length > 0) found[from!] = [...(found[from!] ?? []), ...values].sort()
  }
  // Every mention of a collab module is an import read above, so none is missed by its being written another way.
  const mentioned = source.match(new RegExp(quoted, 'g'))?.length ?? 0
  if (mentioned !== read) throw new Error(`it names a collab module ${mentioned} times and ${read} were read as imports`)
  return found
}

const collabTaken = (file: string, at?: string) => collabIn(readFileSync(new URL(file, import.meta.url), 'utf8'), at)

// Where a component reaches a Yjs document's storage itself, past any module: taking a type out of it, or listening to it.
const reachesStorage = (file: string): string[] => readFileSync(new URL(file, import.meta.url), 'utf8').match(/\.(getMap|getArray|getText|getXmlFragment|observe|observeDeep)\(|\.on\('update'|^import (?!type)[^\n]*from 'yjs'/gm) ?? []

describe('the views and panels that read a document only through the channel', () => {
  it('take nothing from the collab modules that reads or writes a document: the conflicts, the filters, a coded block\'s wiring and the view menu', () => {
    // Each takes types alone, or what works out from what was read, so it is handed a reading and nothing else.
    expect(collabTaken('../components/ConflictsPanel.tsx')).toEqual({})
    expect(collabTaken('../components/Filters.tsx')).toEqual({})
    expect(collabTaken('../components/CodedSetup.tsx')).toEqual({})
    expect(collabTaken('../components/ViewMenu.tsx')).toEqual({ outline: ['openingBlocks', 'openingName', 'openingOn'] })
    // Proof the reading finds imports, so an empty answer is not a pass: each of these four still takes types.
    for (const file of ['ConflictsPanel', 'Filters', 'CodedSetup', 'ViewMenu']) expect(readFileSync(new URL(`../components/${file}.tsx`, import.meta.url), 'utf8')).toMatch(/import type \{ Reading \} from '\.\.\/collab\/reading'/)
  })

  it('take nothing from the collab modules that reads or writes a document: the blocks editor', () => {
    expect(collabTaken('../components/BlocksEditor.tsx')).toEqual({
      // A text block's words are typed into where they are kept.
      blocks: ['blockText'],
      outline: ['blocksIn', 'countInside', 'fitsIn', 'handedIn', 'holdersFor', 'many', 'offers', 'openingBlocks', 'openingName', 'outlineBlocks', 'opensTargets', 'recordBlockOf', 'rewiring', 'throughFields'].sort(),
      operations: ['OperationError'],
      // nests takes a field, not a document.
      records: ['SchemaError', 'nests'],
      'shape-diff': ['blockKey'],
    })
  })

  it('take nothing from the collab modules that reads or writes a document: saved blocks, but for the index and where a block was placed from', () => {
    expect(collabTaken('../components/SavedBlocks.tsx')).toEqual({
      // Saved blocks are kept in a collection's index, which is not a document and has no channel.
      hooks: ['useYValue'],
      operations: ['OperationError'],
      outline: ['fieldsFor', 'matchFields', 'matchSlots', 'unfilled'],
      records: ['SchemaError'],
      'saved-blocks': [
        // Take no document.
        'calledAs',
        'canMake',
        'exactFilling',
        'hasCode',
        'newerFor',
        // The index's own reads and writes.
        'deleteKept',
        'keepBlock',
        'keepOver',
        'listKept',
        // Where a block was placed from, and a text block's own words that saving one takes, are not carried by the channel.
        'copyOf',
        'liftBlock',
        'originOf',
      ].sort(),
    })
  })

  it('take nothing from the collab modules that reads or writes a document: the frame of the document around its blocks, and the blocks', () => {
    expect(collabTaken('../components/RecordsView.tsx')).toEqual({
      // Formatted text is typed into where it is kept: a text block's words, a record's formatted text and what either holds.
      blocks: ['blockText', 'hasShape'].sort(),
      'rich-text': ['fragmentText'],
      channel: ['channelOf'],
      // The collection's index, which is not a document, takes the icon of a starting shape.
      'collection-index': ['updateItem'],
      colours: ['paint'],
      // Who just changed what, and when the document was last edited, come with each change as it arrives, not from a read.
      highlights: ['GLOW_MS', 'showIn'],
      hooks: ['useGlows'],
      'last-edit': ['useLastEdit'],
      operations: ['LossRefusal'],
      outline: ['blocksIn', 'openingBlocks', 'openingOn', 'recordBlockOf'],
      'read-only': ['ReadOnlyProvider', 'useReadOnly'],
      reading: ['readingOf'],
      // duplicates, holds, inTable and nests take no document. The channel does not carry the rest: formatted text where it is
      // typed, the name remembered for someone who left, and, with hasShape, whether a document nobody has given a shape
      // holds a field or a record outside any table.
      records: ['duplicates', 'holds', 'inTable', 'listRecords', 'nests', 'rememberedName', 'richText'],
      templates: ['BASIC', 'iconAfter'],
      version: ['movedAmong', 'sameValue', 'useVersion', 'withGone'],
    })
  })

  it('take nothing from the collab modules that reads or writes a document: the shape panel', () => {
    expect(collabTaken('../components/ShapePanel.tsx')).toEqual({
      channel: ['channelOf'],
      operations: ['LossRefusal', 'OperationError'],
      outline: ['calculationSources'],
      // All but lossOf take no document. The question before deleting a table or a field counts what would be lost, and the
      // channel says that only by refusing the delete, which a delete that loses nothing is not.
      records: ['CHANGEABLE_KINDS', 'FIELD_KINDS', 'canBeUnique', 'canChangeKind', 'lossOf'],
      'shape-diff': ['levelKey', 'tableKey'],
    })
  })

  it('reach no document past the modules: none takes a part of one or listens to it, but for the index of saved blocks', () => {
    for (const file of ['ConflictsPanel', 'Filters', 'CodedSetup', 'ViewMenu', 'BlocksEditor', 'RecordsView', 'ShapePanel']) expect(reachesStorage(`../components/${file}.tsx`)).toEqual([])
    expect(reachesStorage('../components/SavedBlocks.tsx')).toEqual(['.getMap(', '.getMap('])
  })

  it('work out what they show from what was read with modules that reach no document', () => {
    expect(readFileSync(new URL('./outline.ts', import.meta.url), 'utf8')).not.toMatch(/Y\.Doc|'yjs'/)
    expect(reachesStorage('./outline.ts')).toEqual([])
    // A field's nesting and the error a refused block throws take no document. Proof the reading finds imports, so an empty answer is not a pass.
    expect(collabTaken('./outline.ts', './')).toEqual({ records: ['SchemaError', 'nests'] })
  })

  it('cannot slip a read past the reading: a module taken whole, loaded as it runs or named another way is refused', () => {
    expect(collabIn("import { type Field, listFields } from '../collab/records'\nimport type { Reading } from '../collab/reading'")).toEqual({ records: ['listFields'] })
    expect(() => collabIn("import * as records from '../collab/records'")).toThrow('takes all of collab/records')
    expect(() => collabIn("import records from '../collab/records'")).toThrow('takes all of collab/records')
    expect(() => collabIn("import { getField } from '../collab/outline'\nconst records = await import('../collab/records')")).toThrow('loads a module as it runs')
    expect(() => collabIn("import { getField } from '../collab/outline'\nimport {\n  // the one that reads\n  listFields,\n} from '../collab/records'")).toThrow('names a collab module 2 times and 1 were read')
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
