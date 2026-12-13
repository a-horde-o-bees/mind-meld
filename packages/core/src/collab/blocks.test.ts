import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addBlock, blockText, blocksIn, changeBlock, deleteBlock, fitsIn, getBlock, handedIn, lacks, listBlocks, missingBlocks, moveBlock, countInside, holdersFor, offers, openingBlocks, openingName, openingOn, opensTargets, blocksTopToBottom, recordBlockOf, rewiring, throughFields } from './blocks'
import { addField, addTable, setFieldTarget, RefusedChange } from './records'

// Restaurants and their orders, the structure Food orders has.
function eatery(): Y.Doc {
  const doc = new Y.Doc()
  addTable(doc, 'Restaurants', 'restaurants')
  addTable(doc, 'Orders', 'orders')
  addField(doc, { id: 'name', name: 'Restaurant', kind: 'text', parent: 'restaurants' })
  addField(doc, { id: 'notes', name: 'Notes', kind: 'text', parent: 'restaurants' })
  addField(doc, { id: 'at', name: 'Restaurant', kind: 'reference', parent: 'orders' })
  addField(doc, { id: 'who', name: 'Who', kind: 'text', parent: 'orders' })
  addField(doc, { id: 'active', name: 'Active', kind: 'checkbox', parent: 'orders' })
  addField(doc, { id: 'part', name: 'Part of', kind: 'reference', parent: 'orders' })
  setFieldTarget(doc, 'at', 'restaurants')
  setFieldTarget(doc, 'part', 'orders')
  return doc
}

const sync = (a: Y.Doc, b: Y.Doc) => {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
}

const names = (doc: Y.Doc, holder: string | null) => blocksIn(doc, holder).map((block) => block.name)

describe('blocks stored one by one', () => {
  it('adds a block at the top or inside another, after those already there or at a place among them', () => {
    const doc = eatery()
    const page = addBlock(doc, { kind: 'stack', name: 'Page' })
    addBlock(doc, { kind: 'text', name: 'Intro' }, { in: page.id })
    addBlock(doc, { kind: 'table', name: 'All', of: 'restaurants', fields: 'all' }, { in: page.id })
    addBlock(doc, { kind: 'text', name: 'First' }, { in: page.id, index: 0 })
    expect(names(doc, null)).toEqual(['Page'])
    expect(names(doc, page.id)).toEqual(['First', 'Intro', 'All'])
    expect(getBlock(doc, page.id)).toMatchObject({ kind: 'stack', in: null, name: 'Page' })
  })

  it('reads a block back as it was given', () => {
    const doc = eatery()
    const given = { kind: 'list', name: 'By person', of: 'orders', fields: ['who'], groupBy: ['who'], emptyGroups: true, filters: [{ field: 'active', test: 'filled' }], tick: 'active', nestBy: 'part', numbering: [{ style: '1' }] }
    const { id, order, in: within, ...read } = addBlock(doc, given)
    expect(read).toEqual(given)
    expect(within).toBeNull()
    expect(typeof order).toBe('string')
    expect(getBlock(doc, id)).toMatchObject(given)
  })

  it('keeps what two people each set on one block at the same moment', () => {
    const a = eatery()
    const { id } = addBlock(a, { kind: 'table', name: 'All', of: 'restaurants', fields: 'all' })
    const b = new Y.Doc()
    sync(a, b)
    changeBlock(a, id, { search: true })
    changeBlock(b, id, { sort: [{ field: 'name', descending: true }], name: 'Everywhere' })
    sync(a, b)
    for (const doc of [a, b]) expect(getBlock(doc, id)).toMatchObject({ name: 'Everywhere', search: true, sort: [{ field: 'name', descending: true }], fields: 'all' })
  })

  it('keeps both blocks when two people each add one inside the same block', () => {
    const a = eatery()
    const page = addBlock(a, { kind: 'stack', name: 'Page' })
    const b = new Y.Doc()
    sync(a, b)
    addBlock(a, { kind: 'text', name: 'Hers' }, { in: page.id })
    addBlock(b, { kind: 'text', name: 'His' }, { in: page.id })
    sync(a, b)
    expect(names(a, page.id).sort()).toEqual(['Hers', 'His'])
    expect(names(a, page.id)).toEqual(names(b, page.id))
  })

  it('combines into one block when a template is applied twice with its own ids', () => {
    const a = eatery()
    const b = new Y.Doc()
    sync(a, b)
    for (const doc of [a, b]) addBlock(doc, { kind: 'table', name: 'All', of: 'restaurants', fields: 'all' }, { id: 'all' })
    sync(a, b)
    expect(listBlocks(a).map((block) => block.id)).toEqual(['all'])
  })

  it('changes only what is given, clears what is given as null, and keeps a block its kind', () => {
    const doc = eatery()
    const { id } = addBlock(doc, { kind: 'table', name: 'All', of: 'restaurants', fields: ['name'], search: true })
    changeBlock(doc, id, { fields: 'all', search: null })
    expect(getBlock(doc, id)).toMatchObject({ name: 'All', fields: 'all' })
    expect(getBlock(doc, id)).not.toHaveProperty('search')
    expect(() => changeBlock(doc, id, { kind: 'list' })).toThrow('keeps its kind')
    expect(() => changeBlock(doc, 'nowhere', { name: 'x' })).toThrow('no block nowhere')
  })

  it('refuses configuration its kind does not carry, where dropping it would look like setting it', () => {
    const doc = eatery()
    expect(() => addBlock(doc, { kind: 'table', of: 'restaurants', fields: 'all', tick: 'active' })).toThrow('a table block has no "tick"')
    const { id } = addBlock(doc, { kind: 'text', name: 'Intro' })
    expect(() => changeBlock(doc, id, { of: 'orders' })).toThrow('a text block has no "of"')
    expect(() => changeBlock(doc, id, { in: 'elsewhere' })).toThrow('a text block has no "in"')
  })

  it('refuses a table or a field the document does not have, and a field of another table', () => {
    const doc = eatery()
    expect(() => addBlock(doc, { kind: 'table', of: 'nowhere', fields: 'all' })).toThrow('no table nowhere')
    expect(() => addBlock(doc, { kind: 'table', of: 'restaurants', fields: ['nope'] })).toThrow('no field nope')
    expect(() => addBlock(doc, { kind: 'table', of: 'restaurants', fields: ['who'] })).toThrow('not a field of table restaurants')
    expect(() => addBlock(doc, { kind: 'list', of: 'orders', fields: 'all', tick: 'who' })).toThrow('not a checkbox')
    expect(() => addBlock(doc, { kind: 'list', of: 'orders', fields: 'all', nestBy: 'at' })).toThrow('cannot nest')
    expect(() => addBlock(doc, { kind: 'table' })).toThrow('needs a kind')
    expect(listBlocks(doc)).toEqual([])
  })
})

