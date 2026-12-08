import { describe, expect, it } from 'vitest'
import { nest } from './nest'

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
