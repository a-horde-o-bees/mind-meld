import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { addField, addRecord, addTable, deleteRecord, getRecord, inTable, listRecords, lossOf, moveRecord, setCalculation, setFieldTarget, setValue, RefusedChange } from './records'

/** Two tables of records, a reference from one into the other with a count over it, and the ids of each. */
function shop(count = 30) {
  const doc = new Y.Doc()
  addTable(doc, 'Shops', 'shops')
  addTable(doc, 'Orders', 'orders')
  const shop = addField(doc, { name: 'Name', kind: 'text', parent: 'shops' })
  const what = addField(doc, { name: 'What', kind: 'text', parent: 'orders' })
  const at = addField(doc, { name: 'At', kind: 'reference', parent: 'orders' })
  setFieldTarget(doc, at.id, 'shops')
  const orders = addField(doc, { name: 'Orders', kind: 'calculated', parent: 'shops' })
  setCalculation(doc, orders.id, { over: at.id, sum: null })
  const shops = Array.from({ length: 3 }, (_, index) => addRecord(doc, { parent: inTable('shops'), values: { [shop.id]: `Shop ${index}` } }).id)
  const made = Array.from({ length: count }, (_, index) => addRecord(doc, { parent: inTable('orders'), values: { [what.id]: `Order ${index}`, [at.id]: shops[index % 3]! } }).id)
  return { doc, shop, what, at, orders, shops, made, fieldIds: new Set([shop.id, what.id, at.id, orders.id]) }
}

/** Every value a call reads from a record entry, by the record. */
function readsOfValues(fieldIds: Set<string>) {
  const read = new Set<string>()
  const get = Y.Map.prototype.get
  vi.spyOn(Y.Map.prototype, 'get').mockImplementation(function (this: Y.Map<unknown>, key: string) {
    // A record is a map inside the map of records; the fields themselves sit in a map at the top.
    if (this._item !== null && fieldIds.has(key)) read.add(this._item.parentSub!)
    return get.call(this, key)
  })
  return read
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('finding a record', () => {
  it('reads one record whatever its table, giving what listing its table gives', () => {
    const { doc, shops, made, orders } = shop()
    for (const id of [...shops, ...made]) {
      const parent = getRecord(doc, id)!.parent
      expect(getRecord(doc, id)).toEqual(listRecords(doc, parent).find((record) => record.id === id))
    }
    expect(getRecord(doc, shops[0]!)!.values).toMatchObject({ [orders.id]: 10 })
  })

  it('reads the values of no other record to find, change or add one', () => {
    const { doc, made, what, fieldIds } = shop()
    const read = readsOfValues(fieldIds)
    getRecord(doc, made[4]!)
    setValue(doc, made[4]!, what.id, 'Changed')
    moveRecord(doc, made[4]!, 0)
    expect([...read]).toEqual([made[4]])
    read.clear()
    addRecord(doc, { parent: inTable('orders'), values: { [what.id]: 'New' } })
    expect([...read]).toEqual([])
  })

  it('reads only the records a removal takes, and the references of the rest, to count what it loses', () => {
    const { doc, made, at, fieldIds } = shop()
    const read = readsOfValues(new Set([...fieldIds].filter((id) => id !== at.id)))
    expect(lossOf(doc, { record: made[7]! })).toEqual({ records: 0, belonging: 0, values: 0, stopped: [] })
    expect([...read]).toEqual([made[7]])
  })

  it('finds no record kept under a parent record rather than a table, as listing finds none there', () => {
    const { doc, made, what } = shop()
    const entry = new Y.Map<unknown>()
    doc.transact(() => {
      entry.set('$order', 'V')
      entry.set('$parent', made[0]!)
      entry.set('$field', what.id)
      entry.set(what.id, 'Under a record')
      doc.getMap('records').set('nested', entry)
    })
    expect(listRecords(doc, { record: made[0]!, field: what.id })).toEqual([])
    expect(getRecord(doc, 'nested')).toBeNull()
    expect(() => setValue(doc, 'nested', what.id, 'x')).toThrow(RefusedChange)
    expect(listRecords(doc, inTable('orders')).map((record) => record.id)).toEqual(made)
  })

  it('finds no record of a table removed while it was being added elsewhere, and adds none there', () => {
    const { doc, what } = shop()
    const peer = new Y.Doc()
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc))
    const late = addRecord(peer, { parent: inTable('orders'), values: { [what.id]: 'Late' } })
    doc.getMap('tables').delete('orders')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer))
    expect(doc.getMap('records').has(late.id)).toBe(true)
    expect(getRecord(doc, late.id)).toBeNull()
    expect(listRecords(doc, inTable('orders'))).toEqual([])
    expect(() => addRecord(doc, { parent: inTable('orders') })).toThrow('no table orders')
    expect(() => deleteRecord(doc, late.id)).not.toThrow()
  })

  it('counts a calculation over records found one at a time as listing counts it', () => {
    const { doc, shops, orders } = shop(9)
    expect(shops.map((id) => getRecord(doc, id)!.values[orders.id])).toEqual([3, 3, 3])
  })
})
