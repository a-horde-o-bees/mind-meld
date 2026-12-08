import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addField, addTable, deleteField, renameTable, setNameField } from './records'
import { addBlock, blockText, changeBlock, moveBlock } from './blocks'
import { blockKey, levelKey, shapeChanges, tableKey } from './shape-diff'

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

  it('names a block that is new, set differently or moved, and not one left alone', () => {
    const doc = shaped()
    const people = addTable(doc, 'People').id
    const kept = addBlock(doc, { kind: 'table', of: people }).id
    const changed = addBlock(doc, { kind: 'list', of: people }).id
    const stack = addBlock(doc, { kind: 'stack' }).id
    const moved = addBlock(doc, { kind: 'text' }).id
    const before = copyOf(doc)
    changeBlock(doc, changed, { search: true })
    moveBlock(doc, moved, { in: stack })
    const added = addBlock(doc, { kind: 'tabs' }).id
    const keys = shapeChanges(before, doc)
    expect(keys.filter((key) => key.startsWith('block/')).sort()).toEqual([blockKey(changed), blockKey(moved), blockKey(added)].sort())
    expect(keys).not.toContain(blockKey(kept))
  })

  it('leaves the words typed into a text block to the text', () => {
    const doc = shaped()
    const text = addBlock(doc, { kind: 'text', editable: true }).id
    const before = copyOf(doc)
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText('Hello')])
    blockText(doc, text).insert(0, [paragraph])
    expect(shapeChanges(before, doc)).toEqual([])
  })

  it("names a level whose records are named by another field", () => {
    const doc = shaped()
    const other = addField(doc, { name: 'Nickname', kind: 'text', parent: null })
    const before = copyOf(doc)
    setNameField(doc, null, other.id)
    expect(shapeChanges(before, doc)).toEqual(expect.arrayContaining([levelKey(null)]))
  })

  it('leaves a name that only followed its field to the field', () => {
    const doc = new Y.Doc()
    const before = copyOf(doc)
    const first = addField(doc, { name: 'Name', kind: 'text', parent: null })
    expect(shapeChanges(before, doc)).not.toContain(levelKey(null))
    addField(doc, { name: 'Nickname', kind: 'text', parent: null })
    const both = copyOf(doc)
    deleteField(doc, first.id)
    expect(shapeChanges(both, doc)).not.toContain(levelKey(null))
  })
})
