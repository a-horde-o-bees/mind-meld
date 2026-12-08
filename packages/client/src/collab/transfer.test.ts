import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { adoptItem, createItem, listItems } from './collection-index'
import { addBlock, listBlocks } from './blocks'
import { addTable, richText, setValue } from './records'
import { addField, addRecord, listFields, listRecords } from './things'
import { fragmentText } from './rich-text'
import { seedCopy } from './transfer'

describe('copying a document', () => {
  it('carries fields, records, blocks and text, and then goes its own way', () => {
    const source = new Y.Doc()
    const name = addField(source, { name: 'Name', kind: 'text' })
    const notes = addField(source, { name: 'Notes', kind: 'richtext' })
    const record = addRecord(source, { values: { [name.id]: 'Milk' } })
    addBlock(source, { kind: 'table', name: 'Mine', of: addTable(source, 'Things').id })
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText('two litres')])
    richText(source, record.id, notes.id).insert(0, [paragraph])

    const copy = new Y.Doc()
    seedCopy(source, copy)
    expect(listFields(copy).map((field) => field.name)).toEqual(['Name', 'Notes'])
    expect(listRecords(copy)[0]!.values[name.id]).toBe('Milk')
    expect(listBlocks(copy).map((block) => block.name)).toEqual(['Mine'])
    expect(fragmentText(richText(copy, record.id, notes.id))).toContain('two litres')

    setValue(copy, record.id, name.id, 'Oat milk')
    expect(listRecords(source)[0]!.values[name.id]).toBe('Milk')
  })
})

describe('moving a document between sidebar lists', () => {
  it('keeps its id, title and icon, and goes to the end of the new list', () => {
    const from = new Y.Doc()
    const to = new Y.Doc()
    createItem(to, 'doc', 'Already here', 'u1')
    const moved = createItem(from, 'doc', 'Budget', 'u1')
    adoptItem(to, moved)
    adoptItem(to, moved)
    const listed = listItems(to)
    expect(listed.map((item) => item.title)).toEqual(['Already here', 'Budget'])
    expect(listed[1]).toMatchObject({ id: moved.id, icon: moved.icon, createdBy: 'u1' })
  })
})
