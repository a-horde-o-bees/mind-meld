import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyChanges } from './operations'
import { getRecord } from './records'
import { rowFrames, rowSummary } from './rows'
import { applyTemplate, TEMPLATES } from './templates'

function orders() {
  const doc = new Y.Doc()
  applyTemplate(doc, TEMPLATES.find((template) => template.key === 'restaurants')!)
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

describe('a row as frames', () => {
  it('gives one frame for each field with something to say, keeping the line breaks of what it holds', () => {
    const { doc, sam } = orders()
    expect(rowFrames(doc, sam)).toEqual([{ field: 'o-items', name: 'Orders', text: 'Burger\n- pickles\n+ cheese\n\nFries' }])
  })

  it('leaves out a field with nothing to say, and the one the row is already listed under', () => {
    const { doc, sam } = orders()
    expect(rowFrames(doc, sam, undefined, 'o-items')).toEqual([])
    const [riley] = applyChanges(doc, [{ op: 'add_record', parent: { record: sam.parent!.record, field: 'r-orders' }, values: { 'o-who': 'Riley' } }])
    expect(rowFrames(doc, getRecord(doc, riley!.id)!)).toEqual([])
  })

  it('reads on one line where a row is a single line of text: items apart by commas, their own lines by spaces', () => {
    const { doc, sam } = orders()
    expect(rowSummary(doc, sam)).toBe('Burger - pickles + cheese, Fries')
  })
})
