import { describe, expect, it } from 'vitest'
import { chooseView, chosenView } from './chosen-view'

describe('the view of a document this device shows', () => {
  it('is none until one is chosen, and is kept for that document alone', () => {
    expect(chosenView('chosen-a')).toBeNull()
    chooseView('chosen-a', 'mine')
    expect(chosenView('chosen-a')).toBe('mine')
    expect(chosenView('chosen-b')).toBeNull()
  })
})
