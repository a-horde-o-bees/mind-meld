import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addBlock, blockText, blocksIn, getBlock, listBlocks } from './blocks'
import { readMarkdown, writeMarkdown } from './markdown'
import { addChoice, addField, addTable, setFieldTarget, SchemaError } from './records'
import { fieldsFor, liftBlock, matchSlots, placeBlock, unfilled } from './saved-blocks'

/** Restaurants and their orders under ids that start with `prefix`, so two documents share names and no id. */
function eatery(prefix: string, choices: string[] = ['Waiting', 'Ready']): Y.Doc {
  const doc = new Y.Doc()
  const id = (name: string) => `${prefix}-${name}`
  addTable(doc, 'Restaurants', id('restaurants'))
  addTable(doc, 'Orders', id('orders'))
  addField(doc, { id: id('name'), name: 'Restaurant', kind: 'text', parent: id('restaurants') })
  addField(doc, { id: id('at'), name: 'Restaurant', kind: 'reference', parent: id('orders') })
  addField(doc, { id: id('who'), name: 'Who', kind: 'person', parent: id('orders') })
  addField(doc, { id: id('order'), name: 'Order', kind: 'text', parent: id('orders') })
  addField(doc, { id: id('active'), name: 'Active', kind: 'checkbox', parent: id('orders') })
  addField(doc, { id: id('state'), name: 'State', kind: 'choice', parent: id('orders') })
  setFieldTarget(doc, id('at'), id('restaurants'))
  for (const name of choices) addChoice(doc, id('state'), name, id(name.toLowerCase()))
  return doc
}

/** A table of restaurants whose row opens a page: the restaurant's name, a note in words of the page's own, and its orders still waiting. */
function screens(doc: Y.Doc, prefix: string): string {
  const id = (name: string) => `${prefix}-${name}`
  const page = addBlock(doc, { kind: 'record', name: 'Restaurant', of: id('restaurants') }, { id: id('page') })
  addBlock(doc, { kind: 'field', field: id('name') }, { in: page.id })
  const note = addBlock(doc, { kind: 'text', name: 'How to order' }, { in: page.id })
  writeMarkdown(blockText(doc, note.id), 'Call **before noon**.')
  addBlock(
    doc,
    {
      kind: 'list',
      name: 'Waiting',
      of: id('orders'),
      through: id('at'),
      fields: [id('order'), id('who')],
      tick: id('active'),
      sort: [{ field: id('order'), descending: false }],
      filters: [
        { field: id('active'), test: 'is', value: true },
        { field: id('state'), test: 'is', value: id('waiting') },
        { field: id('who'), test: 'is', value: 'u-ada' },
      ],
    },
    { in: page.id },
  )
  return addBlock(doc, { kind: 'table', name: 'Restaurants', of: id('restaurants'), fields: [id('name')], opens: page.id }).id
}

/** Blocks as they are laid out, told apart from a copy's by nothing but where each sits among the others. */
const laidOut = (doc: Y.Doc, ids: string[]): Record<string, unknown>[] =>
  ids.map((id) => {
    const { id: _id, order: _order, ...block } = getBlock(doc, id)! as unknown as Record<string, unknown>
    return { ...block, in: block.in === null ? null : ids.indexOf(block.in as string), ...(typeof block.opens === 'string' ? { opens: ids.indexOf(block.opens) } : {}) }
  })

