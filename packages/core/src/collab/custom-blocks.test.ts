import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addBlock, blockText, blocksIn, changeBlock, deleteBlock, getBlock, lacks, listBlocks, moveBlock } from './blocks'
import { readMarkdown, writeMarkdown } from './markdown'
import { addChoice, addField, addTable, deleteTable, getField, listChoices, listFields, listTables, setFieldTarget, RefusedChange } from './records'
import { applyChanges } from './operations'
import { calledAs, canMake, codeSavedBy, copyOf, deleteCustomBlock, exactFilling, fieldsFor, hasCode, heldOf, renameCustomBlock, saveBlock, saveOver, lackingOf, liftBlock, listCustomBlocks, matchSlots, newerFor, originOf, placeBlock, readCustomBlock, recordSavers, replaceCopy, saverOf, unfilled, type CustomBlock, type Filling } from './custom-blocks'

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
    const { customBlock, wired } = liftBlock(doc, screens(doc, 'a'))

    expect(customBlock.name).toBe('Restaurants')
    expect(customBlock.blocks.map((piece) => [piece.id, piece.in, piece.block.kind])).toEqual([
      ['b1', null, 'table'],
      ['b2', null, 'record'],
      ['b3', 'b2', 'field'],
      ['b4', 'b2', 'text'],
      ['b5', 'b2', 'list'],
    ])
    expect(customBlock.blocks[0]!.block).toMatchObject({ of: 't1', fields: ['t1.f1'], opens: 'b2' })
    expect(customBlock.blocks[3]!.text).toBe('Call **before noon**.')
    expect(JSON.stringify(customBlock)).not.toMatch(/a-(restaurants|orders|name|at|who|order|active|state|page)\b/)
    expect(wired).toMatchObject({ t1: 'a-restaurants', 't1.f1': 'a-name', t2: 'a-orders' })
  })

  it('makes a slot of each table and field it names, saying the kind it needs and what a reference points at', () => {
    const doc = eatery('a')
    const { customBlock } = liftBlock(doc, screens(doc, 'a'))
    expect(customBlock.slots).toEqual([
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
    const { customBlock } = liftBlock(doc, screens(doc, 'a'))
    const list = customBlock.blocks[4]!.block
    expect(list.kind === 'list' && list.filters).toEqual([
      { field: 't2.f2', test: 'is', value: true },
      { field: 't2.f5', test: 'is', value: 'a-waiting' },
    ])
  })

  it('lifts a block from inside another on its own, without the block it sat in', () => {
    const doc = eatery('a')
    screens(doc, 'a')
    const list = listBlocks(doc).find((block) => block.kind === 'list')!
    const { customBlock } = liftBlock(doc, list.id)
    expect(customBlock.blocks.map((piece) => [piece.in, piece.block.kind])).toEqual([[null, 'list']])
    expect(customBlock.slots.map((slot) => slot.name)).toEqual(['Orders'])
    expect(customBlock.slots[0]!.fields[0]).toEqual({ id: 't1.f1', name: 'Restaurant', kind: 'reference' })
  })

  it('is saved under what it was called where it had no name, and its copies are called that too', () => {
    const doc = eatery('a')
    const unnamed = addBlock(doc, { kind: 'list', of: 'a-orders', fields: ['a-order'] })
    const customBlock = calledAs(liftBlock(doc, unnamed.id).customBlock, 'List of Orders')
    expect(customBlock.name).toBe('List of Orders')
    expect(getBlock(doc, placeBlock(doc, customBlock, { t1: 'a-orders', 't1.f1': 'a-order' })[0]!)).toMatchObject({ name: 'List of Orders' })

    const named = calledAs(liftBlock(doc, screens(doc, 'a')).customBlock, 'Something else')
    expect([named.name, named.blocks[0]!.block.name]).toEqual(['Restaurants', 'Restaurants'])
  })

  it('refuses a block that is not there', () => {
    expect(() => liftBlock(eatery('a'), 'nope')).toThrow(RefusedChange)
  })
})

describe('filling the slots of a custom block', () => {
  it('fills every slot unasked in a document whose tables and fields have the same names and kinds', () => {
    const from = eatery('a')
    const { customBlock } = liftBlock(from, screens(from, 'a'))
    expect(matchSlots(eatery('b'), customBlock)).toEqual({ t1: 'b-restaurants', 't1.f1': 'b-name', t2: 'b-orders', 't2.f1': 'b-at', 't2.f2': 'b-active', 't2.f3': 'b-order', 't2.f4': 'b-who', 't2.f5': 'b-state' })
  })

  it('takes a table under another name when it is the only one with every field the slot needs', () => {
    const from = eatery('a')
    const { customBlock } = liftBlock(from, screens(from, 'a'))
    const into = new Y.Doc()
    addTable(into, 'Places', 'places')
    addField(into, { id: 'p-name', name: 'Restaurant', kind: 'text', parent: 'places' })
    addTable(into, 'People', 'people')
    addField(into, { id: 'pe-name', name: 'Name', kind: 'text', parent: 'people' })
    expect(matchSlots(into, customBlock)).toEqual({ t1: 'places', 't1.f1': 'p-name' })

    addTable(into, 'Cafes', 'cafes')
    addField(into, { id: 'c-name', name: 'Restaurant', kind: 'text', parent: 'cafes' })
    expect(matchSlots(into, customBlock)).toEqual({})
  })

  it('leaves a field of the same name and another kind to be asked about, and offers the fields of the kind needed', () => {
    const from = eatery('a')
    const { customBlock } = liftBlock(from, screens(from, 'a'))
    const into = new Y.Doc()
    addTable(into, 'Restaurants', 'r')
    addField(into, { id: 'r-name', name: 'Restaurant', kind: 'number', parent: 'r' })
    addField(into, { id: 'r-called', name: 'Called', kind: 'text', parent: 'r' })
    expect(matchSlots(into, customBlock)).toEqual({ t1: 'r' })
    expect(fieldsFor(into, customBlock.slots[0]!.fields[0]!, 'r').map((field) => field.id)).toEqual(['r-called'])
  })

  it('says what is left to fill, and what a field cannot fill', () => {
    const from = eatery('a')
    const { customBlock } = liftBlock(from, screens(from, 'a'))
    const into = eatery('b')
    const whole = matchSlots(into, customBlock)
    expect(unfilled(into, customBlock, whole)).toEqual([])

    const { t2: _orders, ...withoutOrders } = whole
    expect(unfilled(into, customBlock, withoutOrders)).toEqual(['Orders needs a table'])
    expect(unfilled(into, customBlock, { ...whole, 't2.f3': 'b-active' })).toEqual(['Order needs a field of the same kind'])
    expect(unfilled(into, customBlock, { ...whole, 't2.f3': 'b-name' })).toEqual(['Order needs a field of the table that fills Orders'])

    addField(into, { id: 'b-also', name: 'Also at', kind: 'reference', parent: 'b-orders' })
    setFieldTarget(into, 'b-also', 'b-orders')
    expect(unfilled(into, customBlock, { ...whole, 't2.f1': 'b-also' })).toEqual(['Restaurant needs a reference to the table that fills Restaurants'])
  })
})

