import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { fragmentText } from './rich-text'
import { addChoice, addField, addLink, addRecord, deleteChoice, deleteField, deleteRecord, getRecord, listFields, listLinks, listRecords, renameField, richText, setValue } from './records'
import { fieldBlocked, recordBlocked, RESTORES, restoreField, restoreInto, restoreRecord } from './restore'

const copy = (doc: Y.Doc) => {
  const made = new Y.Doc()
  Y.applyUpdate(made, Y.encodeStateAsUpdate(doc))
  return made
}
const write = (doc: Y.Doc, record: string, field: string, text: string) => {
  const paragraph = new Y.XmlElement('paragraph')
  paragraph.insert(0, [new Y.XmlText(text)])
  const fragment = richText(doc, record, field)
  fragment.delete(0, fragment.length)
  fragment.insert(0, [paragraph])
}
const held = (doc: Y.Doc) => ({ fields: listFields(doc, null, { includeHidden: true }), records: listRecords(doc) })

function document() {
  const doc = new Y.Doc()
  const title = addField(doc, { name: 'Title', kind: 'text' }).id
  const notes = addField(doc, { name: 'Notes', kind: 'richtext' }).id
  const first = addRecord(doc, { values: { [title]: 'one' } }).id
  const second = addRecord(doc, { values: { [title]: 'two' } }).id
  write(doc, first, notes, 'as it was')
  return { doc, title, notes, first, second }
}

describe('restoring a version', () => {
  it('brings back the shape and the data the version held: values, deleted records, removed fields and text', () => {
    const { doc, title, notes, first, second } = document()
    const version = copy(doc)

    setValue(doc, first, title, 'changed')
    deleteRecord(doc, second)
    addRecord(doc, { values: { [title]: 'added since' } })
    renameField(doc, title, 'Name')
    deleteField(doc, notes)
    addField(doc, { name: 'Extra', kind: 'number' })

    expect(restoreInto(doc, version, { id: 'r1', of: 5 })).toBe(true)
    expect(held(doc)).toEqual(held(version))
    expect(fragmentText(richText(doc, first, notes))).toBe('as it was')
  })

  it('brings back text that was rewritten', () => {
    const { doc, notes, first } = document()
    const version = copy(doc)
    write(doc, first, notes, 'rewritten since')
    restoreInto(doc, version, { id: 'r1', of: 5 })
    expect(fragmentText(richText(doc, first, notes))).toBe('as it was')
  })

  it('is one change, which everyone else receives like any other', () => {
    const { doc, title, first } = document()
    const version = copy(doc)
    const other = copy(doc)
    setValue(doc, first, title, 'changed')
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))

    const sent: Uint8Array[] = []
    doc.on('update', (update: Uint8Array) => sent.push(update))
    restoreInto(doc, version, { id: 'r1', of: 5 })
    expect(sent).toHaveLength(1)
    for (const update of sent) Y.applyUpdate(other, update)
    expect(held(other)).toEqual(held(version))
  })

  it('leaves a mark saying which version came back, and changes nothing when the document already matches', () => {
    const { doc, title, first } = document()
    const version = copy(doc)
    expect(restoreInto(doc, version, { id: 'r0', of: 5 })).toBe(false)
    expect(doc.getMap(RESTORES).size).toBe(0)

    setValue(doc, first, title, 'changed')
    restoreInto(doc, version, { id: 'r1', of: 5 })
    expect(doc.getMap(RESTORES).toJSON()).toEqual({ r1: { of: 5 } })
  })

  it('keeps the marks of earlier restores when an older version comes back', () => {
    const { doc, title, first } = document()
    const version = copy(doc)
    setValue(doc, first, title, 'changed')
    restoreInto(doc, version, { id: 'r1', of: 5 })
    setValue(doc, first, title, 'changed again')
    restoreInto(doc, version, { id: 'r2', of: 5 })
    expect(Object.keys(doc.getMap(RESTORES).toJSON()).sort()).toEqual(['r1', 'r2'])
  })
})

