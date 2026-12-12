import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { namedWriter, namedWriters, barHeight, glowsOf, madeOn, openWalk, changedValues, wholeFields, wholeRecords, SESSION_GAP_MS, type Download } from './history-walk'
import { addBlock, deleteBlock } from './blocks'
import { channelOf } from './channel'
import { restoreInto } from './restore'
import { readingOf } from './reading'
import { getRecord, setValue } from './records'
import { THINGS, addField, addRecord, listRecords } from './things'

const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

/** A document whose every edit is kept as one changeset, the way the server hands a history over. */
function recorded(options: { base?: (doc: Y.Doc) => void } = {}) {
  const doc = new Y.Doc()
  options.base?.(doc)
  const download: Download = { oldest: 0, base: options.base ? base64(Y.encodeStateAsUpdate(doc)) : '', steps: [], lost: [], names: {} }
  let at = 1_000_000
  const edit = (change: () => void, step: { by?: string[]; after?: number } = {}) => {
    const before = Y.encodeStateVector(doc)
    doc.transact(change)
    at += step.after ?? 1000
    download.steps.push({ version: download.steps.length + 1, from: at, to: at, by: step.by ?? ['u-ada'], structure: false, update: base64(Y.encodeStateAsUpdate(doc, before)) })
  }
  return { doc, download, edit }
}

describe('walking a history', () => {
  it('shows the document as it stood after each changeset, with what that changeset touched', () => {
    const { doc, download, edit } = recorded()
    let field = ''
    let record = ''
    edit(() => (field = addField(doc, { name: 'Title', kind: 'text' }).id))
    edit(() => (record = addRecord(doc).id))
    edit(() => setValue(doc, record, field, 'one'))
    edit(() => setValue(doc, record, field, 'two'))

    const walk = openWalk(download)
    expect(walk.changesets).toHaveLength(4)
    const third = walk.at(2)
    expect(getRecord(third.doc, record)?.values[field]).toBe('one')
    expect(third.spots).toEqual([[record, field]])
    expect(getRecord(walk.at(3).doc, record)?.values[field]).toBe('two')
    expect(walk.at(1).spots).toEqual([[record, null]])
  })

  it('holds the document as it stood just before the changeset too, so the two can be told apart', () => {
    const { doc, download, edit } = recorded()
    let field = ''
    let record = ''
    edit(() => (field = addField(doc, { name: 'Title', kind: 'text' }).id))
    edit(() => (record = addRecord(doc).id))
    edit(() => setValue(doc, record, field, 'one'))
    edit(() => setValue(doc, record, field, 'two'))

    const walk = openWalk(download)
    expect(getRecord(walk.at(3).before, record)?.values[field]).toBe('one')
    expect(getRecord(walk.at(1).before, record)).toBeNull()
    expect(listRecords(walk.at(0).before)).toEqual([])
    const third = walk.at(2)
    expect(getRecord(third.before, record)?.values[field]).toBeUndefined()
    expect(getRecord(third.doc, record)?.values[field]).toBe('one')
  })

  it('steps back to an earlier version, and to the same one again without losing what it touched', () => {
    const { doc, download, edit } = recorded()
    let field = ''
    let record = ''
    edit(() => (field = addField(doc, { name: 'Title', kind: 'text' }).id))
    edit(() => (record = addRecord(doc).id))
    for (let count = 0; count < 120; count += 1) edit(() => setValue(doc, record, field, `value ${count}`))

    const walk = openWalk(download)
    expect(getRecord(walk.at(121).doc, record)?.values[field]).toBe('value 119')
    const back = walk.at(60)
    expect(getRecord(back.doc, record)?.values[field]).toBe('value 58')
    expect(back.spots).toEqual([[record, field]])
    expect(walk.at(60)).toEqual(back)
    expect(walk.at(60).doc).toBe(back.doc)
    expect(listRecords(walk.at(0).doc)).toEqual([])
    // The first changeset made the field's table too.
    expect(walk.at(0).spots).toContainEqual([null, field])
  })

  it('keeps one document while only moving forward', () => {
    const { doc, download, edit } = recorded()
    edit(() => addRecord(doc))
    edit(() => addRecord(doc))
    const walk = openWalk(download)
    const first = walk.at(0).doc
    expect(walk.at(1).doc).toBe(first)
  })

  it('starts from the state the server kept when the history no longer reaches an empty document', () => {
    let kept = ''
    const { doc, download, edit } = recorded({ base: (base) => (kept = addRecord(base).id) })
    edit(() => addRecord(doc))
    const first = openWalk(download).at(0)
    expect(listRecords(first.doc)).toHaveLength(2)
    expect(first.spots.map(([record]) => record)).not.toContain(kept)
  })

  it('splits sessions where an hour passes with no change, and counts what combining lost in each', () => {
    const { doc, download, edit } = recorded()
    edit(() => addRecord(doc))
    edit(() => addRecord(doc), { after: SESSION_GAP_MS - 1 })
    edit(() => addRecord(doc), { after: SESSION_GAP_MS })
    download.lost = [{ version: 2 }, { version: 2 }, { version: 3 }]

    const walk = openWalk(download)
    expect(walk.sessions.map(({ first, last, conflicts }) => ({ first, last, conflicts }))).toEqual([
      { first: 0, last: 1, conflicts: 2 },
      { first: 2, last: 2, conflicts: 1 },
    ])
    expect(walk.changesets.map((changeset) => [changeset.session, changeset.conflicts])).toEqual([
      [0, 0],
      [0, 2],
      [1, 1],
    ])
  })

  it('knows which changesets brought an earlier version back, and which version', () => {
    const { doc, download, edit } = recorded()
    let record = ''
    edit(() => (record = addRecord(doc).id))
    const version = new Y.Doc()
    Y.applyUpdate(version, Y.encodeStateAsUpdate(doc))
    edit(() => addRecord(doc))
    const before = Y.encodeStateVector(doc)
    restoreInto(doc, version, { id: 'r1', of: 777 })
    download.steps.push({ version: 3, from: 2_000_000, to: 2_000_000, by: ['u-ada'], structure: false, update: base64(Y.encodeStateAsUpdate(doc, before)) })

    const walk = openWalk(download)
    expect(walk.changesets.map((changeset) => changeset.restored)).toEqual([undefined, undefined, 777])
    expect(listRecords(walk.at(2).doc).map((each) => each.id)).toEqual([record])
  })

  it.todo('says a change to the words of a text block touched that block, so history can mark it')

  it('refuses a version the history does not hold', () => {
    expect(() => openWalk({ oldest: 0, base: '', steps: [], lost: [], names: {} }).at(0)).toThrow(RangeError)
  })

  it('keeps what the writer of a changeset had on screen, where the room was told', () => {
    const { doc, download, edit } = recorded()
    edit(() => addRecord(doc))
    edit(() => addRecord(doc))
    download.steps[1]!.seen = { block: 'b-list', where: { 'f-day': 'Monday' } }

    expect(openWalk(download).changesets.map((changeset) => changeset.seen)).toEqual([undefined, { block: 'b-list', where: { 'f-day': 'Monday' } }])
  })
})