describe('placing a custom block', () => {
  it('copies it into another document wired to what fills its slots, with the words of its text', () => {
    const from = eatery('a')
    const top = screens(from, 'a')
    const { customBlock } = liftBlock(from, top)
    const into = eatery('b')
    const ids = placeBlock(into, customBlock, matchSlots(into, customBlock))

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
    const { customBlock } = liftBlock(from, screens(from, 'a'))
    const into = eatery('b', ['Ready'])
    const ids = placeBlock(into, customBlock, matchSlots(into, customBlock))
    expect(getBlock(into, ids[4]!)).toMatchObject({ filters: [{ field: 'b-active', test: 'is', value: true }] })
  })

  it('places a second copy in the document it was saved from, laid out as the first', () => {
    const doc = eatery('a')
    const top = screens(doc, 'a')
    const before = listBlocks(doc).length
    const { customBlock, wired } = liftBlock(doc, top)
    const ids = placeBlock(doc, customBlock, wired)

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
    const { customBlock, wired } = liftBlock(doc, list.id)

    const other = addBlock(doc, { kind: 'record', name: 'Other page', of: 'a-restaurants' })
    const [placed] = placeBlock(doc, customBlock, wired, { in: other.id })
    expect(getBlock(doc, placed!)).toMatchObject({ kind: 'list', in: other.id, through: 'a-at' })

    const count = listBlocks(doc).length
    expect(() => placeBlock(doc, customBlock, wired)).toThrow('does not fit')
    expect(listBlocks(doc)).toHaveLength(count)
  })

  it('places nothing while a slot is unfilled', () => {
    const from = eatery('a')
    const { customBlock } = liftBlock(from, screens(from, 'a'))
    const into = eatery('b')
    expect(() => placeBlock(into, customBlock, { t1: 'b-restaurants', 't1.f1': 'b-name' })).toThrow('Orders needs a table')
    expect(listBlocks(into)).toEqual([])
  })
})

