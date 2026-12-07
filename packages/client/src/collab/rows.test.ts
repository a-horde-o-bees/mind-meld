import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyChanges } from './operations'
import { getField, getRecord } from './records'
import { frameOf, rowSummary } from './rows'
import { NESTED } from './nested-shape'
import { applyTemplate } from './templates'

function orders() {
  const doc = new Y.Doc()
  applyTemplate(doc, NESTED)
  const created = applyChanges(doc, [
    { op: 'add_record', values: { 'r-name': 'Diner' }, as: 'diner' },
    {
      op: 'add_record',
      parent: { record: '@diner', field: 'r-orders' },
      values: { 'o-who': 'Sam' },
      items: {
        'o-items': [
          { values: { 'i-what': 'Burger\n- pickles\n+ cheese', 'i-active': true } },
          { values: { 'i-what': 'Soup' } },
          { values: { 'i-what': 'Fries', 'i-active': true } },
        ],
      },
    },
  ])
  return { doc, sam: getRecord(doc, created[1]!.id)! }
}

describe('a field on a row', () => {
  it('gives a part for each record gathered into it, line breaks kept', () => {
    const { doc, sam } = orders()
    expect(frameOf(doc, getField(doc, 'o-items')!, sam)).toEqual({ field: 'o-items', name: 'Orders', parts: ['Burger\n- pickles\n+ cheese', 'Fries'], gathered: true })
  })

  it('is nothing when the field has nothing to say', () => {
    const { doc, sam } = orders()
    const [riley] = applyChanges(doc, [{ op: 'add_record', parent: { record: sam.parent!.record, field: 'r-orders' }, values: { 'o-who': 'Riley' } }])
    expect(frameOf(doc, getField(doc, 'o-items')!, getRecord(doc, riley!.id)!)).toBeNull()
  })

  it('reads on one line where a row is a single line of text: items apart by commas, their own lines by spaces', () => {
    const { doc, sam } = orders()
    expect(rowSummary(doc, sam)).toBe('Burger - pickles + cheese, Fries')
  })
})
