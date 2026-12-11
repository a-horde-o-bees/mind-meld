import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyChanges } from './operations'
import { flagConflict, getField, getRecord } from './records'
import { frameOf, recordName, recordTitle } from './rows'
import { UNSETTLED, UNSETTLED_WORDS } from '../lib/unsettled'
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

describe('what a record is called', () => {
  it('is unsettled while the value that names it is in conflict, and says so in words where only words will do', () => {
    const { doc, sam } = orders()
    const diner = getRecord(doc, sam.values['o-restaurant'] as string)!
    expect([recordName(doc, diner), recordTitle(doc, diner)]).toEqual(['Diner', 'Diner'])
    flagConflict(doc, diner.id, 'r-name', [{ value: 'Dinah', by: 'Ana' }])
    const argued = getRecord(doc, diner.id)!
    expect(recordName(doc, argued)).toBe(UNSETTLED)
    expect(recordTitle(doc, argued)).toBe(UNSETTLED_WORDS)
    expect(frameOf(doc, getField(doc, 'o-restaurant')!, getRecord(doc, sam.id)!)).toEqual({ field: 'o-restaurant', name: 'Restaurant', parts: [UNSETTLED_WORDS] })
  })

  it('is untitled where nothing names it, and unsettled by nothing but the value that would', () => {
    const { doc, riley } = orders()
    flagConflict(doc, riley.id, 'o-who', [{ value: 'Rex', by: 'Ana' }])
    // Orders are named by what was ordered, which Riley's has nothing in.
    const argued = getRecord(doc, riley.id)!
    expect(argued.unsettled).toEqual(['o-who'])
    expect([recordName(doc, argued), recordTitle(doc, argued)]).toEqual([null, 'Untitled'])
  })
})