describe('restoring one change', () => {
  it('puts back one field of one record and leaves everything else as it is now', () => {
    const { doc, title, first, second } = document()
    const version = copy(doc)
    setValue(doc, first, title, 'changed')
    setValue(doc, second, title, 'also changed')

    expect(fieldBlocked(doc, version, first, title)).toBeNull()
    expect(restoreField(doc, version, first, title)).toBe(true)
    expect(getRecord(doc, first)?.values[title]).toBe('one')
    expect(getRecord(doc, second)?.values[title]).toBe('also changed')
    expect(restoreField(doc, version, first, title)).toBe(false)
  })

  it('puts back a value that was cleared, clears one that was not there, and puts back formatted text', () => {
    const { doc, title, notes, first, second } = document()
    const empty = addRecord(doc).id
    const version = copy(doc)
    setValue(doc, second, title, null)
    setValue(doc, empty, title, 'filled since')
    write(doc, first, notes, 'rewritten since')

    restoreField(doc, version, second, title)
    restoreField(doc, version, empty, title)
    restoreField(doc, version, first, notes)
    expect(getRecord(doc, second)?.values[title]).toBe('two')
    expect(getRecord(doc, empty)?.values[title]).toBeUndefined()
    expect(fragmentText(richText(doc, first, notes))).toBe('as it was')
  })

  it('puts back what a relation linked to', () => {
    const { doc, first, second } = document()
    const related = addField(doc, { name: 'Related', kind: 'relation' }).id
    addLink(doc, related, first, second)
    const version = copy(doc)
    const third = addRecord(doc).id
    addLink(doc, related, first, third)

    restoreField(doc, version, first, related)
    expect(listLinks(doc, related).map((link) => [link.from, link.to])).toEqual([[first, second]])
  })

  it('is refused when the record or the field is gone, the field changed kind, or what the value points at is gone', () => {
    const { doc, title, notes, first, second } = document()
    const status = addField(doc, { name: 'Status', kind: 'choice' }).id
    const packed = addChoice(doc, status, 'Packed').id
    setValue(doc, first, status, packed)
    const version = copy(doc)

    deleteChoice(doc, packed)
    expect(fieldBlocked(doc, version, first, status)).toBe('The option it held has since been removed.')
    deleteField(doc, notes)
    expect(fieldBlocked(doc, version, first, notes)).toBe('This field has since been removed.')
    deleteRecord(doc, second)
    expect(fieldBlocked(doc, version, second, title)).toBe('This record has since been deleted.')
    expect(restoreField(doc, version, second, title)).toBe(false)
    doc.getMap<Y.Map<unknown>>('fields').get(title)!.set('kind', 'number')
    expect(fieldBlocked(doc, version, first, title)).toBe('This field has since become a different kind.')
  })
})

describe('restoring a deleted record', () => {
  it('brings the record back where it was, with its text and the records held in it', () => {
    const { doc, title, notes, first } = document()
    const items = addField(doc, { name: 'Items', kind: 'list' }).id
    const item = addRecord(doc, { parent: { record: first, field: items } }).id
    const version = copy(doc)
    deleteRecord(doc, first)
    expect(getRecord(doc, item)).toBeNull()

    expect(recordBlocked(doc, version, first)).toBeNull()
    expect(restoreRecord(doc, version, first)).toBe(true)
    expect(listRecords(doc)).toEqual(listRecords(version))
    expect(getRecord(doc, first)?.values[title]).toBe('one')
    expect(fragmentText(richText(doc, first, notes))).toBe('as it was')
    expect(getRecord(doc, item)?.parent).toEqual({ record: first, field: items })
  })

  it('is refused for a record that is still there, or whose holder is gone', () => {
    const { doc, first } = document()
    const items = addField(doc, { name: 'Items', kind: 'list' }).id
    const item = addRecord(doc, { parent: { record: first, field: items } }).id
    const version = copy(doc)
    expect(recordBlocked(doc, version, item)).toBe('This record is in the document already.')
    deleteRecord(doc, first)
    expect(recordBlocked(doc, version, item)).toBe('The record it belonged to has since been deleted.')
    expect(restoreRecord(doc, version, item)).toBe(false)
  })
})

describe('what cannot be restored yet', () => {
  it.todo('brings back a removed field with the values every record held in it')
})
