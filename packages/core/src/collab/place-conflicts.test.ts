import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addPlaceConflict, listPlaceConflicts, settlePlaceConflict, type Place } from './place-conflicts'
import { clearPlaceConflict, placeOfEntry, valueOfEntry } from './conflict-entries'
import { addConflict, addTable, deleteField, deleteRecord, listConflicts, setValue, duplicates, getField, getRecord, inTable, listTables, lossOf, moveRecord, referringFields, renameField, setCalculation, setFieldHidden, setFieldListed, setFieldOwned, setFieldRules, setFieldTarget, setFieldUnique, setNameField, type Value } from './records'
import { recordName, recordTitle } from './rows'
import { addField, addRecord, listFields, listRecords, things, THINGS } from './things'
import { broken } from '../lib/rules'
import { UNSETTLED } from '../lib/unsettled'

describe('names, configuration and places set without sight of each other', () => {
  it('lists every value set with what stands among them, until one is said to hold', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Label', kind: 'text' })
    const place = { map: 'fields', id: field.id, key: 'name' }
    expect(addPlaceConflict(doc, place, [{ value: 'Title', by: 'Ana' }, { value: 'Label', by: 'Ben' }])).toBe(true)
    expect(listPlaceConflicts(doc)).toEqual([{ ...place, standing: 'Label', candidates: [{ value: 'Title', by: 'Ana' }, { value: 'Label', by: 'Ben' }] }])
    expect(listFields(doc)[0]!.name).toBe('Label')
    settlePlaceConflict(doc, place, 'Title')
    expect(listFields(doc)[0]!.name).toBe('Title')
    expect(listPlaceConflicts(doc)).toEqual([])
  })

  it('counts what was written since, without seeing the conflict, as another candidate', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Label', kind: 'text' })
    addPlaceConflict(doc, { map: 'fields', id: field.id, key: 'name' }, [{ value: 'Title', by: 'Ana' }, { value: 'Label', by: 'Ben' }])
    renameField(doc, field.id, 'Heading')
    expect(listPlaceConflicts(doc)[0]!.candidates.map((each) => each.value)).toEqual(['Title', 'Label', 'Heading'])
  })

  it('changes a field’s kind the way the app does, converting its values', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Count', kind: 'text' })
    addRecord(doc, { values: { [field.id]: '12' } })
    const place = { map: 'fields', id: field.id, key: 'kind' }
    addPlaceConflict(doc, place, [{ value: 'number', by: 'Ana' }, { value: 'text', by: 'Ben' }])
    settlePlaceConflict(doc, place, 'number')
    expect(listRecords(doc)[0]!.values).toEqual({ [field.id]: 12 })
  })

  it('puts where a record sits in conflict but not its values, and nothing on what is gone', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Name', kind: 'text' })
    const record = addRecord(doc, {})
    const two = [{ value: 'a', by: 'unknown' }, { value: 'b', by: 'unknown' }]
    expect(addPlaceConflict(doc, { map: 'records', id: record.id, key: '$order' }, two)).toBe(true)
    expect(addPlaceConflict(doc, { map: 'records', id: record.id, key: '$under' }, two)).toBe(false)
    expect(addPlaceConflict(doc, { map: 'records', id: record.id, key: field.id }, two)).toBe(false)
    expect(addPlaceConflict(doc, { map: 'links', id: 'x', key: 'y' }, two)).toBe(false)
    addPlaceConflict(doc, { map: 'fields', id: field.id, key: 'name' }, two)
    deleteField(doc, field.id)
    expect(listPlaceConflicts(doc).map((each) => each.map)).toEqual(['records'])
  })
})

/**
 * A document made by `make`, with `place` in conflict between `values` set by Ana
 * and Ben, the second of them the one stored, as combining left it.
 */
function argued<T>(make: (doc: Y.Doc) => T & { place: Place }, values: [unknown, unknown]): { doc: Y.Doc } & T & { place: Place } {
  const doc = new Y.Doc()
  const made = make(doc)
  addPlaceConflict(doc, made.place, [{ value: values[0], by: 'Ana' }, { value: values[1], by: 'Ben' }])
  return { doc, ...made }
}