describe('lifting a block out of its document', () => {
  it('takes the block, what is inside it and what its rows open, and names nothing of the document', () => {
    const doc = eatery('a')
    const { saved, wired } = liftBlock(doc, screens(doc, 'a'))

    expect(saved.name).toBe('Restaurants')
    expect(saved.blocks.map((piece) => [piece.id, piece.in, piece.block.kind])).toEqual([
      ['b1', null, 'table'],
      ['b2', null, 'record'],
      ['b3', 'b2', 'field'],
      ['b4', 'b2', 'text'],
      ['b5', 'b2', 'list'],
    ])
    expect(saved.blocks[0]!.block).toMatchObject({ of: 't1', fields: ['t1.f1'], opens: 'b2' })
    expect(saved.blocks[3]!.text).toBe('Call **before noon**.')
    expect(JSON.stringify(saved)).not.toMatch(/a-(restaurants|orders|name|at|who|order|active|state|page)\b/)
    expect(wired).toMatchObject({ t1: 'a-restaurants', 't1.f1': 'a-name', t2: 'a-orders' })
  })

  it('makes a slot of each table and field it names, saying the kind it needs and what a reference points at', () => {
    const doc = eatery('a')
    const { saved } = liftBlock(doc, screens(doc, 'a'))
    expect(saved.slots).toEqual([
      { id: 't1', name: 'Restaurants', fields: [{ id: 't1.f1', name: 'Restaurant', kind: 'text' }] },
      {
        id: 't2',
        name: 'Orders',
        fields: [
          { id: 't2.f1', name: 'Restaurant', kind: 'reference', target: 't1' },
          { id: 't2.f2', name: 'Active', kind: 'checkbox' },
          { id: 't2.f3', name: 'Order', kind: 'text' },
          { id: 't2.f4', name: 'Who', kind: 'person' },
          { id: 't2.f5', name: 'State', kind: 'choice', choices: { 'a-waiting': 'Waiting' } },
        ],
      },
    ])
  })

  it('leaves behind a filter that names a person, a record or a document, and keeps the rest', () => {
    const doc = eatery('a')
    const { saved } = liftBlock(doc, screens(doc, 'a'))
    const list = saved.blocks[4]!.block
    expect(list.kind === 'list' && list.filters).toEqual([
      { field: 't2.f2', test: 'is', value: true },
      { field: 't2.f5', test: 'is', value: 'a-waiting' },
    ])
  })

  it('lifts a block from inside another on its own, without the block it sat in', () => {
    const doc = eatery('a')
    screens(doc, 'a')
    const list = listBlocks(doc).find((block) => block.kind === 'list')!
    const { saved } = liftBlock(doc, list.id)
    expect(saved.blocks.map((piece) => [piece.in, piece.block.kind])).toEqual([[null, 'list']])
    expect(saved.slots.map((slot) => slot.name)).toEqual(['Orders'])
    expect(saved.slots[0]!.fields[0]).toEqual({ id: 't1.f1', name: 'Restaurant', kind: 'reference' })
  })

  it('refuses a block that is not there', () => {
    expect(() => liftBlock(eatery('a'), 'nope')).toThrow(SchemaError)
  })
})

describe('filling the slots of a saved block', () => {
  it('fills every slot unasked in a document whose tables and fields have the same names and kinds', () => {
    const from = eatery('a')
    const { saved } = liftBlock(from, screens(from, 'a'))
    expect(matchSlots(eatery('b'), saved)).toEqual({ t1: 'b-restaurants', 't1.f1': 'b-name', t2: 'b-orders', 't2.f1': 'b-at', 't2.f2': 'b-active', 't2.f3': 'b-order', 't2.f4': 'b-who', 't2.f5': 'b-state' })
  })

  it('takes a table under another name when it is the only one with every field the slot needs', () => {
    const from = eatery('a')
    const { saved } = liftBlock(from, screens(from, 'a'))
    const into = new Y.Doc()
    addTable(into, 'Places', 'places')
    addField(into, { id: 'p-name', name: 'Restaurant', kind: 'text', parent: 'places' })
    addTable(into, 'People', 'people')
    addField(into, { id: 'pe-name', name: 'Name', kind: 'text', parent: 'people' })
    expect(matchSlots(into, saved)).toEqual({ t1: 'places', 't1.f1': 'p-name' })

    addTable(into, 'Cafes', 'cafes')
    addField(into, { id: 'c-name', name: 'Restaurant', kind: 'text', parent: 'cafes' })
    expect(matchSlots(into, saved)).toEqual({})
  })

  it('leaves a field of the same name and another kind to be asked about, and offers the fields of the kind needed', () => {
    const from = eatery('a')
    const { saved } = liftBlock(from, screens(from, 'a'))
    const into = new Y.Doc()
    addTable(into, 'Restaurants', 'r')
    addField(into, { id: 'r-name', name: 'Restaurant', kind: 'number', parent: 'r' })
    addField(into, { id: 'r-called', name: 'Called', kind: 'text', parent: 'r' })
    expect(matchSlots(into, saved)).toEqual({ t1: 'r' })
    expect(fieldsFor(into, saved.slots[0]!.fields[0]!, 'r').map((field) => field.id)).toEqual(['r-called'])
  })

  it('says what is left to fill, and what a field cannot fill', () => {
    const from = eatery('a')
    const { saved } = liftBlock(from, screens(from, 'a'))
    const into = eatery('b')
    const whole = matchSlots(into, saved)
    expect(unfilled(into, saved, whole)).toEqual([])

    const { t2: _orders, ...withoutOrders } = whole
    expect(unfilled(into, saved, withoutOrders)).toEqual(['Orders needs a table'])
    expect(unfilled(into, saved, { ...whole, 't2.f3': 'b-active' })).toEqual(['Order needs a field of the same kind'])
    expect(unfilled(into, saved, { ...whole, 't2.f3': 'b-name' })).toEqual(['Order needs a field of the table that fills Orders'])

    addField(into, { id: 'b-also', name: 'Also at', kind: 'reference', parent: 'b-orders' })
    setFieldTarget(into, 'b-also', 'b-orders')
    expect(unfilled(into, saved, { ...whole, 't2.f1': 'b-also' })).toEqual(['Restaurant needs a reference to the table that fills Restaurants'])
  })
})

