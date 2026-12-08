import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addField, addTable, renameTable, setLevel, getLevel } from './records'
import { addLens, listScreens, renameLens, setScreen } from './screens'
import { lensKey, levelKey, screenKey, shapeChanges, tableKey } from './shape-diff'

function copyOf(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}

function shaped(): Y.Doc {
  const doc = new Y.Doc()
  addField(doc, { name: 'Name', kind: 'text', parent: null })
  return doc
}

describe('telling two versions of a shape apart', () => {
  it('finds nothing between a document and a copy of it', () => {
    const doc = shaped()
    expect(shapeChanges(copyOf(doc), doc)).toEqual([])
  })

  it('names a table that is new or renamed, and not one left alone', () => {
    const doc = shaped()
    const kept = addTable(doc, 'Kept').id
    const renamed = addTable(doc, 'People').id
    const before = copyOf(doc)
    renameTable(doc, renamed, 'Customers')
    const added = addTable(doc, 'Orders').id
    const changed = shapeChanges(before, doc)
    expect(changed).toContain(tableKey(renamed))
    expect(changed).toContain(tableKey(added))
    expect(changed).not.toContain(tableKey(kept))
  })

  it('names only the view that changed, though changing one stores them all', () => {
    const doc = shaped()
    const before = copyOf(doc)
    const [first, ...rest] = listScreens(doc)
    setScreen(doc, first!.id, { ...first!.screen, name: 'Everything' })
    const changed = shapeChanges(before, doc)
    expect(changed).toContain(screenKey(first!.id))
    for (const other of rest) expect(changed).not.toContain(screenKey(other.id))
  })

  it('names no view for a new field while the views are still worked out from the fields', () => {
    const doc = shaped()
    const before = copyOf(doc)
    addField(doc, { name: 'Notes', kind: 'text', parent: null })
    expect(shapeChanges(before, doc)).toEqual([])
  })

  it('names a view that is new or renamed, and not the first one for being stored beside it', () => {
    const doc = shaped()
    const before = copyOf(doc)
    const added = addLens(doc, 'Kitchen')
    expect(shapeChanges(before, doc).filter((key) => key.startsWith('lens/'))).toEqual([lensKey(added)])
    const then = copyOf(doc)
    renameLens(doc, added, 'Front of house')
    expect(shapeChanges(then, doc)).toEqual([lensKey(added)])
  })

  it("names a level whose settings changed, under the document's own records where it has no list", () => {
    const doc = shaped()
    const before = copyOf(doc)
    setLevel(doc, null, { ...getLevel(doc, null), layout: getLevel(doc, null).layout === 'table' ? 'pages' : 'table' })
    expect(shapeChanges(before, doc)).toContain(levelKey(null))
  })
})
