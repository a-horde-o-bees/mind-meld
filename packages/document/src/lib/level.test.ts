import { describe, expect, it } from 'vitest'
import { titleField } from './level'

const fields = [
  { id: 'notes', kind: 'richtext' },
  { id: 'name', kind: 'text' },
  { id: 'phone', kind: 'text' },
  { id: 'open', kind: 'checkbox' },
  { id: 'rating', kind: 'number' },
]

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
