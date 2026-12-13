import { describe, expect, it } from 'vitest'
import { broken, parseLimits, ruled, summarise } from './rules'
import { UNSETTLED } from './unsettled'

const field = (kind: string, rules: Partial<{ required: boolean; limits: ReturnType<typeof parseLimits> }> = {}) => ({ kind, required: false, limits: null, ...rules })

describe("a field's limits", () => {
  it('keeps only what its kind can be held to', () => {
    expect(parseLimits({ min: 1, max: 9, maxLength: 3 }, 'number')).toEqual({ min: 1, max: 9 })
    expect(parseLimits('{"minLength":2,"maxLength":5,"pattern":"[A-Z]+","min":1}', 'text')).toEqual({ minLength: 2, maxLength: 5, pattern: '[A-Z]+' })
    expect(parseLimits({ min: 1 }, 'date')).toBeNull()
  })

  it('drops a pattern that is not a regular expression, and anything unreadable', () => {
    expect(parseLimits({ pattern: '[' }, 'text')).toBeNull()
    expect(parseLimits({ min: 'one', max: Infinity }, 'number')).toBeNull()
    expect(parseLimits('not json', 'text')).toBeNull()
  })
})

describe('a value that breaks a rule', () => {
  it('is a blank where a value is required, whitespace included', () => {
    expect(broken(field('text', { required: true }), '  ')).toBe('Needs a value')
    expect(broken(field('number', { required: true }), undefined)).toBe('Needs a value')
    expect(broken(field('number', { required: true }), 0)).toBeNull()
    expect(broken(field('text'), '')).toBeNull()
  })

  it('is a number outside its least and most', () => {
    const limited = field('number', { limits: { min: 1, max: 10 } })
    expect(broken(limited, 0)).toMatch(/least/)
    expect(broken(limited, 11)).toMatch(/most/)
    expect(broken(limited, 10)).toBeNull()
  })

  it('is a text too short, too long, or not wholly matching its pattern', () => {
    expect(broken(field('text', { limits: { minLength: 3 } }), 'ab')).toMatch(/Shorter/)
    expect(broken(field('text', { limits: { maxLength: 3 } }), 'abcd')).toMatch(/Longer/)
    const coded = field('text', { limits: { pattern: '[A-Z]{2}\\d+' } })
    expect(broken(coded, 'AB12')).toBeNull()
    expect(broken(coded, 'xAB12')).toMatch(/pattern/)
  })

  it('is never a blank that nothing requires, whatever the limits', () => {
    expect(broken(field('text', { limits: { minLength: 3 } }), '')).toBeNull()
  })

  it('is never a value that is unsettled, however the field is required or limited', () => {
    expect(broken(field('text', { required: true }), UNSETTLED)).toBeNull()
    expect(broken(field('number', { required: true, limits: { min: 1 } }), UNSETTLED)).toBeNull()
  })

  it('reads a required value in conflict as unsettled, not as the blank its record holds, so it never needs a value', () => {
    const disputed = { values: {}, conflicts: { name: [{ value: 'Ann' }, { value: null }] } }
    expect(ruled(disputed, 'name')).toBe(UNSETTLED)
    expect(broken(field('text', { required: true }), ruled(disputed, 'name'))).toBeNull()
    expect(broken(field('text', { required: true }), ruled({ values: {} }, 'name'))).toBe('Needs a value')
    expect(ruled({ values: { at: null }, links: { at: ['r1', 'r2'] } }, 'at')).toBe('r1')
  })
})

describe("a field's rules in a few words", () => {
  it('names the default first, then each condition as its panel labels it', () => {
    expect(summarise({ unique: true, required: true, defaultValue: 'x', limits: { maxLength: 3 } })).toEqual(['Default', 'Required', 'Unique', 'Limits'])
    expect(summarise({ unique: false, required: false, defaultValue: null, limits: null })).toEqual([])
  })
})
