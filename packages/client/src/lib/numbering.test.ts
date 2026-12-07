import { describe, expect, it } from 'vitest'
import { NUMBER_PRESETS, numberOf, parseNumbering, type Numbering } from './numbering'

const preset = (key: string) => NUMBER_PRESETS.find((each) => each.key === key)!.levels

describe('outline numbering', () => {
  it('counts 1. 2. 3. at every depth', () => {
    expect([[1], [2], [2, 1], [2, 3, 4]].map((path) => numberOf(path, preset('numbers')))).toEqual(['1.', '2.', '1.', '4.'])
  })

  it('joins each number to those above it, as 1.3.1.4.6', () => {
    expect([[1], [1, 2], [1, 3, 1, 4, 6]].map((path) => numberOf(path, preset('legal')))).toEqual(['1.', '1.2', '1.3.1.4.6'])
  })

  it('gives each depth its own style, I. A. 1. a. i., and keeps the last for anything deeper', () => {
    expect([[3], [3, 2], [3, 2, 4], [3, 2, 4, 2], [3, 2, 4, 2, 4], [3, 2, 4, 2, 4, 9]].map((path) => numberOf(path, preset('classic')))).toEqual(['III.', 'B.', '4.', 'b.', 'iv.', 'ix.'])
  })

  it('takes a style of your own for each level, joined or not', () => {
    const own: Numbering = [{ style: 'I' }, { style: '1', joined: true }, { style: 'a', joined: true }, { style: 'none' }]
    expect([[2], [2, 3], [2, 3, 1], [2, 3, 1, 5]].map((path) => numberOf(path, own))).toEqual(['II.', 'II.3', 'II.3.a', ''])
  })

  it('goes on past Z and past the small roman numerals', () => {
    expect(numberOf([27], [{ style: 'A' }])).toBe('AA.')
    expect(numberOf([1994], [{ style: 'I' }])).toBe('MCMXCIV.')
  })

  it('reads stored numbering piece by piece, and none where nothing in it is readable', () => {
    expect(parseNumbering([{ style: '1', joined: true }, { style: 'kanji' }, { style: 'a', joined: 'yes' }])).toEqual([{ style: '1', joined: true }, { style: 'a' }])
    expect(parseNumbering([])).toBeUndefined()
    expect(parseNumbering('1.1')).toBeUndefined()
  })
})