describe('placing a saved block', () => {
  it('copies it into another document wired to what fills its slots, with the words of its text', () => {
    const from = eatery('a')
    const top = screens(from, 'a')
    const { saved } = liftBlock(from, top)
    const into = eatery('b')
    const ids = placeBlock(into, saved, matchSlots(into, saved))

    expect(ids).toHaveLength(5)
    const [table, page, , note, list] = ids.map((id) => getBlock(into, id)!)
    expect(table).toMatchObject({ kind: 'table', name: 'Restaurants', in: null, of: 'b-restaurants', fields: ['b-name'], opens: page!.id })
    expect(page).toMatchObject({ kind: 'record', in: null, of: 'b-restaurants' })
    expect(blocksIn(into, page!.id).map((block) => block.kind)).toEqual(['field', 'text', 'list'])
    expect(readMarkdown(blockText(into, note!.id))).toBe('Call **before noon**.')
    expect(list).toMatchObject({
      of: 'b-orders',
      through: 'b-at',
      fields: ['b-order', 'b-who'],
      tick: 'b-active',
      sort: [{ field: 'b-order', descending: false }],
      filters: [
        { field: 'b-active', test: 'is', value: true },
        { field: 'b-state', test: 'is', value: 'b-waiting' },
      ],
    })
  })

  it('drops a filter on a choice the field that fills its slot does not have', () => {
    const from = eatery('a')
    const { saved } = liftBlock(from, screens(from, 'a'))
    const into = eatery('b', ['Ready'])
    const ids = placeBlock(into, saved, matchSlots(into, saved))
    expect(getBlock(into, ids[4]!)).toMatchObject({ filters: [{ field: 'b-active', test: 'is', value: true }] })
  })

  it('places a second copy in the document it was saved from, laid out as the first', () => {
    const doc = eatery('a')
    const top = screens(doc, 'a')
    const before = listBlocks(doc).length
    const { saved, wired } = liftBlock(doc, top)
    const ids = placeBlock(doc, saved, wired)

    expect(listBlocks(doc)).toHaveLength(before * 2)
    const original = [top, 'a-page', ...blocksIn(doc, 'a-page').map((block) => block.id)]
    // The copy is the original but for the filter that named a person.
    const withoutPerson = laidOut(doc, original).map((block) => (block.kind === 'list' ? { ...block, filters: (block.filters as unknown[]).slice(0, 2) } : block))
    expect(laidOut(doc, ids)).toEqual(withoutPerson)
  })

  it('goes inside a block that hands it the record it needs, and nowhere it does not fit', () => {
    const doc = eatery('a')
    screens(doc, 'a')
    const list = listBlocks(doc).find((block) => block.kind === 'list')!
    const { saved, wired } = liftBlock(doc, list.id)

    const other = addBlock(doc, { kind: 'record', name: 'Other page', of: 'a-restaurants' })
    const [placed] = placeBlock(doc, saved, wired, { in: other.id })
    expect(getBlock(doc, placed!)).toMatchObject({ kind: 'list', in: other.id, through: 'a-at' })

    const count = listBlocks(doc).length
    expect(() => placeBlock(doc, saved, wired)).toThrow('does not fit')
    expect(listBlocks(doc)).toHaveLength(count)
  })

  it('places nothing while a slot is unfilled', () => {
    const from = eatery('a')
    const { saved } = liftBlock(from, screens(from, 'a'))
    const into = eatery('b')
    expect(() => placeBlock(into, saved, { t1: 'b-restaurants', 't1.f1': 'b-name' })).toThrow('Orders needs a table')
    expect(listBlocks(into)).toEqual([])
  })
})
