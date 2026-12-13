import { describe, expect, it } from 'vitest'
import type { CollectionHistoryEntry, CollectionHistoryDifference } from '@mind-meld/core/collab/collection-history'
import { itemOf, NO_HISTORY_READ, withPage } from './collection-history'

const NAMES = { ana: 'Ana', ben: 'Ben', cal: 'Cal' }
const at = Date.UTC(2026, 11, 13, 10)
const contents = (differences: CollectionHistoryDifference[], writers = ['ana'], from = at): CollectionHistoryEntry => ({ kind: 'contents', version: 1, from, at, writers, differences })
const rows = (entry: CollectionHistoryEntry, names: Record<string, string> = NAMES) => itemOf(entry, names).rows
const top = { folder: null, title: null }
const trips = { folder: 'f1', title: 'Trips' }

describe('a change to a collection’s contents, as its history words it', () => {
  it('shows each kind of thing before beside after, an added thing as nothing before and a deleted one as nothing after', () => {
    const base = { thing: 'document', id: 'd1', name: 'Plan' } as const
    expect(rows(contents([{ ...base, change: 'added', after: { name: 'Plan', icon: '🗂️', place: top } }]))).toEqual([{ what: 'Added document “Plan”', before: null, after: '🗂️ Plan · in Top of the collection' }])
    expect(rows(contents([{ ...base, change: 'deleted', before: { name: 'Plan', icon: '🗂️', place: trips } }]))).toEqual([{ what: 'Deleted document “Plan”', before: '🗂️ Plan · in Trips', after: null }])
    expect(rows(contents([{ ...base, change: 'renamed', before: 'Plan', after: 'Packing' }]))).toEqual([{ what: 'Renamed document', before: 'Plan', after: 'Packing' }])
    expect(rows(contents([{ ...base, change: 'icon', before: '🗂️', after: '🧳' }]))).toEqual([{ what: 'Changed the icon of document “Plan”', before: '🗂️', after: '🧳' }])
    expect(rows(contents([{ ...base, change: 'moved', before: top, after: trips }]))).toEqual([{ what: 'Moved document “Plan”', before: 'Top of the collection', after: 'Trips' }])
    expect(rows(contents([{ thing: 'block', id: 'b1', name: 'Board', change: 'saved_over', before: 'Board', after: 'Board' }]))).toEqual([{ what: 'Saved over custom block “Board”', before: 'Board, as saved before', after: 'Board, as saved now' }])
  })

  it('says in words between what a thing was moved among its siblings, never as order keys', () => {
    const reordered = (between: [string | null, string | null]) => rows(contents([{ thing: 'folder', id: 'f2', name: 'Work', change: 'reordered', place: top, between }]))[0]!
    expect(reordered(['Trips', 'Bills'])).toEqual({ what: 'Moved folder “Work” within Top of the collection', before: null, after: null, note: 'Now between “Trips” and “Bills”' })
    expect(reordered([null, 'Bills']).note).toBe('Now first, before “Bills”')
    expect(reordered(['Trips', null]).note).toBe('Now last, after “Trips”')
  })

  it('shows a conflict kept with each candidate’s writer, and its settling with whose was kept', () => {
    const candidates = [{ value: 'Packing', by: 'ana' }, { value: 'Luggage', by: 'ben' }]
    expect(itemOf(contents([{ thing: 'document', id: 'd1', name: 'Packing', change: 'conflict_kept', part: 'name', candidates }], ['system']), NAMES)).toMatchObject({
      who: 'Mind Meld',
      rows: [{ what: 'Kept a conflict over the name of document “Packing”', candidates: [{ value: 'Packing', who: 'Ana' }, { value: 'Luggage', who: 'Ben' }] }],
    })
    expect(rows(contents([{ thing: 'document', id: 'd1', name: 'Luggage', change: 'conflict_settled', part: 'name', kept: { value: 'Luggage', by: 'ben' }, candidates }], ['cal']))).toEqual([
      { what: 'Settled the conflict over the name of document “Luggage”', before: null, after: 'Luggage', note: 'Kept Ben’s', candidates: [{ value: 'Packing', who: 'Ana' }, { value: 'Luggage', who: 'Ben', kept: true }] },
    ])
  })

  it('words a conflict on a custom block’s name or on what it holds by that part', () => {
    const candidates = [{ value: 'Another version', by: 'ana' }, { value: 'Another version', by: 'ben' }]
    expect(rows(contents([{ thing: 'block', id: 'b1', name: 'Board', change: 'conflict_kept', part: 'block', candidates }]))[0]!.what).toBe('Kept a conflict over the contents of custom block “Board”')
    expect(rows(contents([{ thing: 'block', id: 'b1', name: 'Board', change: 'conflict_kept', part: 'name', candidates }]))[0]!.what).toBe('Kept a conflict over the name of custom block “Board”')
  })

  it('names a day folded into one entry by everyone who made it, from when the day’s changes began', () => {
    const item = itemOf(contents([{ thing: 'folder', id: 'f1', name: 'Kept', change: 'added', after: { name: 'Kept', place: top } }], ['ana', 'agent:ben', 'gone'], at - 5 * 60 * 60 * 1000), NAMES)
    expect(item).toMatchObject({ who: 'Ana, Agent of Ben, Deleted account', from: at - 5 * 60 * 60 * 1000 })
  })
})

