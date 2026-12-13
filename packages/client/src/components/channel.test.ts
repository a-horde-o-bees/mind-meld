import { readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { describe, expect, it } from 'vitest'

// What a module takes from one of the collab modules, by the names it imports.
const taken = (file: string, from = 'records'): string[] => {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const found = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from '(?:\\.\\./collab|@mind-meld/core/collab)/${from}'`).exec(source)
  return (found?.[1] ?? '').split(',').map((name) => name.trim().replace(/^type\s+/, '')).filter((name) => name !== '')
}

// countUnfit only reads, so of the names that start with count only countBy writes.
const writes = (names: string[]) => names.filter((name) => /^(add|set|change|delete|remove|move|rename|place|replace|save|clear|settle|apply|restore)[A-Z]|^(countBy|rewire)$/.test(name))

// What a module takes from the collab modules, `at` being the ways it names them: the values it imports from each, by
// module, leaving out types. Anything that would take a module whole, load one as it runs, or name one in a way not
// read as an import fails the reading.
function collabIn(source: string, at = ['../collab/', '@mind-meld/core/collab/']): Record<string, string[]> {
  if (/\bimport\s*\(|\brequire\s*\(/.test(source)) throw new Error('it loads a module as it runs')
  const quoted = `'(?:${at.map((each) => each.replace(/[./]/g, (char) => `\\${char}`)).join('|')})`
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

const collabTaken = (file: string, at?: string[]) => collabIn(readFileSync(new URL(file, import.meta.url), 'utf8'), at)

const STRUCTURE_SOURCE = '../../../core/src/collab/structure-source.ts'

// Where a component reaches a Yjs document's storage itself, past any module: taking a type out of it, or listening to it.
const reachesStorage = (file: string): string[] => readFileSync(new URL(file, import.meta.url), 'utf8').match(/\.(getMap|getArray|getText|getXmlFragment|observe|observeDeep)\(|\.on\('update'|^import (?!type)[^\n]*from 'yjs'/gm) ?? []

describe('the views and panels that read a document only through the channel', () => {
  it('take nothing from the collab modules that reads or writes a document: the conflicts, the filters, a coded block\'s wiring and the block menu', () => {
    // Each takes types alone, or what works out from what was read, so it is handed a reading and nothing else.
    expect(collabTaken('./ConflictsPanel.tsx')).toEqual({})
    expect(collabTaken('./Filters.tsx')).toEqual({})
    expect(collabTaken('./CodedSetup.tsx')).toEqual({})
    expect(collabTaken('./BlockMenu.tsx')).toEqual({ 'structure-source': ['openingBlocks', 'openingName', 'openingOn'] })
    // Proof the reading finds imports, so an empty answer is not a pass: each of these four still takes types.
    for (const file of ['ConflictsPanel', 'Filters', 'CodedSetup', 'BlockMenu']) expect(readFileSync(new URL(`./${file}.tsx`, import.meta.url), 'utf8')).toMatch(/import type \{ Reading \} from '@mind-meld\/core\/collab\/reading'/)
  })

  it('take nothing from the collab modules that reads or writes a document: the blocks editor', () => {
    expect(collabTaken('./BlocksEditor.tsx')).toEqual({
      // A text block's words are typed into where they are kept.
      blocks: ['blockText'],
      'structure-source': ['KIND_NAMES', 'blocksIn', 'called', 'fitsIn', 'handedIn', 'holdersFor', 'many', 'offers', 'openingBlocks', 'openingName', 'blocksTopToBottom', 'opensTargets', 'recordBlockOf', 'rewiring', 'throughFields'].sort(),
      channel: ['changeAsking'],
      // How much room the document has, kept as it changes, which the channel answers only by refusing.
      fullness: ['useRefusing'],
      operations: ['NoRoom', 'OperationError'],
      // nests takes a field, not a document.
      records: ['RefusedChange', 'nests'],
      'structure-diff': ['blockKey'],
    })
  })

  it('take nothing from the collab modules that reads or writes a document: saved blocks, but for where a block was placed from', () => {
    expect(collabTaken('./SavedBlocks.tsx')).toEqual({
      channel: ['changeAsking'],
      // Saved blocks are saved in a collection's list, reached through the collection's channel.
      contents: ['conflictedIn', 'contentsOf', 'useContents', 'useContentsConflicts', 'useContentsValue'],
      deleting: ['deleteSavedBlock'],
      // How much room the document has, kept as it changes, which the channel answers only by refusing.
      fullness: ['useRefusing'],
      operations: ['NoRoom', 'OperationError'],
      'structure-source': ['fieldsFor', 'matchFields', 'matchSlots', 'unfilled'],
      records: ['RefusedChange'],
      'saved-blocks': [
        // Take no document.
        'calledAs',
        'canMake',
        'codeSavedBy',
        'exactFilling',
        'hasCode',
        'newerFor',
        'saverOf',
        // Where a block was placed from, and a text block's own words that saving one takes, are not carried by the channel.
        'copyOf',
        'liftBlock',
        'originOf',
      ].sort(),
    })
  })

  it('take nothing from the collab modules that reads or writes a document: the frame of the document around its blocks, and the blocks', () => {
    expect(collabTaken('./RecordsView.tsx')).toEqual({
      // Formatted text is typed into where it is kept: a text block's words, a record's formatted text and what either holds.
      blocks: ['blockText', 'hasStructure'].sort(),
      'rich-text': ['fragmentText'],
      channel: ['changeAsking', 'channelOf'],
      colours: ['nobody', 'paint'],
      // The collection's channel takes the icon of a template.
      contents: ['contentsOf'],
      // Whether the collection is full, which a document cannot say of itself.
      docs: ['contextFor'],
      // How much room the document has, kept as it changes, which the channel answers only by refusing.
      fullness: ['useRefusing'],
      // Who just changed what, and when the document was last edited, come with each change as it arrives, not from a read.
      highlights: ['GLOW_MS', 'showIn'],
      hooks: ['useGlows'],
      'last-edit': ['useLastEdit'],
      // Who a person field may name: the collection's members, read online through the collection's channel.
      online: ['onlineOf'],
      // Why the collection's channel refused the icon of a template.
      operations: ['OperationError'],
      'structure-source': ['blocksIn', 'openingBlocks', 'openingOn', 'recordBlockOf'],
      'read-only': ['ReadOnlyProvider', 'useReadOnly'],
      reading: ['readingOf'],
      // duplicates, holds, inTable and nests take no document. The channel does not carry the rest: formatted text where it is
      // typed, the name remembered for someone who left, and, with hasStructure, whether a document nobody has given a structure
      // holds a field or a record outside any table.
      records: ['duplicates', 'holds', 'inTable', 'listRecords', 'nests', 'rememberedName', 'richText'],
      templates: ['BASIC', 'iconAfter'],
      version: ['movedAmong', 'sameValue', 'useVersion', 'withGone'],
    })
  })

  it('take nothing from the collab modules that reads or writes a document: the structure panel', () => {
    expect(collabTaken('./StructurePanel.tsx')).toEqual({
      channel: ['changeAsking', 'channelOf'],
      docs: ['contextFor'],
      // How much room the document has, kept as it changes, which the channel answers only by refusing.
      fullness: ['useRefusing'],
      operations: ['NoRoom', 'OperationError'],
      'structure-source': ['calculationSources'],
      // None takes a document.
      records: ['CHANGEABLE_KINDS', 'FIELD_KINDS', 'canBeUnique', 'canChangeKind'],
      'structure-diff': ['levelKey', 'tableKey'],
    })
  })

  it('take nothing from the collab modules that reads or writes a document: history', () => {
    expect(collabTaken('./HistoryView.tsx')).toEqual({
      channel: ['channelOf'],
      // The collection's list, which is not a document, is told the document changed.
      'collection-list': ['touchListed'],
      colours: ['createColours', 'paint'],
      docs: ['contextFor', 'roomFor'],
      // How much room the document has, kept as it changes, which the channel answers only by refusing.
      fullness: ['useRefusing'],
      // The download only fetches the history the walk is made from.
      'history-download': ['downloadHistory'],
      // The walk makes each version a copy of the document from the history the server sends, which is handed on to be shown and read through its own channel.
      'history-walk': ['barHeight', 'glowsOf', 'madeOn', 'namedWriters', 'openWalk'],
      operations: ['NoRoom', 'OperationError'],
      // The version copies are held read-only and carried to the views that show them.
      'read-only': ['ReadOnlyProvider', 'useReadOnlyGuard'],
      reading: ['readingOf'],
      // The channel does not carry the name remembered for someone who left.
      records: ['rememberedName'],
      standing: ['standingHandle'],
      version: ['VersionProvider'],
    })
  })

  it('reach no document past the modules: none takes a part of one or listens to it', () => {
    for (const file of ['ConflictsPanel', 'Filters', 'CodedSetup', 'BlockMenu', 'BlocksEditor', 'RecordsView', 'StructurePanel', 'HistoryView', 'SavedBlocks']) expect(reachesStorage(`./${file}.tsx`)).toEqual([])
  })

  it('work out what they show from what was read with modules that reach no document', () => {
    expect(readFileSync(new URL(STRUCTURE_SOURCE, import.meta.url), 'utf8')).not.toMatch(/Y\.Doc|'yjs'/)
    expect(reachesStorage(STRUCTURE_SOURCE)).toEqual([])
    // A field's nesting and the error a refused block throws take no document. Proof the reading finds imports, so an empty answer is not a pass.
    expect(collabTaken(STRUCTURE_SOURCE, ['./'])).toEqual({ records: ['RefusedChange', 'nests'] })
  })

  it('cannot slip a read past the reading: a module taken whole, loaded as it runs or named another way is refused', () => {
    expect(collabIn("import { type Field, listFields } from '@mind-meld/core/collab/records'\nimport type { Reading } from '@mind-meld/core/collab/reading'\nimport { useYValue } from '../collab/hooks'")).toEqual({ records: ['listFields'], hooks: ['useYValue'] })
    expect(() => collabIn("import * as records from '@mind-meld/core/collab/records'")).toThrow('takes all of collab/records')
    expect(() => collabIn("import records from '@mind-meld/core/collab/records'")).toThrow('takes all of collab/records')
    expect(() => collabIn("import * as hooks from '../collab/hooks'")).toThrow('takes all of collab/hooks')
    expect(() => collabIn("import { getField } from '@mind-meld/core/collab/structure-source'\nconst records = await import('@mind-meld/core/collab/records')")).toThrow('loads a module as it runs')
    expect(() => collabIn("import { getField } from '@mind-meld/core/collab/structure-source'\nimport {\n  // the one that reads\n  listFields,\n} from '@mind-meld/core/collab/records'")).toThrow('names a collab module 2 times and 1 were read')
  })
})

describe('the history and the choice of a template', () => {
  it('change a document only through the channel: history takes nothing that writes, and the starter chooser no template that does', () => {
    const history = Object.values(collabTaken('./HistoryView.tsx')).flat()
    const starters = taken('./RecordsView.tsx', 'templates')
    // Proof each import was found, so an empty answer is not a pass. History restores through the channel it opens onto the live document.
    expect(history).toContain('channelOf')
    expect(starters).toContain('BASIC')
    expect([...writes(history), ...writes(starters)]).toEqual([])
  })
})

// Every module under the client's src and the document package's, apart from tests, with the names it takes from each module it imports or re-exports from, that module given by its path under packages.
const PACKAGES = new URL('../../../', import.meta.url)
const imports = ['client/src/', 'core/src/']
  .flatMap((dir) => readdirSync(new URL(dir, PACKAGES), { recursive: true, encoding: 'utf8' }).map((file) => dir + file.split('\\').join('/')))
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .flatMap((file) => {
    const source = readFileSync(new URL(file, PACKAGES), 'utf8')
    const from = (spec: string) =>
      spec.startsWith('.') ? posix.join(posix.dirname(file), spec) : spec.startsWith('@mind-meld/core/') ? `core/src/${spec.slice('@mind-meld/core/'.length)}` : spec
    const named = [...source.matchAll(/(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'([^']+)'/g)].map((found) => ({
      file,
      from: from(found[2]!),
      names: found[1]!.split(',').map((name) => name.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!).filter((name) => name !== ''),
    }))
    const whole = [...source.matchAll(/(?:import|export)\s+\*(?:\s+as\s+\w+)?\s+from\s*'([^']+)'/g)].map((found) => ({ file, from: from(found[1]!), names: ['*'] }))
    return [...named, ...whole]
  })

const TEMPLATES = 'core/src/collab/templates'

// The modules that take `name` from `module`, a module that takes all of it included.
const importers = (name: string, module: string): string[] =>
  [...new Set(imports.filter((each) => each.from === module && (each.names.includes(name) || each.names.includes('*'))).map((each) => each.file))].sort()

describe('filling a document directly, which is done only as it is made', () => {
  it('is reached only from making a document and from the channel: nothing else takes a fill', () => {
    // Proof the scan finds the modules that take a fill, and reads the components, so an empty answer is not a pass.
    expect(importers('applyTemplate', TEMPLATES)).toContain('core/src/collab/operations.ts')
    expect(importers('applyTemplateStructure', TEMPLATES)).toContain('client/src/collab/transfer.ts')
    expect(importers('starterOf', 'client/src/collab/transfer')).toContain('client/src/components/NewDocumentMenu.tsx')

    expect(importers('applyTemplate', TEMPLATES).filter((file) => !['core/src/collab/operations.ts', 'client/src/collab/transfer.ts'].includes(file))).toEqual([])
    expect(importers('applyTemplateStructure', TEMPLATES).filter((file) => file !== 'client/src/collab/transfer.ts')).toEqual([])
    expect(importers('seedCopy', TEMPLATES)).toEqual(['client/src/collab/transfer.ts'])
  })
})