describe('what a block is handed', () => {
  const restaurantPage = (doc: Y.Doc) => {
    const record = addBlock(doc, { kind: 'record', name: 'Restaurant', of: 'restaurants' })
    const tabs = addBlock(doc, { kind: 'tabs', name: 'Tabs' }, { in: record.id })
    return { record, tabs }
  }

  it('hands a record to everything inside a record block, through blocks that only arrange', () => {
    const doc = eatery()
    const { record, tabs } = restaurantPage(doc)
    const page = addBlock(doc, { kind: 'stack', name: 'Page' })
    expect(handedIn(doc, record.id)).toBe('restaurants')
    expect(handedIn(doc, tabs.id)).toBe('restaurants')
    expect(handedIn(doc, page.id)).toBeNull()
    expect(handedIn(doc, null)).toBeNull()
  })

  it('holds blocks side by side in columns, and hands on the record it is handed as a stack does', () => {
    const doc = eatery()
    const { record } = restaurantPage(doc)
    const columns = addBlock(doc, { kind: 'columns', name: 'Side by side' }, { in: record.id })
    expect(handedIn(doc, columns.id)).toBe('restaurants')
    addBlock(doc, { kind: 'field', field: 'name' }, { in: columns.id })
    addBlock(doc, { kind: 'table', name: 'Orders', of: 'orders', through: 'at', fields: 'all' }, { in: columns.id })
    expect(blocksIn(doc, columns.id).map((block) => block.kind)).toEqual(['field', 'table'])
    const top = addBlock(doc, { kind: 'columns' })
    expect(handedIn(doc, top.id)).toBeNull()
    expect(() => addBlock(doc, { kind: 'field', field: 'name' }, { in: top.id })).toThrow('hands it a record')
  })

  it('places a field block only where a record of its table is handed', () => {
    const doc = eatery()
    const { tabs } = restaurantPage(doc)
    const page = addBlock(doc, { kind: 'stack', name: 'Page' })
    addBlock(doc, { kind: 'field', field: 'name' }, { in: tabs.id })
    for (const place of [{}, { in: page.id }]) expect(() => addBlock(doc, { kind: 'field', field: 'name' }, place)).toThrow('hands it a record')
    expect(() => addBlock(doc, { kind: 'field', field: 'who' }, { in: tabs.id })).toThrow('hands it a record')
  })

  it('narrows a block to the records that point at the record it is handed, only inside one that hands the right table', () => {
    const doc = eatery()
    const { record } = restaurantPage(doc)
    addBlock(doc, { kind: 'list', name: 'Orders', of: 'orders', fields: ['who'], through: 'at' }, { in: record.id })
    expect(() => addBlock(doc, { kind: 'list', of: 'orders', fields: ['who'], through: 'at' })).toThrow('"through" is for a block inside one')
    expect(() => addBlock(doc, { kind: 'list', of: 'orders', fields: ['who'], through: 'part' }, { in: record.id })).toThrow('"through" is for a block inside one')
    expect(() => addBlock(doc, { kind: 'list', of: 'orders', fields: ['who'], through: 'who' }, { in: record.id })).toThrow('is not a reference')
  })

  it('offers only what fits where a block is being placed', () => {
    const doc = eatery()
    const { record } = restaurantPage(doc)
    const list = addBlock(doc, { kind: 'list', of: 'orders', fields: 'all' })
    expect(fitsIn(doc, { kind: 'field', field: 'notes' }, record.id)).toBe(true)
    expect(fitsIn(doc, { kind: 'field', field: 'who' }, record.id)).toBe(false)
    expect(fitsIn(doc, { kind: 'field', field: 'notes' }, null)).toBe(false)
    expect(fitsIn(doc, { kind: 'text' }, record.id)).toBe(true)
    expect(fitsIn(doc, { kind: 'text' }, list.id)).toBe(false)
    expect(fitsIn(doc, { kind: 'record', of: 'restaurants' }, record.id)).toBe(true)
    expect(fitsIn(doc, { kind: 'record', of: 'orders' }, record.id)).toBe(false)
  })

  it('opens a row on a block at the top that shows records of the same table', () => {
    const doc = eatery()
    const { record, tabs } = restaurantPage(doc)
    const orders = addBlock(doc, { kind: 'list', name: 'Orders', of: 'orders', fields: 'all' })
    addBlock(doc, { kind: 'table', name: 'Restaurants', of: 'restaurants', fields: 'all', opens: record.id })
    expect(() => addBlock(doc, { kind: 'table', of: 'restaurants', fields: 'all', opens: orders.id })).toThrow('a row opens a block at the top')
    expect(() => addBlock(doc, { kind: 'table', of: 'restaurants', fields: 'all', opens: tabs.id })).toThrow('a row opens a block at the top')
    // A block may name one that is made later in the same list of changes; what is still missing is listed.
    const early = addBlock(doc, { kind: 'list', name: 'Early', of: 'orders', fields: 'all', opens: 'later' })
    expect(missingBlocks(doc)).toEqual([`${early.id} → later`])
    addBlock(doc, { kind: 'list', name: 'Later', of: 'orders', fields: 'all' }, { id: 'later' })
    expect(missingBlocks(doc)).toEqual([])
  })
})