describe('a custom block placed without everything it needs', () => {
  const from = { collection: 'c1', block: 'k1', version: 'v1' }
  // A document with restaurants and nothing of orders.
  const bare = () => {
    const doc = new Y.Doc()
    addTable(doc, 'Restaurants', 'b-restaurants')
    addField(doc, { id: 'b-name', name: 'Restaurant', kind: 'text', parent: 'b-restaurants' })
    return doc
  }
  const lifted = () => {
    const source = eatery('a')
    return liftBlock(source, screens(source, 'a')).customBlock
  }
  const placed = () => {
    const customBlock = lifted()
    const doc = bare()
    const ids = placeBlock(doc, customBlock, matchSlots(doc, customBlock), { from, unwired: true })
    return { doc, customBlock, ids }
  }
  const named = (doc: Y.Doc, ids: string[], name: string) => ids.find((id) => getBlock(doc, id)!.name === name)!

  it('is placed whole when asked to be, every block of it, with nothing made', () => {
    const { doc, customBlock, ids } = placed()
    expect(ids).toHaveLength(customBlock.blocks.length)
    expect(listBlocks(doc).map((block) => block.id).sort()).toEqual([...ids].sort())
    expect(listTables(doc).map((table) => table.name)).toEqual(['Restaurants'])
  })

  it('remembers what filled the slots that were filled, and what each missing one was for', () => {
    const { doc, ids } = placed()
    const origin = originOf(doc, ids[0]!)!
    expect(origin.filling).toEqual({ t1: 'b-restaurants', 't1.f1': 'b-name' })
    expect(Object.values(origin.lacking!).map((lacked) => lacked.field ?? `(${lacked.table})`).sort()).toEqual(['(Orders)', 'Active', 'Order', 'Restaurant', 'State', 'Who'])
    // Nothing a missing slot stands as is in the document.
    for (const id of Object.keys(origin.lacking!)) expect(listTables(doc).some((table) => table.id === id) || getField(doc, id) !== null).toBe(false)
  })

  it('says of each block what it lacks, and nothing of a block that has all it needs', () => {
    const { doc, ids } = placed()
    expect(lackingOf(doc, named(doc, ids, 'Restaurants'))).toEqual([])
    expect(lackingOf(doc, named(doc, ids, 'Restaurant'))).toEqual([])
    // A table it lacks says it all: the fields come with whatever fills it.
    expect(lackingOf(doc, named(doc, ids, 'Waiting'))).toEqual(['a table for Orders'])
    expect(copyOf(doc, named(doc, ids, 'Waiting'))!.root).toBe(ids[0])
  })

  it('says which field it lacks in a table that is there', () => {
    const customBlock = lifted()
    const doc = eatery('b')
    const ids = placeBlock(doc, customBlock, { ...matchSlots(doc, customBlock), 't2.f2': 'nothing' }, { from, unwired: true })
    const lacking = ids.flatMap((id) => lackingOf(doc, id))
    expect(lacking).toHaveLength(1)
    expect(lacking[0]).toMatch(/^a field for \w+ in Orders$/)
  })

  it('still places nothing when it was not asked to place it so', () => {
    const doc = bare()
    const customBlock = lifted()
    expect(() => placeBlock(doc, customBlock, matchSlots(doc, customBlock), { from })).toThrow('Orders needs a table')
    expect(listBlocks(doc)).toEqual([])
  })

  it('lacks nothing, and says so, when everything was filled after all', () => {
    const customBlock = lifted()
    const doc = eatery('b')
    const ids = placeBlock(doc, customBlock, matchSlots(doc, customBlock), { from, unwired: true })
    expect(originOf(doc, ids[0]!)).not.toHaveProperty('lacking')
    expect(ids.flatMap((id) => lackingOf(doc, id))).toEqual([])
  })

  it('can be renamed and moved while it lacks what it did, and not wired to something else that is not there', () => {
    const { doc, ids } = placed()
    const waiting = named(doc, ids, 'Waiting')
    changeBlock(doc, waiting, { name: 'Still waiting' })
    expect(getBlock(doc, waiting)!.name).toBe('Still waiting')
    moveBlock(doc, waiting, { in: null })
    expect(getBlock(doc, waiting)!.in).toBeNull()
    expect(() => changeBlock(doc, waiting, { of: 'nowhere' })).toThrow(RefusedChange)
  })

  it('is wired by placing it again over itself once the document has what it needs', () => {
    const { doc, customBlock, ids } = placed()
    const was = originOf(doc, ids[0]!)!
    const again = replaceCopy(doc, ids[0]!, customBlock, was.filling, from, ['t2'])
    expect(ids.every((id) => getBlock(doc, id) === null)).toBe(true)
    expect(again.flatMap((id) => lackingOf(doc, id))).toEqual([])
    expect(originOf(doc, again[0]!)).not.toHaveProperty('lacking')
    expect(listTables(doc).map((table) => table.name)).toEqual(['Restaurants', 'Orders'])
    // The list of orders is over the table made for it.
    const waiting = getBlock(doc, named(doc, again, 'Waiting'))! as { of: string }
    expect(listTables(doc).find((table) => table.id === waiting.of)!.name).toBe('Orders')
  })

  it('is placed by place_block with an exact filling just as it is placed with that filling, leaving a slot the document would fill by name unfilled', () => {
    const customBlock = lifted()
    const direct = eatery('b')
    const changed = eatery('b')
    // Orders, and every field of it, left with nothing, as a person who unpicked the table the document matched.
    const orders = customBlock.slots.find((slot) => slot.name === 'Orders')!
    const left = new Set([orders.id, ...orders.fields.map((field) => field.id)])
    const filling: Filling = Object.fromEntries(Object.entries(matchSlots(direct, customBlock)).filter(([slot]) => !left.has(slot)))
    const ids = placeBlock(direct, customBlock, filling, { from, unwired: true })
    applyChanges(changed, [{ op: 'place_block', custom_block: customBlock, filling: exactFilling(customBlock, filling), from, unwired: true }])
    const [copy] = listBlocks(changed).filter((block) => block.in === null)
    const lacked = (doc: Y.Doc, id: string) => Object.values(originOf(doc, id)!.lacking ?? {}).map((each) => `${each.table}/${each.field ?? ''}`).sort()
    expect(originOf(changed, copy!.id)!.filling).toEqual(originOf(direct, ids[0]!)!.filling)
    expect(lacked(changed, copy!.id)).toEqual(lacked(direct, ids[0]!))
    expect(lacked(changed, copy!.id)).toContain('Orders/')
  })

  it('says a block lacks a table that was deleted after it was made', () => {
    const doc = eatery('b')
    const list = addBlock(doc, { kind: 'list', of: 'b-orders', fields: ['b-order'] })
    expect(lackingOf(doc, list.id)).toEqual([])
    deleteTable(doc, 'b-orders')
    expect(lacks(doc, { kind: 'list', of: 'b-orders', fields: ['b-order'] })).toEqual([
      { id: 'b-orders', what: 'table' },
      { id: 'b-order', what: 'field' },
    ])
    expect(lackingOf(doc, list.id)).toEqual(['a table that is gone', 'a field that is gone'])
  })
})