describe('configuration in conflict, which takes no effect until it is settled', () => {
  it('hides nothing: a field whose hiding is in conflict shows', () => {
    const make = (doc: Y.Doc) => {
      const field = addField(doc, { name: 'Notes', kind: 'text' })
      setFieldHidden(doc, field.id, false)
      return { field: field.id, place: { map: 'fields', id: field.id, key: 'hidden' } }
    }
    const { doc, field } = argued(make, [true, false])
    expect(listFields(doc).map((each) => each.id)).toEqual([field])
    expect(getField(doc, field)).toMatchObject({ hidden: false, unsettled: ['hidden'] })
    for (const [value, shows] of [[true, false], [false, true]] as const) {
      const { doc, field, place } = argued(make, [true, false])
      settlePlaceConflict(doc, place, value)
      expect(listFields(doc).some((each) => each.id === field)).toBe(shows)
      expect(getField(doc, field)).not.toHaveProperty('unsettled')
    }
  })

  it('asks for no value: an empty value is not flagged while whether one is required is in conflict', () => {
    const make = (doc: Y.Doc) => {
      const field = addField(doc, { name: 'Phone', kind: 'text' })
      setFieldRules(doc, field.id, { required: true })
      return { field: field.id, place: { map: 'fields', id: field.id, key: 'required' } }
    }
    const { doc, field } = argued(make, [false, true])
    expect(broken(getField(doc, field)!, null)).toBeNull()
    expect(getField(doc, field)!.unsettled).toEqual(['required'])
    for (const [value, said] of [[true, 'Needs a value'], [false, null]] as const) {
      const { doc, field, place } = argued(make, [false, true])
      settlePlaceConflict(doc, place, value)
      expect(broken(getField(doc, field)!, null)).toBe(said)
    }
  })

  it('flags no duplicates while whether the values are to differ is in conflict', () => {
    const make = (doc: Y.Doc) => {
      const field = addField(doc, { name: 'Code', kind: 'text' })
      setFieldUnique(doc, field.id, true)
      addRecord(doc, { values: { [field.id]: 'A1' } })
      addRecord(doc, { values: { [field.id]: 'A1' } })
      return { field: field.id, place: { map: 'fields', id: field.id, key: 'unique' } }
    }
    // What a block flags: duplicates among the records of a field that is unique.
    const flagged = (doc: Y.Doc, field: string) => (getField(doc, field)!.unique ? duplicates(listRecords(doc), field).size : 0)
    const { doc, field } = argued(make, [false, true])
    expect(flagged(doc, field)).toBe(0)
    expect(getField(doc, field)!.unsettled).toEqual(['unique'])
    for (const [value, count] of [[true, 2], [false, 0]] as const) {
      const { doc, field, place } = argued(make, [false, true])
      settlePlaceConflict(doc, place, value)
      expect(flagged(doc, field)).toBe(count)
    }
  })

  it('holds a value to no limits while its limits are in conflict', () => {
    const tight = JSON.stringify({ maxLength: 2 })
    const loose = JSON.stringify({ maxLength: 10 })
    const make = (doc: Y.Doc) => {
      const field = addField(doc, { name: 'Code', kind: 'text' })
      setFieldRules(doc, field.id, { limits: { maxLength: 2 } })
      return { field: field.id, place: { map: 'fields', id: field.id, key: 'limits' } }
    }
    const { doc, field } = argued(make, [loose, tight])
    expect(getField(doc, field)).toMatchObject({ limits: null, unsettled: ['limits'] })
    expect(broken(getField(doc, field)!, 'abcde')).toBeNull()
    for (const [value, said] of [[tight, 'Longer than 2 characters'], [loose, null]] as const) {
      const { doc, field, place } = argued(make, [loose, tight])
      settlePlaceConflict(doc, place, value)
      expect(broken(getField(doc, field)!, 'abcde')).toBe(said)
    }
  })

  it('starts a new record with no default while the default is in conflict', () => {
    const make = (doc: Y.Doc) => {
      const field = addField(doc, { name: 'Count', kind: 'number' })
      setFieldRules(doc, field.id, { defaultValue: 2 })
      return { field: field.id, place: { map: 'fields', id: field.id, key: 'default' } }
    }
    const { doc, field } = argued(make, [1, 2])
    expect(addRecord(doc).values).toEqual({})
    expect(listRecords(doc)[0]!.values).toEqual({})
    expect(getField(doc, field)).toMatchObject({ defaultValue: null, unsettled: ['default'] })
    for (const value of [1, 2]) {
      const { doc, field, place } = argued(make, [1, 2])
      settlePlaceConflict(doc, place, value)
      expect(addRecord(doc).values).toEqual({ [field]: value })
    }
  })

  it('describes the field as nothing while its description is in conflict', () => {
    const make = (doc: Y.Doc) => {
      const field = addField(doc, { name: 'Notes', kind: 'text' })
      setFieldRules(doc, field.id, { description: 'B' })
      return { field: field.id, place: { map: 'fields', id: field.id, key: 'description' } }
    }
    const { doc, field } = argued(make, ['A', 'B'])
    expect(getField(doc, field)).toMatchObject({ description: '', unsettled: ['description'] })
    for (const value of ['A', 'B']) {
      const { doc, field, place } = argued(make, ['A', 'B'])
      settlePlaceConflict(doc, place, value)
      expect(getField(doc, field)!.description).toBe(value)
    }
  })

  it('lists the records pointing at one while whether they are listed is in conflict', () => {
    const make = (doc: Y.Doc) => {
      addTable(doc, 'Things', THINGS)
      const people = addTable(doc, 'People')
      const field = addField(doc, { name: 'Owner', kind: 'reference' })
      setFieldTarget(doc, field.id, people.id)
      setFieldListed(doc, field.id, false)
      return { field: field.id, people: people.id, place: { map: 'fields', id: field.id, key: 'unlisted' } }
    }
    const { doc, field, people } = argued(make, [null, true])
    expect(referringFields(doc, people).map((each) => each.id)).toEqual([field])
    expect(getField(doc, field)).toMatchObject({ listed: true, unsettled: ['listed'] })
    for (const [value, listed] of [[true, false], [null, true]] as const) {
      const { doc, field, people, place } = argued(make, [null, true])
      settlePlaceConflict(doc, place, value)
      expect(referringFields(doc, people).some((each) => each.id === field)).toBe(listed)
    }
  })

  it('owns nothing while whether a reference owns its record is in conflict: deleting what it points at leaves the record, and counts it as no record taken', () => {
    const make = (doc: Y.Doc) => {
      addTable(doc, 'Things', THINGS)
      const people = addTable(doc, 'People')
      const owner = addRecord(doc, { parent: inTable(people.id) })
      const field = addField(doc, { name: 'Owner', kind: 'reference' })
      setFieldTarget(doc, field.id, people.id)
      setFieldOwned(doc, field.id, true)
      const label = addField(doc, { name: 'Label', kind: 'text' })
      const owned = addRecord(doc, { values: { [field.id]: owner.id, [label.id]: 'Bike' } })
      return { field: field.id, owner: owner.id, owned: owned.id, place: { map: 'fields', id: field.id, key: 'owned' } }
    }
    const { doc, field, owner, owned } = argued(make, [null, true])
    expect(getField(doc, field)).toMatchObject({ owned: false, unsettled: ['owned'] })
    expect(lossOf(doc, { record: owner })).toEqual({ records: 0, belonging: 0, values: 1, stopped: [] })
    deleteRecord(doc, owner)
    expect(getRecord(doc, owned)).not.toBeNull()

    for (const [value, taken] of [[true, true], [null, false]] as const) {
      const { doc, owner, owned, place } = argued(make, [null, true])
      settlePlaceConflict(doc, place, value)
      expect(lossOf(doc, { record: owner }).belonging).toBe(taken ? 1 : 0)
      deleteRecord(doc, owner)
      expect(getRecord(doc, owned) === null).toBe(taken)
    }
  })

  it('names every record of a table as unsettled while which field names them is in conflict', () => {
    const make = (doc: Y.Doc) => {
      addField(doc, { name: 'Name', kind: 'text', id: 'name' })
      addField(doc, { name: 'Nickname', kind: 'text', id: 'nickname' })
      setNameField(doc, THINGS, 'nickname')
      addRecord(doc, { values: { name: 'Robert', nickname: 'Bob' }, id: 'bob' })
      return { place: { map: 'tables', id: THINGS, key: 'nameBy' } }
    }
    const { doc } = argued(make, ['name', 'nickname'])
    expect(recordName(doc, getRecord(doc, 'bob')!)).toBe(UNSETTLED)
    expect(recordTitle(doc, getRecord(doc, 'bob')!)).toBe('Unsettled')
    expect(listTables(doc).find((table) => table.id === THINGS)!.unsettled).toEqual(['nameBy'])
    for (const [value, called] of [['name', 'Robert'], ['nickname', 'Bob']] as const) {
      const { doc, place } = argued(make, ['name', 'nickname'])
      settlePlaceConflict(doc, place, value)
      expect(recordName(doc, getRecord(doc, 'bob')!)).toBe(called)
    }
  })

  it('leaves a calculation unsettled on every record while what it reads is in conflict', () => {
    const make = (doc: Y.Doc) => {
      addTable(doc, 'Things', THINGS)
      addTable(doc, 'People', 'people')
      addRecord(doc, { parent: inTable('people'), id: 'ada' })
      for (const id of ['owner', 'maker']) setFieldTarget(doc, addField(doc, { name: id, kind: 'reference', id }).id, 'people')
      addRecord(doc, { values: { owner: 'ada', maker: 'ada' } })
      addRecord(doc, { values: { owner: 'ada' } })
      addField(doc, { name: 'Count', kind: 'calculated', parent: 'people', id: 'count' })
      setCalculation(doc, 'count', { over: 'maker', sum: null })
      return { place: { map: 'fields', id: 'count', key: 'over' } }
    }
    const ada = (doc: Y.Doc) => listRecords(doc, inTable('people'))[0]!
    const { doc } = argued(make, ['owner', 'maker'])
    expect(ada(doc).unsettled).toEqual(['count'])
    expect(ada(doc).values).not.toHaveProperty('count')
    expect(getField(doc, 'count')).toMatchObject({ calc: null, unsettled: ['calc'] })
    for (const [value, counted] of [['owner', 2], ['maker', 1]] as const) {
      const { doc, place } = argued(make, ['owner', 'maker'])
      settlePlaceConflict(doc, place, value)
      expect(ada(doc).values.count).toBe(counted)
    }
  })

  it('is settled by writing that part of the configuration, as a value is by writing it: whoever writes has seen every candidate this copy holds', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Notes', kind: 'text' })
    const other = addField(doc, { name: 'Other', kind: 'text' })
    for (const key of ['description', 'required', 'hidden', 'unique', 'default', 'limits']) {
      addPlaceConflict(doc, { map: 'fields', id: field.id, key }, [{ value: 'x', by: 'Ana' }, { value: 'y', by: 'Ben' }])
    }
    addPlaceConflict(doc, { map: 'tables', id: THINGS, key: 'nameBy' }, [{ value: field.id, by: 'Ana' }, { value: other.id, by: 'Ben' }])
    setFieldRules(doc, field.id, { description: 'Kept', required: true })
    setFieldHidden(doc, field.id, false)
    expect(listPlaceConflicts(doc).map((each) => each.key).sort()).toEqual(['default', 'limits', 'nameBy', 'unique'])
    setFieldUnique(doc, field.id, true)
    setFieldRules(doc, field.id, { defaultValue: 'Hi', limits: null })
    setNameField(doc, THINGS, other.id)
    expect(listPlaceConflicts(doc)).toEqual([])
    expect(getField(doc, field.id)).toMatchObject({ description: 'Kept', required: true, unique: true, defaultValue: 'Hi' })
  })
})