describe('where a change was made', () => {
  const structured = () => {
    const doc = new Y.Doc()
    const record = addRecord(doc).id
    const page = addBlock(doc, { kind: 'record', of: THINGS }).id
    const list = addBlock(doc, { kind: 'list', of: THINGS, opens: page }).id
    const table = addBlock(doc, { kind: 'table', of: THINGS }).id
    return { doc, record, page, list, table }
  }
  const read = (doc: Y.Doc) => readingOf(channelOf(doc))

  it('opens the document on a block it opens through', () => {
    const { doc, table } = structured()
    expect(madeOn(read(doc), { block: table })).toEqual({ open: table })
  })

  it('opens a page for a record, for narrowed records and for a block only a row opens', () => {
    const { doc, record, page, list } = structured()
    expect(madeOn(read(doc), { block: page, record })).toEqual({ page: { block: page, record } })
    expect(madeOn(read(doc), { record })).toEqual({ page: { record } })
    expect(madeOn(read(doc), { block: list, where: { 'f-day': 'Monday' } })).toEqual({ page: { block: list, where: { 'f-day': 'Monday' } } })
    expect(madeOn(read(doc), { block: page })).toEqual({ page: { block: page } })
  })

  it('is nowhere when the room was told nothing, or the version no longer holds the block or the record', () => {
    const { doc, record, table } = structured()
    expect(madeOn(read(doc), undefined)).toBeNull()
    expect(madeOn(read(doc), { block: table, record: 'gone' })).toBeNull()
    expect(madeOn(read(doc), { record: 'gone' })).toBeNull()
    deleteBlock(doc, table)
    expect(madeOn(read(doc), { block: table })).toBeNull()
    expect(madeOn(read(doc), { record })).toEqual({ page: { record } })
  })
})