describe('making what a document lacks for a custom block', () => {
  const lifted = () => {
    const doc = eatery('a')
    return liftBlock(doc, screens(doc, 'a')).customBlock
  }

  it('makes a table for a slot with every field the block needs of it, wired as the slots say', () => {
    const customBlock = lifted()
    const into = new Y.Doc()
    const ids = placeBlock(into, customBlock, {}, { make: ['t1', 't2'] })

    const [restaurants, orders] = listTables(into)
    expect([restaurants!.name, orders!.name]).toEqual(['Restaurants', 'Orders'])
    expect(listFields(into, orders!.id).map((field) => [field.name, field.kind])).toEqual([
      ['Restaurant', 'reference'],
      ['Active', 'checkbox'],
      ['Order', 'text'],
      ['Who', 'person'],
      ['State', 'choice'],
    ])
    const [at, , , , state] = listFields(into, orders!.id)
    expect(getField(into, at!.id)!.target).toEqual({ level: restaurants!.id })
    const waiting = listChoices(into, state!.id)
    expect(waiting.map((choice) => choice.name)).toEqual(['Waiting'])
    expect(getBlock(into, ids[0]!)).toMatchObject({ kind: 'table', of: restaurants!.id })
    expect(getBlock(into, ids[4]!)).toMatchObject({ kind: 'list', of: orders!.id, through: at!.id, filters: [expect.anything(), { field: state!.id, test: 'is', value: waiting[0]!.id }] })
  })

  it('makes one field in a table that is there, and fills the rest as given', () => {
    const customBlock = lifted()
    const into = eatery('b')
    const { 't2.f3': _order, ...rest } = matchSlots(into, customBlock)
    const ids = placeBlock(into, customBlock, rest, { make: ['t2.f3'], from: { collection: 'c1', block: 'k1', version: 'v1' } })
    const made = listFields(into, 'b-orders').at(-1)!
    expect(made).toMatchObject({ name: 'Order', kind: 'text' })
    expect(getBlock(into, ids[4]!)).toMatchObject({ fields: [made.id, 'b-who'] })
    expect(originOf(into, ids[0]!)!.filling).toEqual({ ...rest, 't2.f3': made.id })
  })

  it('makes nothing when the block cannot then be placed, and no reference to a table the block does not say', () => {
    const source = eatery('a')
    screens(source, 'a')
    const list = liftBlock(source, listBlocks(source).find((block) => block.kind === 'list')!.id).customBlock
    expect(canMake(list.slots[0]!.fields[0]!)).toBe(false)
    expect(canMake(list.slots[0]!.fields[1]!)).toBe(true)

    const into = new Y.Doc()
    expect(() => placeBlock(into, list, {}, { make: ['t1'] })).toThrow('cannot be made')
    expect(listTables(into)).toEqual([])
  })
})

describe('keeping custom blocks in a collection', () => {
  const lifted = () => {
    const doc = eatery('a')
    return liftBlock(doc, screens(doc, 'a')).customBlock
  }

  it('lists what was saved in the order it was saved, each readable as it was given', () => {
    const list = new Y.Doc()
    const customBlock = lifted()
    const first = saveBlock(list, customBlock)
    const second = saveBlock(list, { ...customBlock, name: 'Second' })
    expect(listCustomBlocks(list).map((added) => [added.id, added.customBlock.name])).toEqual([
      [first.id, 'Restaurants'],
      [second.id, 'Second'],
    ])
    expect(listCustomBlocks(list)[0]!.customBlock).toEqual(customBlock)

    deleteCustomBlock(list, first.id)
    expect(listCustomBlocks(list).map((added) => added.id)).toEqual([second.id])
  })

  it('gives a block saved over another a new version under the same id', () => {
    const list = new Y.Doc()
    const added = saveBlock(list, lifted())
    const over = saveOver(list, added.id, { ...lifted(), name: 'Renamed' })
    expect(over.id).toBe(added.id)
    expect(over.version).not.toBe(added.version)
    expect(listCustomBlocks(list)).toEqual([over])
    expect(() => saveOver(list, 'gone', lifted())).toThrow('gone')
  })

  it('leaves out what cannot be read as a custom block', () => {
    const list = new Y.Doc()
    saveBlock(list, lifted())
    const broken = list.getMap<Y.Map<unknown>>('blocks').set('broken', new Y.Map<unknown>())
    broken.set('version', 'v')
    broken.set('order', 'a0')
    broken.set('saved', '{"name":"Broken","blocks":[{"id":"b1","in":null,"block":{"kind":"nonsense"}}],"slots":[]}')
    expect(listCustomBlocks(list).map((added) => added.customBlock.name)).toEqual(['Restaurants'])
  })

  it('reads a custom block only when every piece stands in one before it and every slot says its kind', () => {
    const customBlock = lifted()
    expect(readCustomBlock(JSON.parse(JSON.stringify(customBlock)))).toEqual(customBlock)
    expect(readCustomBlock({ ...customBlock, blocks: [] })).toBeNull()
    expect(readCustomBlock({ ...customBlock, blocks: [customBlock.blocks[0], { ...customBlock.blocks[2], in: 'b9' }] })).toBeNull()
    expect(readCustomBlock({ ...customBlock, slots: [{ id: 't1', name: 'Restaurants', fields: [{ id: 't1.f1', name: 'Restaurant', kind: 'essay' }] }] })).toBeNull()
    expect(readCustomBlock('nonsense')).toBeNull()
  })
})

