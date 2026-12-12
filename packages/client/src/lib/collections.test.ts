import { describe, expect, it } from 'vitest'
import {
  canWrite,
  deletionQuestion,
  groupCollections,
  invitationText,
  invitedNotice,
  ordersForMove,
  readCachedCollections,
  removalQuestion,
  ROLE_LABELS,
  waitingInvite,
  type Collection,
} from './collections'

const household: Collection = { id: 'c1', name: 'Household', role: 'editor', personal: false, order: null }
const storage = (value: string | null) => ({ getItem: () => value })

describe('cached collections', () => {
  it('returns the list last saved for this account', () => {
    expect(readCachedCollections(storage(JSON.stringify([household])), 'ana')).toEqual([household])
  })

  it('reads each account under its own key', () => {
    const keys: string[] = []
    readCachedCollections({ getItem: (key) => (keys.push(key), null) }, 'ana')
    readCachedCollections({ getItem: (key) => (keys.push(key), null) }, 'ben')
    expect(new Set(keys).size).toBe(2)
  })

  it('treats a missing or damaged cache as no answer yet', () => {
    expect(readCachedCollections(storage(null), 'ana')).toBeNull()
    expect(readCachedCollections(storage('{not json'), 'ana')).toBeNull()
    expect(readCachedCollections(storage('{"id":"c1"}'), 'ana')).toBeNull()
  })
})

describe('canWrite', () => {
  it('is false only for readers', () => {
    expect(canWrite({ ...household, role: 'editor' })).toBe(true)
    expect(canWrite({ ...household, role: 'reader' })).toBe(false)
  })
})

describe('moving a collection in the sidebar', () => {
  const list = (...orders: (string | null)[]): Collection[] =>
    orders.map((order, index) => ({ id: `c${index}`, name: `C${index}`, role: 'editor', personal: false, order }))
  const after = (listed: Collection[], from: number, to: number) => {
    const orders = ordersForMove(listed, from, to)
    const merged = listed.map((collection) => ({ ...collection, order: orders[collection.id] ?? collection.order }))
    // The server's rule: placed ones by key, then the unplaced in their old order.
    const sorted = [...merged].sort((a, b) =>
      a.order === null || b.order === null ? Number(a.order === null) - Number(b.order === null) : a.order < b.order ? -1 : 1,
    )
    return { ids: sorted.map((collection) => collection.id), written: Object.keys(orders).length }
  }

  it('writes one key when every other collection is already placed', () => {
    expect(after(list('A', 'B', 'C'), 2, 0)).toEqual({ ids: ['c2', 'c0', 'c1'], written: 1 })
    expect(after(list('A', 'B', 'C'), 0, 1)).toEqual({ ids: ['c1', 'c0', 'c2'], written: 1 })
  })

  it('places every collection when one of the others has never been placed', () => {
    expect(after(list(null, null, null), 0, 2)).toEqual({ ids: ['c1', 'c2', 'c0'], written: 3 })
    expect(after(list('A', null, null), 2, 1)).toEqual({ ids: ['c0', 'c2', 'c1'], written: 3 })
  })

  it('places every collection when two neighbours share a key', () => {
    expect(after(list('A', 'A', 'B'), 2, 1).ids).toEqual(['c0', 'c2', 'c1'])
  })

  it('writes nothing when the collection is dropped where it was', () => {
    expect(ordersForMove(list('A', 'B'), 1, 1)).toEqual({})
  })
})

describe('roles', () => {
  it('are editor and reader, and nothing else', () => {
    expect(Object.keys(ROLE_LABELS)).toEqual(['editor', 'reader'])
  })
})

describe('asking before someone leaves or is removed', () => {
  const ana = { userId: 'ana', name: 'Ana', role: 'editor' as const }
  const ben = { userId: 'ben', name: 'Ben', role: 'reader' as const }
  const cy = { userId: 'cy', name: 'Cy', role: 'reader' as const }

  it('names the person removed', () => {
    expect(removalQuestion(household, [ana, ben], ben, 'ana', 3)).toEqual({ question: 'Remove Ben from “Household”?', deletes: false })
  })

  it('asks a plain question when another editor stays, or a reader leaves', () => {
    expect(removalQuestion(household, [ana, { ...ben, role: 'editor' }], ana, 'ana', 3)).toEqual({ question: 'Leave “Household”?', deletes: false })
    expect(removalQuestion(household, [ana, ben], ben, 'ben', 3).deletes).toBe(false)
  })

  it('says how many documents deleting a collection takes', () => {
    expect(deletionQuestion(household, 2)).toBe('Delete “Household” and its 2 documents for everyone in it? This cannot be undone.')
  })

  it('tells the last editor that leaving deletes the collection and how much, for how many readers', () => {
    const { question, deletes } = removalQuestion(household, [ana, ben, cy], ana, 'ana', 4)
    expect(deletes).toBe(true)
    expect(question).toContain('deletes the collection and its 4 documents for everyone, including 2 readers')
    expect(removalQuestion(household, [ana, ben], ana, 'ana', 1).question).toContain('its 1 document for everyone, including 1 reader.')
    expect(removalQuestion(household, [ana], ana, 'ana', 0).question).toContain('its 0 documents for everyone, including 0 readers.')
  })
})

describe('grouping collections in the sidebar', () => {
  it('puts Private first, then what the account edits, then what it only reads, each in its own order', () => {
    const listed: Collection[] = [
      { id: 'p', name: 'Private', role: 'editor', personal: true, order: null },
      { id: 'r1', name: 'Club', role: 'reader', personal: false, order: 'a0' },
      { id: 'e1', name: 'Home', role: 'editor', personal: false, order: 'a1' },
      { id: 'r2', name: 'School', role: 'reader', personal: false, order: 'a2' },
      { id: 'e2', name: 'Work', role: 'editor', personal: false, order: null },
    ]
    const groups = groupCollections(listed)
    expect(groups.personal.map((each) => each.id)).toEqual(['p'])
    expect(groups.editing.map((each) => each.id)).toEqual(['e1', 'e2'])
    expect(groups.reading.map((each) => each.id)).toEqual(['r1', 'r2'])
  })
})

describe('an invitation', () => {
  it('says who invited the person, to do what, in which collection', () => {
    expect(invitationText({ name: 'Home', role: 'editor', invitedBy: ['Ana'] })).toBe('Ana invited you to edit “Home”.')
    expect(invitationText({ name: 'Home', role: 'editor', invitedBy: ['Ana', 'Ben'] })).toBe('Ana and Ben invited you to edit “Home”.')
    expect(invitationText({ name: 'Home', role: 'reader', invitedBy: ['Ana', 'Ben', 'Cy'] })).toBe('Ana, Ben and Cy invited you to read “Home”.')
  })

  it('names nobody when nobody is recorded as inviting', () => {
    expect(invitationText({ name: 'Home', role: 'reader', invitedBy: [] })).toBe('You are invited to read “Home”.')
  })

  it('shows as waiting in the people table, whether or not the address has an account', () => {
    expect(waitingInvite({ hasAccount: false })).toBe('Invited, no account yet')
    expect(waitingInvite({ hasAccount: true })).toBe('Invited, not joined yet')
  })

  it('tells the editor who invited what happens next', () => {
    expect(invitedNotice({ email: 'ben@example.com', hasAccount: true })).toBe('ben@example.com is invited. They get access once they join.')
    expect(invitedNotice({ email: 'cy@example.com', hasAccount: false })).toBe(
      'cy@example.com has no account yet. They can join once they sign up with that address.',
    )
  })
})