describe('a name, a place, a kind and what a reference points at in conflict, which stand as combining kept them', () => {
  const two = (kept: Value, other: Value) => [{ value: other, by: 'Ana' }, { value: kept, by: 'Ben' }]

  it('reads each as what combining kept, which it lists as standing', () => {
    const doc = new Y.Doc()
    addTable(doc, 'Things', THINGS)
    const people = addTable(doc, 'People')
    const field = addField(doc, { name: 'Owner', kind: 'reference' })
    setFieldTarget(doc, field.id, people.id)
    const count = addField(doc, { name: 'Count', kind: 'number' })
    const record = addRecord(doc)
    addRecord(doc)
    moveRecord(doc, record.id, 0)
    const order = getRecord(doc, record.id)!.order
    addPlaceConflict(doc, { map: 'fields', id: field.id, key: 'name' }, two('Owner', 'Keeper'))
    addPlaceConflict(doc, { map: 'fields', id: field.id, key: 'target' }, two(people.id, THINGS))
    addPlaceConflict(doc, { map: 'fields', id: field.id, key: 'several' }, two(null, true))
    addPlaceConflict(doc, { map: 'fields', id: count.id, key: 'kind' }, two('number', 'text'))
    addPlaceConflict(doc, { map: 'records', id: record.id, key: '$order' }, two(order, 'zzz'))
    expect(getField(doc, field.id)).toMatchObject({ name: 'Owner', target: { level: people.id }, several: false })
    expect(getField(doc, field.id)).not.toHaveProperty('unsettled')
    expect(getField(doc, count.id)!.kind).toBe('number')
    expect(listRecords(doc, things)[0]!.id).toBe(record.id)
    expect(listPlaceConflicts(doc).map((each) => [each.key, each.standing])).toEqual([
      ['name', 'Owner'],
      ['target', people.id],
      ['several', null],
      ['kind', 'number'],
      ['$order', order],
    ])
  })

  it.todo('gives a name in conflict no value: what combining kept stands for a field’s, a table’s and a choice’s name')
  it.todo('gives a place in conflict no value: what combining kept stands for a record’s place and a field’s, a choice’s and a table’s order')
  it.todo('gives a kind in conflict no value: what combining kept stands for a field’s kind, what a reference points at, whether it holds several, the table a field belongs to and the field a choice belongs to')
  it.todo('names, among what deleting a field stops, a calculation that would read it once its sources in conflict are settled')
})