describe('a copy placed from a custom block', () => {
  const from = { collection: 'c1', block: 'k1', version: 'v1' }
  const placed = () => {
    const source = eatery('a')
    const { customBlock } = liftBlock(source, screens(source, 'a'))
    const doc = eatery('b')
    const filling = matchSlots(doc, customBlock)
    const ids = placeBlock(doc, customBlock, filling, { from })
    return { doc, customBlock, filling, ids }
  }

  it('remembers the custom block and version it came from, what filled its slots and which blocks were placed', () => {
    const { doc, filling, ids } = placed()
    expect(originOf(doc, ids[0]!)).toEqual({ ...from, filling, pieces: ids })
    expect(originOf(doc, ids[1]!)).toBeNull()
  })

  it('has no origin when it was not placed from somewhere, and none once its block is gone', () => {
    const { doc, customBlock, filling, ids } = placed()
    const [plain] = placeBlock(doc, customBlock, filling)
    expect(originOf(doc, plain!)).toBeNull()
    deleteBlock(doc, ids[0]!)
    expect(originOf(doc, ids[0]!)).toBeNull()
  })

  it('has a newer version once the custom block it came from is saved over, in the collection it came from', () => {
    const { doc, customBlock, ids } = placed()
    const origin = originOf(doc, ids[0]!)
    const entries = [{ id: 'k1', version: 'v1', order: 'a0', customBlock }]
    expect(newerFor(origin, 'c1', entries)).toBeNull()
    const newer = [{ ...entries[0]!, version: 'v2' }]
    expect(newerFor(origin, 'c1', newer)).toEqual(newer[0])
    expect(newerFor(origin, 'c2', newer)).toBeNull()
    expect(newerFor(null, 'c1', newer)).toBeNull()
  })

  it('keeps its slots when the block is changed and saved over, so a copy elsewhere takes the newer one without being asked again', () => {
    // Someone changes their copy: the list shows another field first, and the table drops its only column for all of them.
    const { doc: theirs, ids: their } = placed()
    addField(theirs, { id: 'b-extra', name: 'Extra', kind: 'number', parent: 'b-orders' })
    changeBlock(theirs, their[4]!, { fields: ['b-extra', 'b-order'] })
    const resaved = liftBlock(theirs, their[0]!, originOf(theirs, their[0]!)!.filling).customBlock
    expect(resaved.slots[1]!.fields.map((field) => [field.id, field.name])).toEqual([
      ['t2.f1', 'Restaurant'],
      ['t2.f2', 'Active'],
      ['t2.f6', 'Extra'],
      ['t2.f3', 'Order'],
      ['t2.f5', 'State'],
    ])

    // Someone else's copy, in a document with the same tables under other ids, takes it.
    const mine = eatery('c')
    addField(mine, { id: 'c-extra', name: 'Extra', kind: 'number', parent: 'c-orders' })
    const source = eatery('a')
    const first = liftBlock(source, screens(source, 'a')).customBlock
    const old = placeBlock(mine, first, matchSlots(mine, first), { from })
    const origin = originOf(mine, old[0]!)!
    const filling = { ...matchSlots(mine, resaved), ...origin.filling }
    const next = replaceCopy(mine, old[0]!, resaved, filling, { ...from, version: 'v2' })

    expect(old.every((id) => getBlock(mine, id) === null)).toBe(true)
    expect(listBlocks(mine)).toHaveLength(5)
    expect(getBlock(mine, next[4]!)).toMatchObject({ kind: 'list', fields: ['c-extra', 'c-order'], through: 'c-at' })
    expect(originOf(mine, next[0]!)).toMatchObject({ version: 'v2', pieces: next })
  })

  it('takes the place of the copy it replaces, and leaves a page a row outside the copy opens too', () => {
    const { doc, customBlock, filling, ids } = placed()
    const before = addBlock(doc, { kind: 'text', name: 'Before' }, { index: 0 })
    const other = addBlock(doc, { kind: 'list', name: 'Elsewhere', of: 'b-restaurants', fields: ['b-name'], opens: ids[1]! })
    const next = replaceCopy(doc, ids[0]!, customBlock, filling, { ...from, version: 'v2' })

    expect(blocksIn(doc, null).map((block) => block.id).slice(0, 2)).toEqual([before.id, next[0]])
    expect(getBlock(doc, ids[1]!)).not.toBeNull()
    expect(getBlock(doc, other.id)).toMatchObject({ opens: ids[1] })
    expect(getBlock(doc, next[0]!)).toMatchObject({ opens: next[1] })
  })

  it('is not replaced when the newer one cannot be placed', () => {
    const { doc, customBlock, ids } = placed()
    expect(() => replaceCopy(doc, ids[0]!, customBlock, { t1: 'b-restaurants' }, { ...from, version: 'v2' })).toThrow(RefusedChange)
    expect(ids.every((id) => getBlock(doc, id) !== null)).toBe(true)
    expect(originOf(doc, ids[0]!)).toMatchObject({ version: 'v1' })
    expect(() => replaceCopy(doc, ids[1]!, customBlock, {}, from)).toThrow('was not placed')
  })
})

describe('saying where a block came from, as a change', () => {
  const origin = { collection: 'c1', block: 'k1', version: 'v1', filling: { t1: 'b-restaurants' }, pieces: ['x'] }

  it('sets what is read back as the block\'s origin', () => {
    const doc = eatery('b')
    const list = addBlock(doc, { kind: 'list', of: 'b-orders', fields: ['b-order'] })
    applyChanges(doc, [{ op: 'set_origin', block: list.id, origin: { ...origin, pieces: [list.id] } }])
    expect(originOf(doc, list.id)).toEqual({ ...origin, pieces: [list.id] })
  })

  it('refuses a block that is not there', () => {
    expect(() => applyChanges(eatery('b'), [{ op: 'set_origin', block: 'nowhere', origin }])).toThrow('no block nowhere')
  })

  it('refuses an origin that could not be read back, and sets nothing', () => {
    const doc = eatery('b')
    const list = addBlock(doc, { kind: 'list', of: 'b-orders', fields: ['b-order'] })
    for (const wrong of [undefined, 'k1', { ...origin, version: 2 }, { ...origin, filling: null }, { ...origin, pieces: 'x' }]) {
      expect(() => applyChanges(doc, [{ op: 'set_origin', block: list.id, origin: wrong }])).toThrow('"origin" must be')
    }
    expect(originOf(doc, list.id)).toBeNull()
  })
})

