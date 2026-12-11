import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { channelOf } from '@mind-meld/document/collab/channel'
import { readingOf } from '@mind-meld/document/collab/reading'
import { addLink, addTable, deleteRecord, getField, getRecord, inTable, moveRecord, setFieldSeveral, setFieldTarget, setOutcome, setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listRecords, THINGS } from '@mind-meld/document/collab/things'
import { movedAmong, sameValue, withGone, type Side } from './version'

/** One record as a block reads it from one copy of the document. */
const side = (of: Y.Doc, record: string): Side => {
  const reading = readingOf(channelOf(of))
  return { record: reading.record(record)!, outcomes: (field) => reading.outcomes(field, record) }
}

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

  it('places deleted records by where they stood, whatever each copy keys its records by, and leaves them sortable', () => {
    let ids: string[] = []
    const { doc, before } = changed(
      (doc) => (ids = [addRecord(doc).id, addRecord(doc).id, addRecord(doc).id, addRecord(doc).id]),
      (doc) => {
        deleteRecord(doc, ids[0]!)
        deleteRecord(doc, ids[2]!)
        deleteRecord(doc, ids[3]!)
      },
    )
    const read = (of: Y.Doc) => readingOf(channelOf(of)).records(THINGS)
    const shown = withGone(read(doc), read(before), (id) => getRecord(doc, id) !== null)
    expect(shown.records.map((record) => record.id)).toEqual(ids)
    expect([...shown.records].sort((a, b) => (a.order < b.order ? -1 : 1)).map((record) => record.id)).toEqual(ids)
    expect([...shown.gone].sort()).toEqual([ids[0], ids[2], ids[3]].sort())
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
    expect(sameValue(getField(doc, field)!, side(before, record), side(doc, record))).toBe(false)
    expect(sameValue(getField(doc, field)!, side(doc, record), side(doc, record))).toBe(true)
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
    expect(sameValue(getField(doc, field)!, side(before, from), side(doc, from))).toBe(false)
    expect(sameValue(getField(doc, field)!, side(doc, from), side(doc, from))).toBe(true)
  })

  it("compares what is recorded about a schedule's occurrences, which the record itself does not hold", () => {
    let field = ''
    let record = ''
    const { doc, before } = changed(
      (doc) => {
        field = addField(doc, { name: 'When', kind: 'schedule' }).id
        record = addRecord(doc, { values: { [field]: JSON.stringify({ start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } }) } }).id
      },
      (doc) => setOutcome(doc, field, record, { scheduled: '2026-01-05', state: 'done', on: '2026-01-05' }),
    )
    expect(sameValue(getField(doc, field)!, side(before, record), side(doc, record))).toBe(false)
    expect(sameValue(getField(doc, field)!, side(before, record), side(before, record))).toBe(true)
  })
})

describe('telling whether a record was moved', () => {
  const read = (of: Y.Doc) => readingOf(channelOf(of)).records(THINGS)

  it('says so of the record that stands next to different ones, and not of one whose neighbours only came or went', () => {
    let ids: string[] = []
    const { doc, before } = changed(
      (doc) => (ids = [addRecord(doc).id, addRecord(doc).id, addRecord(doc).id, addRecord(doc).id]),
      (doc) => {
        moveRecord(doc, ids[0]!, 2)
        deleteRecord(doc, ids[3]!)
        addRecord(doc)
      },
    )
    expect(read(doc).map((record) => record.id).slice(0, 3)).toEqual([ids[1], ids[2], ids[0]])
    expect(movedAmong(ids[0]!, read(before), read(doc))).toBe(true)
    expect(movedAmong(ids[3]!, read(before), read(doc))).toBe(false)
  })

  it('says not of any record when the changeset only added and deleted', () => {
    let ids: string[] = []
    const { doc, before } = changed(
      (doc) => (ids = [addRecord(doc).id, addRecord(doc).id, addRecord(doc).id]),
      (doc) => {
        deleteRecord(doc, ids[1]!)
        moveRecord(doc, addRecord(doc).id, 0)
      },
    )
    for (const id of ids) expect(movedAmong(id, read(before), read(doc))).toBe(false)
  })
})

describe('what a version does not show yet', () => {
  it.todo('keeps the formatting of formatted text while marking what a changeset put in and took out')
  it.todo('unfolds a list in place to show a change inside it, where today it opens the changed record')
})