describe('who a conflict entry says set each value', () => {
  it('is the writer id the entry stores, and nobody known for an entry stored with a name, which nothing recorded', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Name', kind: 'text' })
    const record = addRecord(doc, { values: { [field.id]: 'first' } })
    addPlaceConflict(doc, { map: 'fields', id: field.id, key: 'name' }, [{ value: 'Title', by: 'u-ana' }])
    doc.getMap('conflicts').set(`fields|${field.id}|name|old`, { value: 'Label', by: 'Ben' })
    doc.getMap('conflicts').set(`records|${record.id}|${field.id}|old`, { value: 'second', by: 'Ben' })
    doc.getMap('conflicts').set(`records|${record.id}|${field.id}|new`, { value: 'third', writer: 'agent:u-ana' })
    expect(listPlaceConflicts(doc)[0]!.candidates).toEqual([
      { value: 'Title', by: 'u-ana' },
      { value: 'Label', by: 'unknown' },
      { value: 'Name', by: 'unknown' },
    ])
    expect(listRecords(doc)[0]!.conflicts?.[field.id]).toEqual([
      { value: 'second', by: 'unknown' },
      { value: 'third', by: 'agent:u-ana' },
      { value: 'first', by: 'unknown' },
    ])
  })

  it('is kept by the place it is in conflict at, read back from its key', () => {
    expect(placeOfEntry('fields|f1|name|x1')).toEqual({ map: 'fields', id: 'f1', key: 'name' })
    expect(placeOfEntry('records|r1|f1|x1')).toEqual({ map: 'records', id: 'r1', key: 'f1' })
    expect(placeOfEntry('records|r1|$order|x1')).toEqual({ map: 'records', id: 'r1', key: '$order' })
    expect(placeOfEntry('records|r1|f1')).toBeNull()
    expect(valueOfEntry('records|r1|f1|x1')).toEqual({ record: 'r1', field: 'f1' })
    expect(valueOfEntry('records|r1|$order|x1')).toBeNull()
    expect(valueOfEntry('fields|f1|name|x1')).toBeNull()
  })
})