describe('a custom block that holds a coded block', () => {
  const from = { collection: 'c1', block: 'k1', version: 'v1' }
  const ada = { id: 'u-ada', name: 'Ada' }
  // A tally of orders by state, written against the names "orders", "who" and "state".
  const tally = (doc: Y.Doc, prefix: string) =>
    addBlock(doc, { kind: 'code', name: 'Tally', uses: { orders: { table: `${prefix}-orders`, fields: { who: `${prefix}-who`, state: `${prefix}-state` } } }, html: '<ul id="tally"></ul>', script: "render(String((await data.read('orders')).length), '#tally')" }).id

  it('is lifted with its markup and script, each table and field its script reaches a slot under the name the script calls it', () => {
    const doc = eatery('a')
    const { customBlock, wired } = liftBlock(doc, tally(doc, 'a'))
    expect(hasCode(customBlock)).toBe(true)
    expect(customBlock.blocks[0]!.block).toMatchObject({ kind: 'code', uses: { orders: { table: 't1', fields: { who: 't1.f1', state: 't1.f2' } } }, html: '<ul id="tally"></ul>' })
    expect(customBlock.slots.map((slot) => [slot.name, slot.fields.map((field) => `${field.name}:${field.kind}`)])).toEqual([['Orders', ['Who:person', 'State:choice']]])
    expect(wired).toEqual({ t1: 'a-orders', 't1.f1': 'a-who', 't1.f2': 'a-state' })
  })

  it('is placed in another document with the same names wired to that document’s table and fields', () => {
    const source = eatery('a')
    const { customBlock } = liftBlock(source, tally(source, 'a'))
    const doc = eatery('b')
    const [copy] = placeBlock(doc, customBlock, matchSlots(doc, customBlock))
    expect(getBlock(doc, copy!)).toMatchObject({ kind: 'code', name: 'Tally', uses: { orders: { table: 'b-orders', fields: { who: 'b-who', state: 'b-state' } } }, script: "render(String((await data.read('orders')).length), '#tally')" })
  })

  it('says of a block of blocks whether any of them is coded', () => {
    const doc = eatery('a')
    expect(hasCode(liftBlock(doc, screens(doc, 'a')).customBlock)).toBe(false)
    const stack = addBlock(doc, { kind: 'stack', name: 'Both' })
    addBlock(doc, { kind: 'code', script: 'render(1)' }, { in: stack.id })
    expect(hasCode(liftBlock(doc, stack.id).customBlock)).toBe(true)
  })

  /** Who sent what was written under each number, as a room records it. */
  const writersAt = (by: Record<number, string>) => (at: { client: number }) => by[at.client] ?? 'unknown'
  /** A change made under a number, as a copy that writes under it sends it. */
  const under = <T,>(list: Y.Doc, client: number, write: () => T): T => {
    list.clientID = client
    return write()
  }

  it('names as its saver who the room recorded sending it, whatever the app wrote', () => {
    const doc = eatery('a')
    const { customBlock } = liftBlock(doc, tally(doc, 'a'))
    const list = new Y.Doc()
    const added = under(list, 2, () => saveBlock(list, customBlock))
    // Ben's app says Ada saved it, as an app before the room recorded savers wrote it, and as the room writes it.
    under(list, 2, () => {
      const entry = list.getMap<Y.Map<unknown>>('blocks').get(added.id)!
      entry.set('by', JSON.stringify(ada))
      entry.set('saver', JSON.stringify({ version: added.version, by: ada.id }))
    })
    expect(listCustomBlocks(list)[0]!.by).toBe(ada.id)
    recordSavers(list, writersAt({ 2: 'u-ben' }))
    expect(listCustomBlocks(list)[0]!.by).toBe('u-ben')
    expect(list.getMap<Y.Map<unknown>>('blocks').get(added.id)!.has('by')).toBe(false)
  })

  it('names nobody until the room has recorded who saved it, and nobody for one saved before it did', () => {
    const doc = eatery('a')
    const { customBlock } = liftBlock(doc, tally(doc, 'a'))
    const list = new Y.Doc()
    const added = saveBlock(list, customBlock)
    expect(listCustomBlocks(list)[0]).not.toHaveProperty('by')
    // Saved by an app that said who it was.
    list.getMap<Y.Map<unknown>>('blocks').get(added.id)!.set('by', JSON.stringify(ada))
    expect(listCustomBlocks(list)[0]).not.toHaveProperty('by')
    expect(listCustomBlocks(list)[0]).toMatchObject({ id: added.id, version: added.version })
  })

  it('records who saved it over, and nobody where what it holds and its version were sent by different writers', () => {
    const doc = eatery('a')
    const { customBlock } = liftBlock(doc, tally(doc, 'a'))
    const list = new Y.Doc()
    const record = recordSavers.bind(null, list, writersAt({ 1: 'u-ada', 2: 'agent:u-ben', 3: 'u-cleo' }))
    const added = under(list, 1, () => saveBlock(list, customBlock))
    record()
    expect(listCustomBlocks(list)[0]!.by).toBe('u-ada')
    const over = under(list, 2, () => saveOver(list, added.id, customBlock))
    // Until the room records it, the newer version is nobody's it could name.
    expect(listCustomBlocks(list)[0]).not.toHaveProperty('by')
    record()
    expect(listCustomBlocks(list)[0]).toMatchObject({ version: over.version, by: 'agent:u-ben' })
    // Cleo writes what it holds and leaves its version.
    under(list, 3, () => list.getMap<Y.Map<unknown>>('blocks').get(added.id)!.set('block', heldOf(customBlock)))
    record()
    expect(listCustomBlocks(list)[0]!.by).toBe('unknown')
  })

  it('records only the custom blocks named, and lets a custom block taken away go', () => {
    const doc = eatery('a')
    const { customBlock } = liftBlock(doc, tally(doc, 'a'))
    const list = new Y.Doc()
    const first = under(list, 1, () => saveBlock(list, customBlock))
    const second = under(list, 1, () => saveBlock(list, customBlock))
    recordSavers(list, writersAt({ 1: 'u-ada' }), [second.id])
    expect(listCustomBlocks(list).map((each) => each.by)).toEqual([undefined, 'u-ada'])
    deleteCustomBlock(list, first.id)
    recordSavers(list, writersAt({ 1: 'u-ada' }), [first.id])
    expect(listCustomBlocks(list).map((each) => each.id)).toEqual([second.id])
  })

  it('places a copy that says where it came from and not who saved it, whatever the change says', () => {
    const source = eatery('a')
    const coded = liftBlock(source, tally(source, 'a')).customBlock
    const doc = eatery('b')
    const copy = applyChanges(doc, [{ op: 'place_block', custom_block: coded, from: { ...from, by: ada } }])[0]!.id
    expect(originOf(doc, copy)).toMatchObject(from)
    expect(originOf(doc, copy)).not.toHaveProperty('by')
    // A copy placed before carries who its app said saved it, which is not read.
    doc.getMap<string>('placed').set(copy, JSON.stringify({ ...originOf(doc, copy), by: ada }))
    expect(originOf(doc, copy)).not.toHaveProperty('by')
  })

  it('reads who saved a copy’s block from what the collection recorded, for the version it was placed from', () => {
    const source = eatery('a')
    const coded = liftBlock(source, tally(source, 'a')).customBlock
    const list = new Y.Doc()
    const added = under(list, 1, () => saveBlock(list, coded))
    recordSavers(list, writersAt({ 1: 'u-ben' }))
    const doc = eatery('b')
    const [copy] = placeBlock(doc, coded, matchSlots(doc, coded), { from: { collection: 'c1', block: added.id, version: added.version } })
    const origin = originOf(doc, copy!)!
    expect(saverOf(origin, listCustomBlocks(list))).toBe('u-ben')
    under(list, 1, () => saveOver(list, added.id, coded))
    recordSavers(list, writersAt({ 1: 'u-ben' }))
    // Saved over since, the version it came from is no longer recorded.
    expect(saverOf(origin, listCustomBlocks(list))).toBeUndefined()
    deleteCustomBlock(list, added.id)
    expect(saverOf(origin, listCustomBlocks(list))).toBeUndefined()
  })

  it('takes a copy’s code as saved by the person looking only where it was recorded so and its code is as saved', () => {
    const source = eatery('a')
    const coded = liftBlock(source, tally(source, 'a')).customBlock
    const list = new Y.Doc()
    const added = under(list, 1, () => saveBlock(list, coded))
    const doc = eatery('b')
    const [copy] = placeBlock(doc, coded, matchSlots(doc, coded), { from: { collection: 'c1', block: added.id, version: added.version } })
    const origin = originOf(doc, copy!)!
    // Not yet recorded.
    expect(codeSavedBy((id) => getBlock(doc, id), origin, listCustomBlocks(list), 'u-ada')).toBe(false)
    recordSavers(list, writersAt({ 1: 'u-ada' }))
    expect(codeSavedBy((id) => getBlock(doc, id), origin, listCustomBlocks(list), 'u-ada')).toBe(true)
    expect(codeSavedBy((id) => getBlock(doc, id), origin, listCustomBlocks(list), 'u-ben')).toBe(false)
    expect(codeSavedBy((id) => getBlock(doc, id), origin, listCustomBlocks(list), undefined)).toBe(false)
    // Someone's script put where Ada's was, under the origin her copy has.
    changeBlock(doc, copy!, { script: 'render(1)' })
    expect(codeSavedBy((id) => getBlock(doc, id), origin, listCustomBlocks(list), 'u-ada')).toBe(false)
  })

  it.todo('names who saved the version a copy was placed from once its custom block is saved over or deleted, which reads Unknown today')

  it('does not take a block her agent saved as saved by the person herself', () => {
    const source = eatery('a')
    const coded = liftBlock(source, tally(source, 'a')).customBlock
    const list = new Y.Doc()
    const added = under(list, 1, () => saveBlock(list, coded))
    recordSavers(list, writersAt({ 1: 'agent:u-ada' }))
    const doc = eatery('b')
    const [copy] = placeBlock(doc, coded, matchSlots(doc, coded), { from: { collection: 'c1', block: added.id, version: added.version } })
    expect(codeSavedBy((id) => getBlock(doc, id), originOf(doc, copy!)!, listCustomBlocks(list), 'u-ada')).toBe(false)
  })

  it('placed before the document has its table, lacks it as any block would', () => {
    const source = eatery('a')
    const { customBlock } = liftBlock(source, tally(source, 'a'))
    const doc = new Y.Doc()
    const [copy] = placeBlock(doc, customBlock, {}, { from, unwired: true })
    expect(lackingOf(doc, copy!)).toEqual(['a table for Orders'])
  })
})

