import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addLink, addTable, deleteRecord, getField, getRecord, inTable, setFieldSeveral, setFieldTarget, setValue } from './records'
import { addField, addRecord, listRecords, THINGS } from './things'
import { sameValue, withGone } from './version'

/** A document and a copy of it as it stood before `change`. */
function changed(setup: (doc: Y.Doc) => void, change: (doc: Y.Doc) => void) {
  const doc = new Y.Doc()
  setup(doc)
  const before = new Y.Doc()
  Y.applyUpdate(before, Y.encodeStateAsUpdate(doc))
  change(doc)
  return { doc, before }
}

describe('the records a version shows', () => {
  it('keeps a deleted record in its place among those still there', () => {
    let ids: string[] = []
    const { doc, before } = changed(
      (doc) => (ids = [addRecord(doc).id, addRecord(doc).id, addRecord(doc).id]),
      (doc) => deleteRecord(doc, ids[1]!),
    )
    const shown = withGone(listRecords(doc), listRecords(before), (id) => getRecord(doc, id) !== null)
    expect(shown.records.map((record) => record.id)).toEqual(ids)
    expect([...shown.gone]).toEqual([ids[1]])
  })

  it('adds nothing when the changeset deleted nothing, and does not count a record that is still somewhere in the document as gone', () => {
    let table = ''
    let moved = ''
    const { doc, before } = changed(
      (doc) => {
        table = addTable(doc, 'Items').id
        addRecord(doc)
        moved = addRecord(doc, { parent: inTable(table) }).id
      },
      (doc) => deleteRecord(doc, moved),
    )
    const now = listRecords(doc)
    expect(withGone(now, listRecords(before), () => true).records).toBe(now)
    expect(withGone(listRecords(doc, inTable(table)), listRecords(before, inTable(table)), () => true).gone.size).toBe(0)
  })
})

describe('telling whether a field changed', () => {
  it('compares what the record holds', () => {
    let field = ''
    let record = ''
    const { doc, before } = changed(
      (doc) => {
        field = addField(doc, { name: 'Title', kind: 'text' }).id
        record = addRecord(doc, { values: { [field]: 'one' } }).id
      },
      (doc) => setValue(doc, record, field, 'two'),
    )
    const side = (of: Y.Doc) => ({ doc: of, record: getRecord(of, record)! })
    expect(sameValue(getField(doc, field)!, record, side(before), side(doc))).toBe(false)
    expect(sameValue(getField(doc, field)!, record, side(doc), side(doc))).toBe(true)
  })

  it('compares what a reference that holds several points at, which the record itself does not hold', () => {
    let field = ''
    let from = ''
    let to = ''
    const { doc, before } = changed(
      (doc) => {
        field = addField(doc, { name: 'Related', kind: 'reference' }).id
        setFieldTarget(doc, field, THINGS)
        setFieldSeveral(doc, field, true)
        from = addRecord(doc).id
        to = addRecord(doc).id
      },
      (doc) => addLink(doc, field, from, to),
    )
    const side = (of: Y.Doc) => ({ doc: of, record: getRecord(of, from)! })
    expect(sameValue(getField(doc, field)!, from, side(before), side(doc))).toBe(false)
  })
})

describe('what a version does not show yet', () => {
  it.todo('keeps the formatting of formatted text while marking what a changeset put in and took out')
  it.todo('unfolds a list in place to show a change inside it, where today it opens the changed record')
})
