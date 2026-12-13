import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { fragmentText } from './rich-text'
import { addBlock, blockText } from './blocks'
import { readMarkdown, writeMarkdown } from './markdown'
import { addChoice, addConflict, addLink, addTable, deleteChoice, deleteField, deleteRecord, deleteTable, getRecord, inTable, setFieldOwned, setFieldSeveral, setFieldTarget, listChoices, listLinks, renameField, richText, setValue } from './records'
import { addField, addRecord, listFields, listRecords, THINGS } from './things'
import { addPlaceConflict } from './place-conflicts'
import { fieldBlocked, recordBlocked, removedFieldBlocked, RESTORES, restoreField, restoreInto, restoreRecord, restoreRemovedField } from './restore'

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
const held = (doc: Y.Doc) => ({ fields: listFields(doc, THINGS, { includeHidden: true }), records: listRecords(doc) })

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
  it('brings back the structure and the data the version held: values, deleted records, removed fields and text', () => {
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

  it('brings back the words of a text block, in a document already open with them on screen', () => {
    const live = new Y.Doc()
    const note = addBlock(live, { kind: 'text', name: 'Note' })
    writeMarkdown(blockText(live, note.id), 'First words.')
    const version = new Y.Doc()
    Y.applyUpdate(version, Y.encodeStateAsUpdate(live))
    writeMarkdown(blockText(live, note.id), 'Later words.')

    expect(restoreInto(live, version, { id: 'r1', of: 1 })).toBe(true)
    expect(readMarkdown(blockText(live, note.id))).toBe('First words.')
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

  it('puts back what a reference that holds several pointed at', () => {
    const { doc, first, second } = document()
    const related = addField(doc, { name: 'Related', kind: 'reference' }).id
    setFieldTarget(doc, related, THINGS)
    setFieldSeveral(doc, related, true)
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
    expect(fieldBlocked(doc, version, first, status)).toBe('The choice it held has since been removed.')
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
  it('brings the record back where it was, with its text and the records that belonged to it', () => {
    const { doc, title, notes, first } = document()
    const items = addTable(doc, 'Items').id
    const of = addField(doc, { name: 'Of', kind: 'reference', parent: items }).id
    setFieldTarget(doc, of, THINGS)
    setFieldOwned(doc, of, true)
    const item = addRecord(doc, { parent: inTable(items), values: { [of]: first } }).id
    const version = copy(doc)
    deleteRecord(doc, first)
    expect(getRecord(doc, item)).toBeNull()

    expect(recordBlocked(doc, version, first)).toBeNull()
    expect(restoreRecord(doc, version, first)).toBe(true)
    expect(listRecords(doc)).toEqual(listRecords(version))
    expect(getRecord(doc, first)?.values[title]).toBe('one')
    expect(fragmentText(richText(doc, first, notes))).toBe('as it was')
    expect(getRecord(doc, item)?.values[of]).toBe(first)
  })

  it('is refused for a record that is still there, or whose table is gone', () => {
    const { doc } = document()
    const items = addTable(doc, 'Items').id
    const item = addRecord(doc, { parent: inTable(items) }).id
    const version = copy(doc)
    expect(recordBlocked(doc, version, item)).toBe('This record is in the document already.')
    deleteTable(doc, items)
    expect(recordBlocked(doc, version, item)).toBe('The table it belonged to has since been removed.')
    expect(restoreRecord(doc, version, item)).toBe(false)
  })
})

describe('restoring a removed field', () => {
  it('brings the field back with what each record still here held in it, its options and its text', () => {
    const { doc, title, notes, first, second } = document()
    const status = addField(doc, { name: 'Status', kind: 'choice' }).id
    const packed = addChoice(doc, status, 'Packed').id
    setValue(doc, first, status, packed)
    setValue(doc, second, status, packed)
    const version = copy(doc)
    deleteField(doc, status)
    deleteField(doc, notes)
    deleteRecord(doc, second)
    setValue(doc, first, title, 'changed since')

    expect(removedFieldBlocked(doc, version, status)).toBeNull()
    expect(restoreRemovedField(doc, version, status)).toBe(true)
    expect(restoreRemovedField(doc, version, notes)).toBe(true)
    expect(listFields(doc, THINGS, { includeHidden: true }).map((field) => field.id).sort()).toEqual([title, notes, status].sort())
    expect(listChoices(doc, status).map((choice) => choice.name)).toEqual(['Packed'])
    expect(getRecord(doc, first)?.values).toMatchObject({ [title]: 'changed since', [status]: packed })
    expect(fragmentText(richText(doc, first, notes))).toBe('as it was')
    expect(getRecord(doc, second)).toBeNull()
  })

  it("brings a table's field back with what its records held in it", () => {
    const { doc } = document()
    const items = addTable(doc, 'Items').id
    const name = addField(doc, { name: 'Item', kind: 'text', parent: items }).id
    const item = addRecord(doc, { parent: inTable(items), values: { [name]: 'bolt' } }).id
    const version = copy(doc)
    deleteField(doc, name)

    expect(removedFieldBlocked(doc, version, name)).toBeNull()
    expect(restoreRemovedField(doc, version, name)).toBe(true)
    expect(listFields(doc, items).map((field) => field.id)).toEqual([name])
    expect(getRecord(doc, item)?.values[name]).toBe('bolt')
  })

  it('is refused for a field that is still there, or whose table is gone', () => {
    const { doc, title } = document()
    const items = addTable(doc, 'Items').id
    const name = addField(doc, { name: 'Item', kind: 'text', parent: items }).id
    const version = copy(doc)
    expect(removedFieldBlocked(doc, version, title)).toBe('This field is in the document already.')
    deleteTable(doc, items)
    expect(removedFieldBlocked(doc, version, name)).toBe('The table it belonged to has since been removed.')
    expect(restoreRemovedField(doc, version, name)).toBe(false)
  })
})

describe('restoring what a version held in conflict', () => {
  /** A version where the first record's title and its place are in conflict, and the second's title too. */
  function inConflict() {
    const { doc, title, first, second } = document()
    addConflict(doc, first, title, [{ value: 'uno', by: 'u-ana' }])
    addConflict(doc, second, title, [{ value: 'dos', by: 'u-ana' }])
    addPlaceConflict(doc, { map: 'records', id: first, key: '$order' }, [{ value: 'zz', by: 'u-ben' }])
    return { doc, title, first, second, version: copy(doc) }
  }
  const keys = (doc: Y.Doc) => [...doc.getMap('conflicts').keys()].map((key) => key.split('|').slice(0, 3).join('|')).sort()

  it('puts back one field’s values in conflict with the field, and no other entry', () => {
    const { doc, title, first, second, version } = inConflict()
    setValue(doc, first, title, 'settled')
    setValue(doc, second, title, 'settled')
    restoreField(doc, version, first, title)
    expect(keys(doc)).toEqual([`records|${first}|$order`, `records|${first}|${title}`].sort())
    expect(getRecord(doc, first)!.conflicts?.[title]?.map((each) => each.value)).toEqual(['uno', 'one'])
  })

  it('brings a deleted record back with its values in conflict', () => {
    const { doc, title, first, second, version } = inConflict()
    deleteRecord(doc, second)
    expect(keys(doc)).not.toContain(`records|${second}|${title}`)
    restoreRecord(doc, version, second)
    expect(keys(doc)).toEqual(keys(version))
  })

  it('brings a removed field back with its values in conflict', () => {
    const { doc, title, first, second, version } = inConflict()
    deleteField(doc, title)
    expect(keys(doc)).toEqual([`records|${first}|$order`])
    restoreRemovedField(doc, version, title)
    expect(keys(doc)).toEqual(keys(version))
    expect(getRecord(doc, second)!.conflicts?.[title]?.map((each) => each.value)).toEqual(['dos', 'two'])
  })
})
