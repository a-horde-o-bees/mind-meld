import { describe, expect, it } from 'vitest'
import { below, level, nest, outline } from './nest'
import { arrange } from './arrange'

const records = (pointing: Record<string, string | null>) => Object.entries(pointing).map(([id, parent]) => ({ id, values: { parent } }))
const placed = (pointing: Record<string, string | null>, field: string | null = 'parent') => Object.fromEntries(nest(records(pointing), field).map((record) => [record.id, record.closes === null ? record.under : `top, closes under ${record.closes}`]))

describe('nest', () => {
  it('draws each record under the one it points at', () => {
    expect(placed({ a: null, b: 'a', c: 'b', d: null })).toEqual({ a: null, b: 'a', c: 'b', d: null })
  })

  it('nests nothing where no field is named', () => {
    expect(placed({ a: null, b: 'a' }, null)).toEqual({ a: null, b: null })
  })

  it('stands a record at the top when what it points at is not among the records', () => {
    expect(placed({ b: 'elsewhere', c: 'b' })).toEqual({ b: null, c: 'b' })
  })

  it('draws a circle once from its first record, and says where it closes', () => {
    // a is under c, b under a, c under b: nothing is at the top.
    expect(placed({ a: 'c', b: 'a', c: 'b' })).toEqual({ a: 'top, closes under c', b: 'a', c: 'b' })
    expect(placed({ c: 'b', b: 'a', a: 'c' })).toEqual({ c: 'top, closes under b', b: 'a', a: 'c' })
  })

  it('keeps what hangs from a circle under the record it points at', () => {
    expect(placed({ leaf: 'b', a: 'b', b: 'a', apart: null })).toEqual({ leaf: 'b', a: 'top, closes under b', b: 'a', apart: null })
  })

  it('draws a record that points at itself with a pointer back to it', () => {
    expect(placed({ a: 'a', b: 'a' })).toEqual({ a: 'top, closes under a', b: 'a' })
  })

  it.todo('draws a record under each record it points at through a reference that holds several')

  it('draws each of two circles from its own first record', () => {
    expect(placed({ a: 'b', b: 'a', c: 'd', d: 'c' })).toEqual({ a: 'top, closes under b', b: 'a', c: 'top, closes under d', d: 'c' })
  })
})

describe('outline', () => {
  const lines = (pointing: Record<string, string | null>, compare?: (a: { id: string }, b: { id: string }) => number) =>
    outline(nest(records(pointing), 'parent'), compare).map((row) => `${row.path.join('.')} ${row.record.id}`)

  it('puts each record straight before what stands under it, numbered by where it stands', () => {
    expect(lines({ a: null, b: null, a1: 'a', b1: 'b', a2: 'a', a1x: 'a1' })).toEqual(['1 a', '1.1 a1', '1.1.1 a1x', '1.2 a2', '2 b', '2.1 b1'])
  })

  it('says how deep a record stands and which records stand beside it', () => {
    const rows = outline(nest(records({ a: null, a1: 'a', a2: 'a' }), 'parent'))
    expect(rows.map((row) => [row.record.id, row.depth, row.index, row.siblings.map((record) => record.id)])).toEqual([
      ['a', 0, 0, ['a']],
      ['a1', 1, 0, ['a1', 'a2']],
      ['a2', 1, 1, ['a1', 'a2']],
    ])
  })

  it('starts a branch at the top from a record whose parent is not among those shown', () => {
    // What is shown may be only some of a table: a filter can hide the parent and keep the child.
    const shown = nest(records({ a: null, a1: 'a', a1x: 'a1' }), 'parent').filter((record) => record.id !== 'a1')
    expect(outline(shown).map((row) => `${row.path.join('.')} ${row.record.id}`)).toEqual(['1 a', '2 a1x'])
  })

  it('orders the records under one parent among themselves, never across parents', () => {
    const backwards = (a: { id: string }, b: { id: string }) => b.id.localeCompare(a.id)
    expect(lines({ a: null, b: null, a1: 'a', a2: 'a', b1: 'b' }, backwards)).toEqual(['1 b', '1.1 b1', '2 a', '2.1 a2', '2.2 a1'])
  })

  it('names, under the record a circle closes at, the record it leads back to', () => {
    const rows = outline(nest(records({ a: 'c', b: 'a', c: 'b' }), 'parent'))
    expect(rows.map((row) => [row.record.id, row.depth, row.closing.map((record) => record.id)])).toEqual([
      ['a', 0, []],
      ['b', 1, []],
      ['c', 2, ['a']],
    ])
  })
})