describe('a block wired to what is not there', () => {
  it('is refused unless it is let in lacking it, and is then held to nothing it cannot meet', () => {
    const doc = eatery()
    expect(() => addBlock(doc, { kind: 'list', of: 'nowhere', fields: ['nothing'] })).toThrow('no field nothing')
    const made = addBlock(doc, { kind: 'list', name: 'Later', of: 'nowhere', fields: ['nothing'] }, { unwired: true })
    expect(lacks(doc, { kind: 'list', of: 'nowhere', fields: ['nothing'] })).toEqual([
      { id: 'nowhere', what: 'table' },
      { id: 'nothing', what: 'field' },
    ])
    expect(getBlock(doc, made.id)).toMatchObject({ name: 'Later', of: 'nowhere' })
  })

  it('is held to every rule when it lacks nothing, however it was let in', () => {
    const doc = eatery()
    // A field of another table is there, and still not one this list can show.
    expect(() => addBlock(doc, { kind: 'list', of: 'orders', fields: ['name'] }, { unwired: true })).toThrow('field name is not a field of table orders')
  })

  it('is held to every rule again once a change wires it', () => {
    const doc = eatery()
    const made = addBlock(doc, { kind: 'list', of: 'nowhere', fields: ['nothing'] }, { unwired: true })
    expect(() => changeBlock(doc, made.id, { of: 'orders', fields: ['name'] })).toThrow('field name is not a field of table orders')
    changeBlock(doc, made.id, { of: 'orders', fields: ['who'] })
    expect(lacks(doc, { kind: 'list', of: 'orders', fields: ['who'] })).toEqual([])
  })

  it('says a coded block lacks a table its script was to reach', () => {
    const doc = eatery()
    expect(lacks(doc, { kind: 'code', uses: { orders: { table: 'orders', fields: { who: 'who' } }, gone: { table: 'nowhere' } } })).toEqual([{ id: 'nowhere', what: 'table' }])
  })
})

