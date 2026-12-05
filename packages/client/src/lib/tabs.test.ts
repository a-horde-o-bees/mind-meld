import { describe, expect, it } from 'vitest'
import { groupTabs, inCollections, readTabs, withTab, withoutTab, type Tab } from './tabs'

const tab = (collectionId: string, id: string): Tab => ({ collectionId, type: 'note', id })
const a1 = tab('a', '1')
const a2 = tab('a', '2')
const b1 = tab('b', '1')

describe('opening', () => {
  it('adds a tab once', () => {
    const tabs = withTab(withTab([], a1), a1)
    expect(tabs).toEqual([a1])
  })

  it('tells documents with the same id in different collections apart', () => {
    expect(withTab([a1], b1)).toEqual([a1, b1])
  })
})

describe('grouping', () => {
  it('keeps tabs from one collection together, however they were interleaved', () => {
    expect(groupTabs([a1, b1, a2])).toEqual([
      { collectionId: 'a', tabs: [a1, a2] },
      { collectionId: 'b', tabs: [b1] },
    ])
  })
})

describe('closing', () => {
  it('moves to the neighbour on the right as displayed', () => {
    expect(withoutTab([a1, b1, a2], a1)).toEqual({ tabs: [b1, a2], next: a2 })
  })

  it('moves left when the last tab is closed, and nowhere when it was the only one', () => {
    expect(withoutTab([a1, b1], b1).next).toEqual(a1)
    expect(withoutTab([a1], a1)).toEqual({ tabs: [], next: null })
  })

  it('leaves the list alone for a tab that is not open', () => {
    const tabs = [a1]
    expect(withoutTab(tabs, b1)).toEqual({ tabs, next: null })
  })
})

describe('collections that went away', () => {
  it('drops their tabs', () => {
    expect(inCollections([a1, b1, a2], ['a'])).toEqual([a1, a2])
  })

  it('returns the same list when nothing changed, so it can be used in an effect', () => {
    const tabs = [a1, b1]
    expect(inCollections(tabs, ['a', 'b'])).toBe(tabs)
  })
})

describe('saved tabs', () => {
  const storage = (value: string | null) => ({ getItem: () => value })

  it('reads back what was saved', () => {
    expect(readTabs(storage(JSON.stringify([a1, b1])), 'ana')).toEqual([a1, b1])
  })

  it('ignores a missing, damaged or foreign value', () => {
    expect(readTabs(storage(null), 'ana')).toEqual([])
    expect(readTabs(storage('{oops'), 'ana')).toEqual([])
    expect(readTabs(storage('[{"id":"1"},null,{"collectionId":"a","id":"1","type":"wat"}]'), 'ana')).toEqual([])
  })
})
