import { describe, expect, it } from 'vitest'
import { diffWords } from './text-diff'

describe('telling two texts apart', () => {
  it('finds nothing changed in the same text', () => {
    expect(diffWords('one two', 'one two')).toEqual([{ kind: 'same', text: 'one two' }])
    expect(diffWords('', '')).toEqual([])
  })

  it('marks a word swapped for another, with the old one first', () => {
    expect(diffWords('status is Packed today', 'status is Shipped today')).toEqual([
      { kind: 'same', text: 'status is ' },
      { kind: 'removed', text: 'Packed ' },
      { kind: 'added', text: 'Shipped ' },
      { kind: 'same', text: 'today' },
    ])
  })

  it('marks words put in and taken out in several places', () => {
    expect(diffWords('Call the front desk before delivery.', 'Call Priya before delivery and use the side entrance.')).toEqual([
      { kind: 'same', text: 'Call ' },
      { kind: 'removed', text: 'the front desk ' },
      { kind: 'added', text: 'Priya ' },
      { kind: 'same', text: 'before ' },
      { kind: 'removed', text: 'delivery.' },
      { kind: 'added', text: 'delivery and use the side entrance.' },
    ])
  })

  it('keeps a word that gains or loses the words after it', () => {
    expect(diffWords('see the link', 'see the link and more')).toEqual([
      { kind: 'same', text: 'see the link' },
      { kind: 'added', text: ' and more' },
    ])
    expect(diffWords('see the link and more', 'see the link')).toEqual([
      { kind: 'same', text: 'see the link' },
      { kind: 'removed', text: ' and more' },
    ])
  })

  it('keeps a word whose space after it changed, and marks only the space', () => {
    expect(diffWords('one two three', 'one two\nthree')).toEqual([
      { kind: 'same', text: 'one two' },
      { kind: 'removed', text: ' ' },
      { kind: 'added', text: '\n' },
      { kind: 'same', text: 'three' },
    ])
  })

  it('shows a text written from nothing as all added, and one cleared as all removed', () => {
    expect(diffWords('', 'new text')).toEqual([{ kind: 'added', text: 'new text' }])
    expect(diffWords('old text', '')).toEqual([{ kind: 'removed', text: 'old text' }])
  })

  it('gives back exactly each text when its stretches are joined', () => {
    const before = 'a  b\nc d e'
    const after = 'a b\nx d  e f'
    const stretches = diffWords(before, after)
    expect(stretches.filter((each) => each.kind !== 'added').map((each) => each.text).join('')).toBe(before)
    expect(stretches.filter((each) => each.kind !== 'removed').map((each) => each.text).join('')).toBe(after)
  })
})
