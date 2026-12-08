import { describe, expect, it } from 'vitest'
import { deletePrompt, trimPrompt } from './delete-prompt'

describe('deletePrompt', () => {
  it('asks nothing when no record goes with the one deleted', () => {
    expect(deletePrompt('Thai Palace', { direct: 0, deeper: false })).toBeNull()
  })

  it('counts the records that belong to it directly', () => {
    expect(deletePrompt('Thai Palace', { direct: 1, deeper: false })).toBe('Delete “Thai Palace” and the 1 record that belongs to it?')
    expect(deletePrompt('Thai Palace', { direct: 3, deeper: false })).toBe('Delete “Thai Palace” and the 3 records that belong to it?')
  })

  it('says that more goes with them, without counting it', () => {
    expect(deletePrompt('Clothes', { direct: 2, deeper: true })).toBe('Delete “Clothes” and the 2 records that belong to it, and everything under them?')
  })
})

describe('trimPrompt', () => {
  it('asks nothing when no record points at more than one', () => {
    expect(trimPrompt('Assigned to', 0)).toBeNull()
  })

  it('says how many records lose links, and which each keeps', () => {
    expect(trimPrompt('Assigned to', 1)).toBe('1 record points at more than one through “Assigned to”. Each keeps the first and loses the rest. Make it hold one record?')
    expect(trimPrompt('Assigned to', 4)).toBe('4 records point at more than one through “Assigned to”. Each keeps the first and loses the rest. Make it hold one record?')
  })
})