describe('a block someone coded', () => {
  it('keeps what its script calls each table and field, its markup and its script', () => {
    const doc = eatery()
    const made = addBlock(doc, { kind: 'code', name: 'Tally', uses: { orders: { table: 'orders', fields: { who: 'who' } } }, html: '<b id="n"></b>', script: 'render(1)' })
    expect(getBlock(doc, made.id)).toMatchObject({ kind: 'code', name: 'Tally', uses: { orders: { table: 'orders', fields: { who: 'who' } } }, html: '<b id="n"></b>', script: 'render(1)' })
  })

  it('is wired only to tables that are there and to fields of those tables', () => {
    const doc = eatery()
    expect(() => addBlock(doc, { kind: 'code', uses: { gone: { table: 'nowhere' } } })).toThrow('no table nowhere')
    expect(() => addBlock(doc, { kind: 'code', uses: { orders: { table: 'orders', fields: { x: 'nothing' } } } })).toThrow('no field nothing')
    expect(() => addBlock(doc, { kind: 'code', uses: { orders: { table: 'orders', fields: { name: 'name' } } } })).toThrow('field name is not a field of table orders, which the script calls "orders"')
  })

  it('replaces what it is wired to whole, so a name taken away is gone', () => {
    const doc = eatery()
    const made = addBlock(doc, { kind: 'code', uses: { orders: { table: 'orders', fields: { who: 'who' } }, places: { table: 'restaurants' } } })
    changeBlock(doc, made.id, { uses: { places: { table: 'restaurants', fields: { name: 'name' } } } })
    expect(getBlock(doc, made.id)).toMatchObject({ uses: { places: { table: 'restaurants', fields: { name: 'name' } } } })
    expect(Object.keys((getBlock(doc, made.id) as { uses: object }).uses)).toEqual(['places'])
  })

  it('holds no more markup or script than a document should carry', () => {
    const doc = eatery()
    expect(() => addBlock(doc, { kind: 'code', script: 'x'.repeat(100_001) })).toThrow('at most 100000 characters')
    expect(() => addBlock(doc, { kind: 'code', html: 'x'.repeat(100_001) })).toThrow('at most 100000 characters')
    expect(() => addBlock(doc, { kind: 'code', html: 'x'.repeat(100_000) })).not.toThrow()
  })

  it('fits wherever a block fits, and holds none itself', () => {
    const doc = eatery()
    const place = addBlock(doc, { kind: 'record', of: 'restaurants' })
    const made = addBlock(doc, { kind: 'code' }, { in: place.id })
    expect(made.in).toBe(place.id)
    expect(() => addBlock(doc, { kind: 'text' }, { in: made.id })).toThrow()
  })
})

describe('what a document opens on', () => {
  it('lists the blocks at the top that no row opens, in order, and never a record block', () => {
    const doc = eatery()
    const record = addBlock(doc, { kind: 'record', name: 'Restaurant', of: 'restaurants' })
    const person = addBlock(doc, { kind: 'list', name: 'For one person', of: 'orders', fields: 'all' })
    addBlock(doc, { kind: 'table', name: 'Default', of: 'restaurants', fields: 'all', opens: record.id })
    addBlock(doc, { kind: 'list', name: 'By person', of: 'orders', fields: ['who'], groupBy: ['who'], opens: person.id })
    addBlock(doc, { kind: 'text', name: 'About' }, { index: 0 })
    expect(openingBlocks(doc).map((block) => block.name)).toEqual(['About', 'Default', 'By person'])
  })
})

