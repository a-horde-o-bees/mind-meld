import { describe, expect, it } from 'vitest'
import { chooseBlock, chosenBlock } from './chosen-block'

describe('the block this device opens a document on', () => {
  it('is none until one is chosen, and is kept for that document alone', () => {
    expect(chosenBlock('chosen-a')).toBeNull()
    chooseBlock('chosen-a', 'mine')
    expect(chosenBlock('chosen-a')).toBe('mine')
    expect(chosenBlock('chosen-b')).toBeNull()
  })
})
