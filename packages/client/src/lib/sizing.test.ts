import { describe, expect, it } from 'vitest'
import { chosenLabel } from './sizing'

const options = [
  { value: 'a', label: 'Open' },
  { value: 'b', label: 'Waiting on someone else' },
]

describe('chosenLabel', () => {
  it('is the picked choice, so a column is as wide as what its rows show and not as its longest option', () => {
    expect(chosenLabel(options, 'a', '—')).toBe('Open')
    expect(chosenLabel(options, 'b', '—')).toBe('Waiting on someone else')
  })

  it('reads as nothing picked when empty or when the choice no longer exists', () => {
    expect(chosenLabel(options, null, '—')).toBe('—')
    expect(chosenLabel(options, 'gone', 'None')).toBe('None')
  })
})