describe('moving and removing blocks', () => {
  it('moves a block to a place among others, into a block and back to the top', () => {
    const doc = eatery()
    const page = addBlock(doc, { kind: 'stack', name: 'Page' })
    const a = addBlock(doc, { kind: 'text', name: 'A' }, { in: page.id })
    addBlock(doc, { kind: 'text', name: 'B' }, { in: page.id })
    const c = addBlock(doc, { kind: 'text', name: 'C' })
    moveBlock(doc, a.id, { index: 1 })
    expect(names(doc, page.id)).toEqual(['B', 'A'])
    moveBlock(doc, c.id, { in: page.id, index: 0 })
    expect(names(doc, page.id)).toEqual(['C', 'B', 'A'])
    moveBlock(doc, a.id, { in: null })
    expect(names(doc, null)).toEqual(['Page', 'A'])
  })

  it('refuses to put a block inside itself, inside what it holds, or inside a block that holds nothing', () => {
    const doc = eatery()
    const page = addBlock(doc, { kind: 'stack', name: 'Page' })
    const tabs = addBlock(doc, { kind: 'tabs', name: 'Tabs' }, { in: page.id })
    const text = addBlock(doc, { kind: 'text', name: 'Text' }, { in: tabs.id })
    expect(() => moveBlock(doc, page.id, { in: page.id })).toThrow('cannot sit inside itself')
    expect(() => moveBlock(doc, page.id, { in: tabs.id })).toThrow('cannot sit inside itself')
    expect(() => moveBlock(doc, tabs.id, { in: text.id })).toThrow('cannot sit inside itself')
    const apart = addBlock(doc, { kind: 'text', name: 'Apart' })
    expect(() => moveBlock(doc, tabs.id, { in: apart.id })).toThrow('a text block holds no blocks')
    expect(() => addBlock(doc, { kind: 'text' }, { in: 'nowhere' })).toThrow('no block nowhere')
  })

  it('refuses a move that takes a block away from the record it needs', () => {
    const doc = eatery()
    const record = addBlock(doc, { kind: 'record', name: 'Restaurant', of: 'restaurants' })
    const field = addBlock(doc, { kind: 'field', field: 'name' }, { in: record.id })
    expect(() => moveBlock(doc, field.id, { in: null })).toThrow(RefusedChange)
    expect(getBlock(doc, field.id)!.in).toBe(record.id)
  })

  it('stands blocks two people moved into each other at the top the same way on both devices', () => {
    const a = eatery()
    const one = addBlock(a, { kind: 'stack', name: 'One' }, { id: 'one' })
    const two = addBlock(a, { kind: 'stack', name: 'Two' }, { id: 'two' })
    const b = new Y.Doc()
    sync(a, b)
    moveBlock(a, one.id, { in: two.id })
    moveBlock(b, two.id, { in: one.id })
    sync(a, b)
    for (const doc of [a, b]) expect(Object.fromEntries(listBlocks(doc).map((block) => [block.id, block.in]))).toEqual({ one: null, two: 'one' })
  })

  it('stands a block at the top when the block it was put in offline was deleted meanwhile', () => {
    const a = eatery()
    const page = addBlock(a, { kind: 'stack', name: 'Page' })
    const text = addBlock(a, { kind: 'text', name: 'Text' })
    const b = new Y.Doc()
    sync(a, b)
    deleteBlock(a, page.id)
    moveBlock(b, text.id, { in: page.id })
    sync(a, b)
    for (const doc of [a, b]) expect(getBlock(doc, text.id)).toMatchObject({ in: null })
  })

  it('removes a block with every block inside it, and what it wrote', () => {
    const doc = eatery()
    const page = addBlock(doc, { kind: 'stack', name: 'Page' })
    const tabs = addBlock(doc, { kind: 'tabs', name: 'Tabs' }, { in: page.id })
    const text = addBlock(doc, { kind: 'text', name: 'Text' }, { in: tabs.id })
    const kept = addBlock(doc, { kind: 'text', name: 'Kept' })
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText('Hello')])
    blockText(doc, text.id).insert(0, [paragraph])
    const words = doc.getXmlFragment(`bt|${text.id}`)
    expect(words.length).toBe(1)
    deleteBlock(doc, page.id)
    expect(listBlocks(doc).map((block) => block.id)).toEqual([kept.id])
    expect(words.length).toBe(0)
    expect(() => deleteBlock(doc, page.id)).toThrow('no block')
  })

  it('leaves a row opening nothing once the block it opened is deleted', () => {
    const doc = eatery()
    const page = addBlock(doc, { kind: 'record', of: 'orders' })
    const list = addBlock(doc, { kind: 'list', of: 'orders', fields: 'all', opens: page.id })
    deleteBlock(doc, page.id)
    expect(getBlock(doc, list.id)).not.toHaveProperty('opens')
    expect(missingBlocks(doc)).toEqual([])
  })

  it('holds words only in a text block', () => {
    const doc = eatery()
    const page = addBlock(doc, { kind: 'stack', name: 'Page' })
    expect(() => blockText(doc, page.id)).toThrow('not a text block')
  })

  it('keeps what two users typed into a text block before hearing of each other', () => {
    const a = eatery()
    const text = addBlock(a, { kind: 'text', name: 'Text' })
    const b = new Y.Doc()
    sync(a, b)
    for (const [doc, said] of [[a, 'from a'], [b, 'from b']] as const) {
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText(said)])
      blockText(doc, text.id).insert(0, [paragraph])
    }
    sync(a, b)
    expect(blockText(a, text.id).length).toBe(2)
    expect(blockText(a, text.id).toString()).toBe(blockText(b, text.id).toString())
  })
})

