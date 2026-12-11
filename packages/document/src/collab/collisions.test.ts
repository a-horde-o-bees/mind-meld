import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { flagCollision, listCollisions, settleCollision } from './collisions'
import { deleteField, renameField } from './records'
import { addField, addRecord, listFields, listRecords } from './things'

describe('names, settings and places set without sight of each other', () => {
  it('lists every value set with what stands among them, until one is said to hold', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Label', kind: 'text' })
    const place = { map: 'fields', id: field.id, key: 'name' }
    expect(flagCollision(doc, place, [{ value: 'Title', by: 'Ana' }, { value: 'Label', by: 'Ben' }])).toBe(true)
    expect(listCollisions(doc)).toEqual([{ ...place, standing: 'Label', candidates: [{ value: 'Title', by: 'Ana' }, { value: 'Label', by: 'Ben' }] }])
    expect(listFields(doc)[0]!.name).toBe('Label')
    settleCollision(doc, place, 'Title')
    expect(listFields(doc)[0]!.name).toBe('Title')
    expect(listCollisions(doc)).toEqual([])
  })

  it('counts what was written since, without seeing the flag, as another candidate', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Label', kind: 'text' })
    flagCollision(doc, { map: 'fields', id: field.id, key: 'name' }, [{ value: 'Title', by: 'Ana' }, { value: 'Label', by: 'Ben' }])
    renameField(doc, field.id, 'Heading')
    expect(listCollisions(doc)[0]!.candidates.map((each) => each.value)).toEqual(['Title', 'Label', 'Heading'])
  })

  it('changes a field’s kind the way the app does, converting its values', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Count', kind: 'text' })
    addRecord(doc, { values: { [field.id]: '12' } })
    const place = { map: 'fields', id: field.id, key: 'kind' }
    flagCollision(doc, place, [{ value: 'number', by: 'Ana' }, { value: 'text', by: 'Ben' }])
    settleCollision(doc, place, 'number')
    expect(listRecords(doc)[0]!.values).toEqual({ [field.id]: 12 })
  })

  it('flags where a record sits but not its values, and nothing on what is gone', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Name', kind: 'text' })
    const record = addRecord(doc, {})
    const two = [{ value: 'a', by: null }, { value: 'b', by: null }]
    expect(flagCollision(doc, { map: 'records', id: record.id, key: '$order' }, two)).toBe(true)
    expect(flagCollision(doc, { map: 'records', id: record.id, key: field.id }, two)).toBe(false)
    expect(flagCollision(doc, { map: 'links', id: 'x', key: 'y' }, two)).toBe(false)
    flagCollision(doc, { map: 'fields', id: field.id, key: 'name' }, two)
    deleteField(doc, field.id)
    expect(listCollisions(doc).map((each) => each.map)).toEqual(['records'])
  })
})
