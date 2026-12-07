import { describe, expect, it } from 'vitest'
import { DEFAULT_LEVEL, parseLevel, summaryFields, titleField } from './level'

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
    const settings = { layout: 'pages', title: 'name', summary: ['orders'], group: 'open' } as const
    expect(parseLevel(JSON.stringify(settings))).toEqual(settings)
  })

  it('reads a checklist', () => {
    expect(parseLevel(JSON.stringify({ layout: 'checklist' })).layout).toBe('checklist')
  })

  it('falls back to a table with default rows for anything unreadable', () => {
    expect(parseLevel(undefined)).toEqual(DEFAULT_LEVEL)
    expect(parseLevel('{')).toEqual(DEFAULT_LEVEL)
    expect(parseLevel(JSON.stringify({ layout: 'cards', title: 3, summary: 'x', group: [] }))).toEqual(DEFAULT_LEVEL)
  })

  it('keeps an empty summary apart from no summary, so a row can show its name alone', () => {
    expect(parseLevel(JSON.stringify({ summary: [] })).summary).toEqual([])
    expect(parseLevel(JSON.stringify({})).summary).toBeNull()
  })
})

describe('a row with no settings', () => {
  it('is named by the first short text field', () => {
    expect(titleField(DEFAULT_LEVEL, fields)?.id).toBe('name')
  })

  it('shows the next few short fields, never formatted text', () => {
    expect(summaryFields(DEFAULT_LEVEL, fields).map((field) => field.id)).toEqual(['phone', 'orders', 'open'])
  })

  it('has no name when the level has no short text field', () => {
    expect(titleField(DEFAULT_LEVEL, [{ id: 'n', kind: 'number' }])).toBeUndefined()
  })
})

describe('a row with settings', () => {
  it('is named by the chosen field and shows the chosen fields in the level order', () => {
    const settings = { ...DEFAULT_LEVEL, title: 'phone', summary: ['rating', 'orders'] }
    expect(titleField(settings, fields)?.id).toBe('phone')
    expect(summaryFields(settings, fields).map((field) => field.id)).toEqual(['orders', 'rating'])
  })

  it('falls back to the default name when the chosen field is gone, and drops summary fields that are gone', () => {
    const settings = { ...DEFAULT_LEVEL, title: 'deleted', summary: ['deleted', 'rating'] }
    expect(titleField(settings, fields)?.id).toBe('name')
    expect(summaryFields(settings, fields).map((field) => field.id)).toEqual(['rating'])
  })

  it('never repeats the name in the summary', () => {
    expect(summaryFields({ ...DEFAULT_LEVEL, summary: ['name', 'rating'] }, fields).map((field) => field.id)).toEqual(['rating'])
  })
})

describe('a level\'s numbering', () => {
  it('is kept with the level, and a level without any reads as it always did', () => {
    const numbering = [{ style: 'I' }, { style: '1', joined: true }]
    expect(parseLevel(JSON.stringify({ ...DEFAULT_LEVEL, numbering }))).toEqual({ ...DEFAULT_LEVEL, numbering })
    expect(parseLevel(JSON.stringify({ ...DEFAULT_LEVEL, numbering: null }))).toEqual(DEFAULT_LEVEL)
  })
})