describe('what a document opens on', () => {
  it('calls the first opening block Default until it is named, and shows the one chosen while it is still offered', () => {
    const doc = eatery()
    const first = addBlock(doc, { kind: 'table', of: 'restaurants', fields: 'all' })
    const second = addBlock(doc, { kind: 'list', of: 'orders', fields: 'all' })
    expect(openingBlocks(doc).map(openingName)).toEqual(['Default', 'Untitled'])
    changeBlock(doc, first.id, { name: 'Places' })
    expect(openingBlocks(doc).map(openingName)).toEqual(['Places', 'Untitled'])
    expect(openingOn(doc, null)?.id).toBe(first.id)
    expect(openingOn(doc, second.id)?.id).toBe(second.id)
    deleteBlock(doc, second.id)
    expect(openingOn(doc, second.id)?.id).toBe(first.id)
    deleteBlock(doc, first.id)
    expect(openingOn(doc, null)).toBeNull()
  })

  it('lays a record out with the first record block of its table at the top', () => {
    const doc = eatery()
    expect(recordBlockOf(doc, 'orders')).toBeNull()
    const stack = addBlock(doc, { kind: 'stack' })
    addBlock(doc, { kind: 'record', of: 'restaurants' })
    const order = addBlock(doc, { kind: 'record', of: 'orders', name: 'Order' })
    addBlock(doc, { kind: 'record', of: 'orders', name: 'Order, short' })
    expect(recordBlockOf(doc, 'orders')?.id).toBe(order.id)
    expect(recordBlockOf(doc, 'restaurants')?.in).toBeNull()
    expect(stack.in).toBeNull()
  })

  it('reads the blocks from the top down, each holder before what it holds', () => {
    const doc = eatery()
    const tabs = addBlock(doc, { kind: 'tabs', name: 'Tabs' })
    addBlock(doc, { kind: 'text', name: 'After' })
    addBlock(doc, { kind: 'table', name: 'Inside', of: 'orders', fields: 'all' }, { in: tabs.id })
    addBlock(doc, { kind: 'text', name: 'Before' }, { index: 0 })
    expect(blocksTopToBottom(doc).map((block) => block.name)).toEqual(['Before', 'Tabs', 'Inside', 'After'])
  })
})

// Orders that repeat: a schedule field on the orders of an eatery.
function standing(): Y.Doc {
  const doc = eatery()
  addField(doc, { id: 'when', name: 'When', kind: 'schedule', parent: 'orders' })
  return doc
}

