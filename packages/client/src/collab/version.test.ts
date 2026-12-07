import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addField, addLink, addRecord, deleteRecord, getField, getRecord, listRecords, setValue } from './records'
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
    let list = ''
    let holder = ''
    let moved = ''
    const { doc, before } = changed(
      (doc) => {
        list = addField(doc, { name: 'Items', kind: 'list' }).id
        holder = addRecord(doc).id
        moved = addRecord(doc, { parent: { record: holder, field: list } }).id
      },
      (doc) => deleteRecord(doc, moved),
    )
    const now = listRecords(doc)
    expect(withGone(now, listRecords(before), () => true).records).toBe(now)
    expect(withGone(listRecords(doc, { record: holder, field: list }), listRecords(before, { record: holder, field: list }), () => true).gone.size).toBe(0)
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

  it('compares what a relation links to, which the record itself does not hold', () => {
    let field = ''
    let from = ''
    let to = ''
    const { doc, before } = changed(
      (doc) => {
        field = addField(doc, { name: 'Related', kind: 'relation' }).id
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
  it.todo('marks what a changeset put into and took out of formatted text')
  it.todo('marks a record a changeset moved within its list')
  it.todo('keeps a deleted record in place in lists, checklists and record pages, as it does in tables')
  it.todo('keeps a removed field in place as a struck-through column')
})
