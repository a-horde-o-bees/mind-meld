import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { fragmentText } from './rich-text'
import { addField, addRecord, deleteField, deleteRecord, listFields, listRecords, renameField, richText, setValue } from './records'
import { RESTORES, restoreInto } from './restore'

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
