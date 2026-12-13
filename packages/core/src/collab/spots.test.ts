import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addPlaceConflict } from './place-conflicts'
import { addConflict } from './records'
import { spotsOf } from './spots'
import { addField, addRecord } from './things'

const spotted = (doc: Y.Doc, change: () => void) => {
  const found: [string | null, string | null][] = []
  const listen = (tr: Y.Transaction) => found.push(...spotsOf(tr))
  doc.on('afterTransaction', listen)
  change()
  doc.off('afterTransaction', listen)
  return found
}

describe('the spots a conflict entry touches', () => {
  it('is the record and field of a value in conflict, and nothing for a name or a place in conflict', () => {
    const doc = new Y.Doc()
    const field = addField(doc, { name: 'Name', kind: 'text' })
    const record = addRecord(doc, { values: { [field.id]: 'first' } })
    expect(spotted(doc, () => addConflict(doc, record.id, field.id, [{ value: 'second', by: 'u-ana' }]))).toEqual([[record.id, field.id]])
    expect(spotted(doc, () => addPlaceConflict(doc, { map: 'fields', id: field.id, key: 'name' }, [{ value: 'Title', by: 'u-ana' }]))).toEqual([])
    expect(spotted(doc, () => addPlaceConflict(doc, { map: 'records', id: record.id, key: '$order' }, [{ value: 'zz', by: 'u-ana' }]))).toEqual([])
  })
})