describe('level', () => {
  const packing = { clothes: null, documents: null, socks: 'clothes', jacket: 'clothes', passport: 'documents', left: 'socks' }
  const on = (pointing: Record<string, string | null>, at: string | null) => {
    const shown = level(nest(records(pointing), 'parent'), at)
    return { at: shown.at?.id ?? null, trail: shown.trail.map((record) => record.id), rows: shown.rows.map((record) => record.id), back: shown.back.map((record) => record.id) }
  }

  it('shows the records at the top where no record is stepped into', () => {
    expect(on(packing, null)).toEqual({ at: null, trail: [], rows: ['clothes', 'documents'], back: [] })
  })

  it('shows only what stands straight under the record stepped into', () => {
    expect(on(packing, 'clothes')).toEqual({ at: 'clothes', trail: ['clothes'], rows: ['socks', 'jacket'], back: [] })
  })

  it('keeps a trail from the top down to the record stepped into', () => {
    expect(on(packing, 'socks')).toEqual({ at: 'socks', trail: ['clothes', 'socks'], rows: ['left'], back: [] })
  })

  it('opens a record with nothing under it as an empty level', () => {
    expect(on(packing, 'passport')).toEqual({ at: 'passport', trail: ['documents', 'passport'], rows: [], back: [] })
  })

  it('shows the top when the record stepped into is no longer there', () => {
    expect(on(packing, 'given away')).toEqual({ at: null, trail: [], rows: ['clothes', 'documents'], back: [] })
  })

  it('leads back up the trail where a circle closes, and never shows the circle again', () => {
    // a is under c, b under a, c under b: stepping into c reaches a, which the trail already starts from.
    const circle = { a: 'c', b: 'a', c: 'b' }
    expect(on(circle, null).rows).toEqual(['a'])
    expect(on(circle, 'c')).toEqual({ at: 'c', trail: ['a', 'b', 'c'], rows: [], back: ['a'] })
  })
})

describe('below', () => {
  it('gathers every record drawn anywhere under each record', () => {
    const all = below(nest(records({ a: null, a1: 'a', a1x: 'a1', b: null }), 'parent'))
    expect(Object.fromEntries([...all].map(([id, under]) => [id, under.map((record) => record.id)]))).toEqual({ a: ['a1', 'a1x'], a1: ['a1x'] })
  })
})

describe('nesting by a reference in conflict', () => {
  const disputed = (id: string, candidates: (string | null)[]) => ({ id, values: {}, conflicts: { parent: candidates.map((value) => ({ value })) }, unsettled: ['parent'] })

  it('places a record whose reference is unsettled under nothing, apart from the top, and keeps what is under it there', () => {
    const tree = nest([{ id: 'a', values: { parent: null } }, disputed('b', ['a', null]), { id: 'c', values: { parent: 'b' } }], 'parent')
    expect(tree.map((record) => [record.id, record.under, record.unplaced ?? false])).toEqual([
      ['a', null, false],
      ['b', null, true],
      ['c', 'b', false],
    ])
  })

  it('leaves a record placed when what is unsettled is another field', () => {
    const tree = nest([{ id: 'a', values: { parent: null } }, { id: 'b', values: { parent: 'a' }, conflicts: { title: [{ value: 'x' }, { value: 'y' }] }, unsettled: ['title'] }], 'parent')
    expect(tree.map((record) => record.unplaced ?? false)).toEqual([false, false])
  })

  it('draws a record it could not place apart from the top, in an outline and in a level', () => {
    const tree = nest([{ id: 'a', order: '1', values: { parent: null } }, { ...disputed('b', ['a', null]), order: '2' }, { id: 'c', order: '3', values: { parent: 'b' } }], 'parent')
    const how = { fields: [{ id: 'parent', kind: 'reference' }], nestBy: 'parent' }
    const whole = arrange(tree, how)
    expect(outline(whole.placed).map((row) => row.record.id)).toEqual(['a'])
    expect(outline(whole.unplaced).map((row) => [row.record.id, row.depth])).toEqual([
      ['b', 0],
      ['c', 1],
    ])
    const top = arrange(level(tree, null).rows, how)
    expect([top.placed.map((record) => record.id), top.unplaced.map((record) => record.id)]).toEqual([['a'], ['b']])
    expect(level(tree, 'b').rows.map((record) => record.id)).toEqual(['c'])
  })
})