describe('a custom block’s name, kept beside what it holds', () => {
  const lifted = () => {
    const doc = eatery('a')
    return liftBlock(doc, screens(doc, 'a')).customBlock
  }
  const entryOf = (list: Y.Doc, id: string) => list.getMap<Y.Map<unknown>>('blocks').get(id)!
  // What an entry stores, with what it holds read back from its JSON.
  const stored = (list: Y.Doc, id: string) => Object.fromEntries([...entryOf(list, id).keys()].sort().map((key) => [key, key === 'block' ? JSON.parse(String(entryOf(list, id).get(key))) : entryOf(list, id).get(key)]))
  /** An entry as it was written before a custom block's name was kept apart: the whole block, its name inside, under `saved`. */
  const oldForm = (list: Y.Doc, customBlock: CustomBlock, version = 'v1') => {
    const entry = list.getMap<Y.Map<unknown>>('blocks').set('old', new Y.Map<unknown>())
    entry.set('version', version)
    entry.set('order', 'a0')
    entry.set('saved', JSON.stringify(customBlock))
    return entry
  }
  const writersAt = (by: Record<number, string>) => (at: { client: number }) => by[at.client] ?? 'unknown'
  const under = <T,>(list: Y.Doc, client: number, write: () => T): T => {
    list.clientID = client
    return write()
  }

  it('stores what it holds under block, without its name, and its name under name, whether saved new, saved over or renamed', () => {
    const list = new Y.Doc()
    const customBlock = lifted()
    const { name: _name, ...held } = customBlock
    const added = saveBlock(list, customBlock)
    expect(entryOf(list, added.id).get('block')).toBe(JSON.stringify(held))
    expect(stored(list, added.id)).toEqual({ block: held, name: 'Restaurants', order: added.order, version: added.version })
    const over = saveOver(list, added.id, { ...customBlock, name: 'Eateries' })
    expect(stored(list, added.id)).toEqual({ block: held, name: 'Eateries', order: added.order, version: over.version })
    renameCustomBlock(list, added.id, 'Places')
    expect(stored(list, added.id)).toEqual({ block: held, name: 'Places', order: added.order, version: over.version })
    expect(listCustomBlocks(list)[0]!.customBlock).toEqual({ ...customBlock, name: 'Places' })
  })

  it('reads an entry stored with its name inside what it holds as it is, and writes it apart, without it, when it is next saved over', () => {
    const list = new Y.Doc()
    const customBlock = lifted()
    oldForm(list, customBlock)
    expect(listCustomBlocks(list)).toEqual([{ id: 'old', version: 'v1', order: 'a0', customBlock }])
    const over = saveOver(list, 'old', customBlock)
    expect(stored(list, 'old')).toEqual({ block: JSON.parse(heldOf(customBlock)), name: 'Restaurants', order: 'a0', version: over.version })
    expect(listCustomBlocks(list)[0]!.customBlock).toEqual(customBlock)
  })

  it('renames an entry stored with its name inside by its name alone, keeping saved, and the next save-over writes it apart', () => {
    const list = new Y.Doc()
    const customBlock = lifted()
    oldForm(list, customBlock)
    renameCustomBlock(list, 'old', 'Places')
    expect(stored(list, 'old')).toEqual({ name: 'Places', order: 'a0', saved: JSON.stringify(customBlock), version: 'v1' })
    expect(listCustomBlocks(list)[0]).toEqual({ id: 'old', version: 'v1', order: 'a0', customBlock: { ...customBlock, name: 'Places' } })
    const over = saveOver(list, 'old', { ...customBlock, name: 'Places' })
    expect(stored(list, 'old')).toEqual({ block: JSON.parse(heldOf(customBlock)), name: 'Places', order: 'a0', version: over.version })
  })

  it('reads block and name where an entry holds them and saved too', () => {
    const list = new Y.Doc()
    const customBlock = lifted()
    const entry = oldForm(list, { ...customBlock, name: 'Old', slots: [] })
    entry.set('block', heldOf(customBlock))
    entry.set('name', 'New')
    expect(listCustomBlocks(list)[0]!.customBlock).toEqual({ ...customBlock, name: 'New' })
  })

  it('is renamed without a new version or another saver, so no copy is offered a newer version by it', () => {
    const list = new Y.Doc()
    const customBlock = lifted()
    const added = under(list, 1, () => saveBlock(list, customBlock))
    recordSavers(list, writersAt({ 1: 'u-ada', 2: 'u-ben' }))
    const doc = eatery('b')
    const [copy] = placeBlock(doc, customBlock, matchSlots(doc, customBlock), { from: { collection: 'c1', block: added.id, version: added.version } })
    under(list, 2, () => renameCustomBlock(list, added.id, 'Places'))
    recordSavers(list, writersAt({ 1: 'u-ada', 2: 'u-ben' }))
    expect(listCustomBlocks(list)[0]).toMatchObject({ version: added.version, by: 'u-ada', customBlock: { name: 'Places' } })
    expect(newerFor(originOf(doc, copy!), 'c1', listCustomBlocks(list))).toBeNull()
    expect(() => renameCustomBlock(list, 'gone', 'Places')).toThrow('gone')
  })

  it('changes nothing when renamed to the name it has', () => {
    const list = new Y.Doc()
    const added = saveBlock(list, lifted())
    let updates = 0
    list.on('update', () => (updates += 1))
    renameCustomBlock(list, added.id, 'Restaurants')
    expect(updates).toBe(0)
  })

  it('keeps who saved an entry stored with its name inside, and its version, when it is renamed', () => {
    const list = new Y.Doc()
    const customBlock = lifted()
    under(list, 1, () => oldForm(list, customBlock))
    recordSavers(list, writersAt({ 1: 'u-ada', 2: 'u-ben' }))
    expect(listCustomBlocks(list)[0]!.by).toBe('u-ada')
    under(list, 2, () => renameCustomBlock(list, 'old', 'Places'))
    recordSavers(list, writersAt({ 1: 'u-ada', 2: 'u-ben' }))
    expect(listCustomBlocks(list)[0]).toMatchObject({ version: 'v1', by: 'u-ada', customBlock: { name: 'Places' } })
  })
})