describe('a block of what is coming', () => {
  it('is wired to a schedule field of its table', () => {
    const doc = standing()
    expect(addBlock(doc, { kind: 'upcoming', name: 'Upcoming', of: 'orders', field: 'when', days: 14 })).toMatchObject({ kind: 'upcoming', of: 'orders', field: 'when', days: 14, in: null })
    expect(() => addBlock(doc, { kind: 'upcoming', of: 'orders', field: 'who' })).toThrow('field who is not a schedule')
    expect(() => addBlock(doc, { kind: 'upcoming', of: 'restaurants', field: 'when' })).toThrow('field when is not a field of table restaurants')
    expect(() => addBlock(doc, { kind: 'upcoming', of: 'orders', field: 'gone' })).toThrow('no field gone')
    expect(() => addBlock(doc, { kind: 'upcoming', of: 'orders', field: 'when', sort: [{ field: 'who' }] })).toThrow('an upcoming block has no "sort"')
  })

  it('is one of the blocks a document opens through', () => {
    const doc = standing()
    addBlock(doc, { kind: 'table', of: 'orders', fields: 'all' })
    addBlock(doc, { kind: 'upcoming', name: 'Upcoming', of: 'orders', field: 'when' })
    expect(openingBlocks(doc).map(openingName)).toEqual(['Default', 'Upcoming'])
  })

  it('narrows to the orders of the restaurant it is handed, as a table there does', () => {
    const doc = standing()
    const record = addBlock(doc, { kind: 'record', name: 'Restaurant', of: 'restaurants' })
    const inside = addBlock(doc, { kind: 'upcoming', of: 'orders', field: 'when', through: 'at' }, { in: record.id })
    expect(throughFields(doc, inside.id)).toEqual(['at'])
    expect(() => addBlock(doc, { kind: 'upcoming', of: 'orders', field: 'when', through: 'at' })).toThrow('"through" is for a block inside one that hands it a record')
  })

  it('opens from a line the page of that line’s record, and nothing once that page is deleted', () => {
    const doc = standing()
    const page = addBlock(doc, { kind: 'record', name: 'Order', of: 'orders' })
    const table = addBlock(doc, { kind: 'table', name: 'All', of: 'orders', fields: 'all' })
    const coming = addBlock(doc, { kind: 'upcoming', of: 'orders', field: 'when', opens: page.id })
    expect(opensTargets(doc, coming.id).map((block) => block.id)).toEqual([page.id])
    // A line stands for one record, so it never opens a block of many.
    expect(() => changeBlock(doc, coming.id, { opens: table.id })).toThrow('opens a record block of the same table')
    expect(openingBlocks(doc).map((block) => block.id)).toEqual([table.id, coming.id])
    deleteBlock(doc, page.id)
    expect(getBlock(doc, coming.id)).not.toHaveProperty('opens')
  })

  it('names a block its line opens that is not there', () => {
    const doc = standing()
    const coming = addBlock(doc, { kind: 'upcoming', of: 'orders', field: 'when', opens: 'order' })
    expect(missingBlocks(doc)).toEqual([`${coming.id} → order`])
  })

  it('is offered for each schedule field, and for none where no table has one', () => {
    expect(offers(eatery(), null).some((offer) => offer.kind === 'upcoming')).toBe(false)
    const doc = standing()
    const offered = offers(doc, null).filter((offer) => offer.kind === 'upcoming')
    expect(offered.map((offer) => offer.label)).toEqual(['Orders, by When'])
    expect(addBlock(doc, offered[0]!.block)).toMatchObject({ kind: 'upcoming', name: 'Upcoming', of: 'orders', field: 'when' })
    // Inside a restaurant's page it is offered narrowed to that restaurant's orders first.
    const place = addBlock(doc, { kind: 'record', of: 'restaurants' })
    const inside = offers(doc, place.id).filter((offer) => offer.kind === 'upcoming')
    expect(inside.map((offer) => offer.label)).toEqual(['Orders, by When, where Restaurant is this record', 'Orders, by When, every record'])
    expect(addBlock(doc, inside[0]!.block, { in: place.id })).toMatchObject({ through: 'at' })
  })

  it('is pointed at another schedule by changing its table and field together', () => {
    const doc = standing()
    addField(doc, { id: 'opens', name: 'Opening', kind: 'schedule', parent: 'restaurants' })
    const coming = addBlock(doc, { kind: 'upcoming', of: 'orders', field: 'when' })
    expect(() => rewiring(doc, coming.id, 'restaurants')).toThrow('change its "of" and "field" together')
    changeBlock(doc, coming.id, { of: 'restaurants', field: 'opens' })
    expect(getBlock(doc, coming.id)).toMatchObject({ of: 'restaurants', field: 'opens' })
  })
})