describe('naming who made a change', () => {
  const people = { 'u-ada': 'Ada' }

  it('names an account wherever the document now lives, and says when one is gone', () => {
    expect(namedWriter(people, 'u-ada')).toEqual({ id: 'u-ada', name: 'Ada' })
    expect(namedWriter(people, 'u-gone').name).toBe('Deleted account')
  })

  it("names an agent after its person and gives it that person's colour", () => {
    expect(namedWriter(people, 'agent:u-ada')).toEqual({ id: 'u-ada', name: 'Agent of Ada' })
    expect(namedWriter(people, 'agent:u-gone').name).toBe('Agent of deleted account')
    expect(namedWriter(people, 'agent').name).toBe('An agent')
  })

  it('says "Unknown" where nobody can be named, never a deleted account', () => {
    expect(namedWriter(people, 'unknown')).toEqual({ id: 'unknown', name: 'Unknown' })
    expect(namedWriter(people, 'system')).toEqual({ id: 'system', name: 'Mind Meld' })
  })

  it('names nobody as deleted when names could not be looked up', () => {
    expect(namedWriter({}, 'u-ada', false).name).toBe('Unknown')
    expect(namedWriter({}, 'agent:u-ada', false).name).toBe('An agent')
    expect(namedWriters({}, ['u-ada', 'u-ben'], false)).toEqual({ id: 'u-ada', name: 'Unknown' })
  })

  it('names everyone behind a changeset several people share', () => {
    expect(namedWriters(people, ['u-ada', 'agent:u-ada', 'u-gone'])).toEqual({ id: 'u-ada', name: 'Ada, Agent of Ada, Deleted account' })
    expect(namedWriters(people, [])).toBeNull()
  })
})

describe('drawing a changeset', () => {
  it('leaves out a value it wrote back as it was, and keeps one it changed, a new record, and a value held elsewhere', () => {
    const copy = (values: Record<string, Record<string, unknown>>) => {
      const doc = new Y.Doc()
      doc.getMap('fields').set('name', new Y.Map([['kind', 'text']]))
      doc.getMap('fields').set('when', new Y.Map([['kind', 'schedule']]))
      for (const [id, held] of Object.entries(values)) doc.getMap('records').set(id, new Y.Map(Object.entries(held)))
      return doc
    }
    const before = copy({ same: { name: 'Ada', when: 'weekly' }, changed: { name: 'Ben' } })
    const after = copy({ same: { name: 'Ada', when: 'weekly' }, changed: { name: 'Benjamin' }, fresh: { name: 'Cy' } })
    const spots = changedValues(
      [
        ['same', 'name'],
        ['changed', 'name'],
        ['fresh', 'name'],
        ['same', 'when'],
        [null, 'name'],
        ['same', null],
      ],
      before,
      after,
    )
    expect(spots).toEqual([
      ['changed', 'name'],
      ['fresh', 'name'],
      ['same', 'when'],
      [null, 'name'],
      ['same', null],
    ])
  })

  it('counts a field it added or changed the kind of once, as the field, whatever values it rewrote', () => {
    const withFields = (fields: Record<string, string>) => {
      const doc = new Y.Doc()
      for (const [id, kind] of Object.entries(fields)) doc.getMap('fields').set(id, new Y.Map([['kind', kind]]))
      return doc
    }
    const before = withFields({ status: 'text', name: 'text', old: 'text' })
    const after = withFields({ status: 'choice', name: 'text', fresh: 'number' })
    const spots = wholeFields(
      [
        [null, 'status'],
        ['a', 'status'],
        ['b', 'status'],
        ['a', 'name'],
        ['a', 'fresh'],
        ['a', 'old'],
        ['c', null],
      ],
      before,
      after,
    )
    expect(spots).toEqual([
      [null, 'status'],
      ['a', 'name'],
      ['a', 'old'],
      ['c', null],
      [null, 'fresh'],
    ])
  })

  it('counts a record it added or deleted once, as the record, and a changed field of a record that stays as the field', () => {
    const before = new Y.Doc()
    before.getMap('records').set('stays', new Y.Map())
    before.getMap('records').set('leaves', new Y.Map())
    const after = new Y.Doc()
    after.getMap('records').set('stays', new Y.Map())
    after.getMap('records').set('arrives', new Y.Map())
    const spots = wholeRecords(
      [
        ['arrives', null],
        ['arrives', 'name'],
        ['arrives', 'notes'],
        ['stays', 'name'],
        ['leaves', 'name'],
        [null, 'name'],
      ],
      before,
      after,
    )
    expect(spots).toEqual([
      ['arrives', null],
      ['stays', 'name'],
      [null, 'name'],
      ['leaves', null],
    ])
  })

  it('lights each spot it touched in its writer’s name', () => {
    const ada = { id: 'u-ada', name: 'Ada' }
    expect([...glowsOf([['r1', 'f1'], [null, 'f2']], ada, 215, 5)]).toEqual([
      ['r1|f1', { record: 'r1', field: 'f1', writer: ada, hue: 215, at: 5 }],
      ['|f2', { record: null, field: 'f2', writer: ada, hue: 215, at: 5 }],
    ])
  })

  it('stands taller the more it changed, and never too short to see', () => {
    expect(barHeight(0, 5000)).toBe(0.25)
    expect(barHeight(5000, 5000)).toBe(1)
    expect(barHeight(200, 5000)).toBeGreaterThan(barHeight(40, 5000))
    expect(barHeight(0, 0)).toBe(0.25)
  })
})
