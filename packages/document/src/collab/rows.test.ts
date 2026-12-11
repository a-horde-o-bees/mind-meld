import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyChanges } from './operations'
import { getField, getRecord } from './records'
import { frameOf } from './rows'
import { applyTemplate, TEMPLATES } from './templates'

function orders() {
  const doc = new Y.Doc()
  applyTemplate(doc, TEMPLATES.find((each) => each.key === 'restaurants')!)
  const created = applyChanges(doc, [
    { op: 'add_record', table: 'f-restaurants', values: { 'r-name': 'Diner' }, as: 'diner' },
    { op: 'add_record', table: 'f-orders', values: { 'o-who': 'Sam', 'o-restaurant': '@diner' } },
    { op: 'add_record', table: 'f-orders', values: { 'o-who': 'Riley' } },
  ])
  return { doc, sam: getRecord(doc, created[1]!.id)!, riley: getRecord(doc, created[2]!.id)! }
}

describe('a field on a row', () => {
  it('names the record a reference points at', () => {
    const { doc, sam } = orders()
    expect(frameOf(doc, getField(doc, 'o-restaurant')!, sam)).toEqual({ field: 'o-restaurant', name: 'Restaurant', parts: ['Diner'] })
  })

  it('is nothing when the field has nothing to say', () => {
    const { doc, riley } = orders()
    expect(frameOf(doc, getField(doc, 'o-restaurant')!, riley)).toBeNull()
  })
})