describe('what an editor offers', () => {
  const said = (doc: Y.Doc, holder: string | null) => offers(doc, holder).map((offer) => `${offer.kind}: ${offer.label}`)

  it('offers at the top every table as a table, a list and a page for one record, and the blocks that need nothing', () => {
    const doc = eatery()
    expect(said(doc, null)).toEqual(['table: Restaurants', 'table: Orders', 'list: Restaurants', 'list: Orders', 'record: Restaurants', 'record: Orders', 'text: ', 'stack: ', 'tabs: ', 'columns: ', 'code: '])
    // A line of a list says what its record is called, and a table shows every field.
    expect(offers(doc, null).find((offer) => offer.kind === 'list')!.block).toMatchObject({ of: 'restaurants', fields: ['name'] })
    expect(offers(doc, null).find((offer) => offer.kind === 'table')!.block).toMatchObject({ of: 'restaurants', fields: 'all' })
  })

  it('offers inside a record block its fields and the tables that point at it, narrowed to the record', () => {
    const doc = eatery()
    const place = addBlock(doc, { kind: 'record', of: 'restaurants' })
    expect(said(doc, place.id)).toEqual([
      'field: Restaurant',
      'field: Notes',
      'table: Orders, where Restaurant is this record',
      'table: Restaurants, every record',
      'table: Orders, every record',
      'list: Orders, where Restaurant is this record',
      'list: Restaurants, every record',
      'list: Orders, every record',
      'text: ',
      'stack: ',
      'tabs: ',
      'columns: ',
      'code: ',
    ])
    const narrowed = offers(doc, place.id).find((offer) => offer.label.includes('where'))!
    expect(addBlock(doc, narrowed.block, { in: place.id })).toMatchObject({ through: 'at', of: 'orders' })
    // A stack inside it passes the record on.
    const stack = addBlock(doc, { kind: 'stack' }, { in: place.id })
    expect(said(doc, stack.id)).toContain('field: Restaurant')
  })

  it('names the blocks a row could open: a record block for a row of one record, the records themselves for a row of a group', () => {
    const doc = eatery()
    const list = addBlock(doc, { kind: 'list', of: 'orders', fields: ['who'] })
    const page = addBlock(doc, { kind: 'record', of: 'orders' })
    const all = addBlock(doc, { kind: 'table', of: 'orders', fields: 'all' })
    addBlock(doc, { kind: 'record', of: 'restaurants' })
    const stack = addBlock(doc, { kind: 'stack' })
    addBlock(doc, { kind: 'table', of: 'orders', fields: 'all' }, { in: stack.id })
    expect(opensTargets(doc, list.id).map((block) => block.id)).toEqual([page.id])
    changeBlock(doc, list.id, { groupBy: ['who'] })
    expect(opensTargets(doc, list.id).map((block) => block.id)).toEqual([all.id])
    expect(opensTargets(doc, all.id).map((block) => block.id)).toEqual([page.id])
  })

  it('names the references a block could be narrowed through where it stands, and the blocks it could move into', () => {
    const doc = eatery()
    const place = addBlock(doc, { kind: 'record', of: 'restaurants' })
    const orders = addBlock(doc, { kind: 'table', of: 'orders', fields: 'all' }, { in: place.id })
    const loose = addBlock(doc, { kind: 'table', of: 'orders', fields: 'all' })
    const name = addBlock(doc, { kind: 'field', field: 'name' }, { in: place.id })
    const stack = addBlock(doc, { kind: 'stack' }, { in: place.id })
    const tabs = addBlock(doc, { kind: 'tabs' })
    expect(throughFields(doc, orders.id)).toEqual(['at'])
    expect(throughFields(doc, loose.id)).toEqual([])
    // A field goes only where a record of its table is handed, and nothing goes inside itself.
    expect(holdersFor(doc, name.id).map((block) => block.id)).toEqual([stack.id])
    expect(holdersFor(doc, loose.id).map((block) => block.id)).toEqual([place.id, stack.id, tabs.id])
    expect(holdersFor(doc, place.id).map((block) => block.id)).toEqual([])
    expect(countInside(doc, place.id)).toBe(3)
  })

  it('points a block at another table, dropping what it said in terms of the old one', () => {
    const doc = eatery()
    const page = addBlock(doc, { kind: 'record', of: 'orders' })
    const list = addBlock(doc, { kind: 'list', name: 'Mine', of: 'orders', fields: ['who'], tick: 'active', sort: [{ field: 'who', descending: false }], opens: page.id, search: true })
    expect(rewiring(doc, list.id, 'orders')).toBeNull()
    changeBlock(doc, list.id, rewiring(doc, list.id, 'restaurants')!)
    expect(getBlock(doc, list.id)).toEqual({ id: list.id, in: null, order: list.order, kind: 'list', name: 'Mine', of: 'restaurants', fields: 'all', search: true })
    changeBlock(doc, page.id, rewiring(doc, page.id, 'restaurants')!)
    expect(getBlock(doc, page.id)).toMatchObject({ of: 'restaurants' })
    addBlock(doc, { kind: 'field', field: 'name' }, { in: page.id })
    expect(() => rewiring(doc, page.id, 'orders')).toThrow('keeps its table')
  })
})