describe('a change made online, as a collection’s history words it', () => {
  const online = (change: object, writer = 'ana'): CollectionHistoryEntry => ({ kind: 'online', id: 1, at, writer, ...change }) as CollectionHistoryEntry

  it('shows a rename, the days kept and a role before beside after', () => {
    expect(rows(online({ op: 'rename_collection', was: 'Household', name: 'Home' }))).toEqual([{ what: 'Renamed the collection', before: 'Household', after: 'Home' }])
    expect(rows(online({ op: 'keep_history', was: 365, days: 30 }))).toEqual([{ what: 'Changed how long history is kept', before: '365 days', after: '30 days' }])
    expect(rows(online({ op: 'change_role', member: 'cal', was: 'reader', role: 'editor' }))).toEqual([{ what: 'Changed the role of Cal', before: 'Reader', after: 'Editor' }])
  })

  it('names someone invited by the address only where the read gave it, as someone invited until they join, then by name', () => {
    expect(rows(online({ op: 'invite', invited: { invite: 'i1', email: 'dana@example.com' }, role: 'reader' }))[0]!.after).toBe('dana@example.com · Reader')
    expect(rows(online({ op: 'invite', invited: { invite: 'i1' }, role: 'reader' }))[0]).toEqual({ what: 'Invited someone', before: null, after: 'Someone invited · Reader' })
    expect(rows(online({ op: 'join', invited: { member: 'cal' }, role: 'reader' }, 'cal'))[0]!.what).toBe('Cal joined')
  })

  it('tells leaving from being removed, and says a member gone with their account as a deleted account', () => {
    expect(rows(online({ op: 'remove_member', member: 'ben', role: 'editor' }, 'ben'))[0]!.what).toBe('Ben left')
    expect(rows(online({ op: 'remove_member', member: 'gone', role: 'editor' }))[0]!.what).toBe('Removed Deleted account')
  })

  it('names what a move took by what it was called here, and the other collection only where the read named it', () => {
    expect(rows(online({ op: 'move_document_to', documents: ['d1'], folders: [], to: { id: 'c2' }, titles: { d1: 'Plan' } }))).toEqual([{ what: 'Moved 1 document to another collection', before: '“Plan”', after: 'In another collection' }])
    expect(rows(online({ op: 'move_folder_to', documents: ['d1', 'd2'], folders: ['f1'], from: { id: 'c2', name: 'Garden' } }))[0]!.what).toBe('Moved 1 folder and 2 documents here from “Garden”')
  })
})

describe('the history read so far', () => {
  it('runs on with each page, keeping every name learned and the next page’s cursor only while there is one', () => {
    const first = withPage(NO_HISTORY_READ, { entries: [{ kind: 'online', id: 2, at, writer: 'ana', op: 'make_collection' }], names: { ana: 'Ana' }, next: 'x' })
    const second = withPage(first, { entries: [{ kind: 'online', id: 1, at, writer: 'ben', op: 'make_collection' }], names: { ben: 'Ben' } })
    expect(second).toEqual({ entries: [...first.entries, { kind: 'online', id: 1, at, writer: 'ben', op: 'make_collection' }], names: { ana: 'Ana', ben: 'Ben' } })
  })
})
