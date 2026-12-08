import { describe, expect, it } from 'vitest'
import { DEFAULT_LEVEL, parseLevel, storedTitle, summaryFields, titleField } from './level'

const fields = [
  { id: 'notes', kind: 'richtext' },
  { id: 'name', kind: 'text' },
  { id: 'phone', kind: 'text' },
  { id: 'orders', kind: 'list' },
  { id: 'open', kind: 'checkbox' },
  { id: 'rating', kind: 'number' },
]

describe('parseLevel', () => {
  it('reads what was stored', () => {
    const settings = { layout: 'pages', group: 'open' } as const
    expect(parseLevel(JSON.stringify(settings))).toEqual(settings)
  })

  it('reads a checklist', () => {
    expect(parseLevel(JSON.stringify({ layout: 'checklist' })).layout).toBe('checklist')
  })

  it('falls back to a plain table for anything unreadable', () => {
    expect(parseLevel(undefined)).toEqual(DEFAULT_LEVEL)
    expect(parseLevel('{')).toEqual(DEFAULT_LEVEL)
    expect(parseLevel(JSON.stringify({ layout: 'cards', group: [] }))).toEqual(DEFAULT_LEVEL)
  })

  it('no longer carries a name or a summary, and still gives up the name an older document kept there', () => {
    const stored = JSON.stringify({ layout: 'pages', title: 'name', summary: ['orders'], group: null })
    expect(parseLevel(stored)).toEqual({ layout: 'pages', group: null })
    expect(storedTitle(stored)).toBe('name')
    expect(storedTitle(JSON.stringify({ title: 3 }))).toBeNull()
    expect(storedTitle(undefined)).toBeNull()
  })
})

describe('what a record is named by', () => {
  it('is the first short text field when none is chosen', () => {
    expect(titleField(null, fields)?.id).toBe('name')
  })

  it('is the chosen field while that is a text field of the level', () => {
    expect(titleField('phone', fields)?.id).toBe('phone')
    expect(titleField('deleted', fields)?.id).toBe('name')
    expect(titleField('rating', fields)?.id).toBe('name')
  })

  it('is nothing when the level has no short text field', () => {
    expect(titleField(null, [{ id: 'n', kind: 'number' }])).toBeUndefined()
  })
})

describe("a row of a list field's items", () => {
  it('shows the first few short fields beside the name, never the name again or formatted text', () => {
    expect(summaryFields(titleField(null, fields), fields).map((field) => field.id)).toEqual(['phone', 'orders', 'open'])
    expect(summaryFields(titleField('phone', fields), fields).map((field) => field.id)).toEqual(['name', 'orders', 'open'])
  })
})

describe('a level\'s numbering', () => {
  it('is kept with the level, and a level without any reads as it always did', () => {
    const numbering = [{ style: 'I' }, { style: '1', joined: true }]
    expect(parseLevel(JSON.stringify({ ...DEFAULT_LEVEL, numbering }))).toEqual({ ...DEFAULT_LEVEL, numbering })
    expect(parseLevel(JSON.stringify({ ...DEFAULT_LEVEL, numbering: null }))).toEqual(DEFAULT_LEVEL)
  })
})