describe('a record’s values and every other place in conflict, kept in one map', () => {
  function scene() {
    const doc = new Y.Doc()
    const name = addField(doc, { name: 'Name', kind: 'text' })
    const note = addField(doc, { name: 'Note', kind: 'text' })
    const record = addRecord(doc, { values: { [name.id]: 'first', [note.id]: 'a' } })
    const other = addRecord(doc, { values: { [name.id]: 'one' } })
    const order = { map: 'records', id: record.id, key: '$order' }
    const label = { map: 'fields', id: name.id, key: 'name' }
    addConflict(doc, record.id, name.id, [{ value: 'second', by: 'u-ana' }])
    addConflict(doc, record.id, note.id, [{ value: 'b', by: 'u-ana' }])
    addConflict(doc, other.id, name.id, [{ value: 'two', by: 'u-ben' }])
    addPlaceConflict(doc, order, [{ value: 'zz', by: 'u-ben' }])
    addPlaceConflict(doc, label, [{ value: 'Title', by: 'u-ana' }])
    const keys = () => [...doc.getMap('conflicts').keys()].map((key) => key.split('|').slice(0, 3).join('|')).sort()
    return { doc, name, note, record, other, order, label, keys }
  }

  it('holds every entry under its place in the one map', () => {
    const { doc, name, note, record, other, keys } = scene()
    expect(doc.share.has('collisions')).toBe(false)
    expect(keys()).toEqual(
      [`records|${record.id}|${name.id}`, `records|${record.id}|${note.id}`, `records|${other.id}|${name.id}`, `records|${record.id}|$order`, `fields|${name.id}|name`].sort(),
    )
  })

  it('lists a value in conflict only as a value, and a name or a place only as a place', () => {
    const { doc, name, note, record, other } = scene()
    expect(listPlaceConflicts(doc).map((each) => `${each.map}|${each.id}|${each.key}`).sort()).toEqual([`fields|${name.id}|name`, `records|${record.id}|$order`].sort())
    expect(listConflicts(doc).map((each) => `${each.record.id}|${each.field.id}`).sort()).toEqual([`${record.id}|${name.id}`, `${record.id}|${note.id}`, `${other.id}|${name.id}`].sort())
    expect(getRecord(doc, record.id)!.conflicts?.[name.id]?.map((each) => each.value)).toEqual(['second', 'first'])
  })

  it('settles a record’s place and leaves its values in conflict, and settles a value and leaves its place in conflict', () => {
    const { doc, name, record, order, keys } = scene()
    settlePlaceConflict(doc, order, 'zz')
    expect(keys()).not.toContain(`records|${record.id}|$order`)
    expect(keys()).toContain(`records|${record.id}|${name.id}`)
    expect(getRecord(doc, record.id)!.conflicts).toHaveProperty(name.id)

    const again = scene()
    setValue(again.doc, again.record.id, again.name.id, 'second')
    expect(again.keys()).not.toContain(`records|${again.record.id}|${again.name.id}`)
    expect(again.keys()).toEqual(expect.arrayContaining([`records|${again.record.id}|$order`, `records|${again.record.id}|${again.note.id}`, `fields|${again.name.id}|name`]))
    expect(listPlaceConflicts(again.doc)).toHaveLength(2)
  })

  it('clears no value in conflict as though it were a place', () => {
    const { doc, name, record, keys } = scene()
    const before = keys()
    clearPlaceConflict(doc, { map: 'records', id: record.id, key: name.id })
    expect(keys()).toEqual(before)
  })

  it('takes out a deleted record’s values in conflict and leaves every other entry', () => {
    const { doc, name, record, other, keys } = scene()
    deleteRecord(doc, record.id)
    expect(keys()).toEqual([`records|${other.id}|${name.id}`, `records|${record.id}|$order`, `fields|${name.id}|name`].sort())
  })

  it('takes out a deleted field’s values in conflict and leaves every other entry', () => {
    const { doc, name, note, record, keys } = scene()
    deleteField(doc, name.id)
    expect(keys()).toEqual([`records|${record.id}|${note.id}`, `records|${record.id}|$order`, `fields|${name.id}|name`].sort())
  })
})
