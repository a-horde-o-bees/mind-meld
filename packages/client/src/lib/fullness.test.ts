import { describe, expect, it } from 'vitest'
import { DOCUMENT_FULL } from '@mind-meld/document/collab/fullness'
import { addable, fullnessAnnouncement, fullnessShown, onlyRemoves, percentOf, refusalOf, refusing, ROOM, roomOf, worthMeasuring } from './fullness'
import { Refused } from './saving'

const MB = 1024 * 1024
const LIMIT = 10 * MB
const at = (share: number) => ({ bytes: Math.round(LIMIT * share), limit: LIMIT, full: Math.round(LIMIT * share) >= LIMIT })
const COLLECTION_FULL = 'Household stores all it may: 100 MB.'
const household = { id: 'c1', name: 'Household' }

describe('how much room a document has', () => {
  it('is plenty below 80% of its limit, and where a bound already shows it short of that', () => {
    expect(roomOf(at(0.79), undefined)).toEqual(ROOM)
    expect(roomOf(null, undefined)).toEqual(ROOM)
  })

  it('is filling from 80% of its limit', () => {
    expect(roomOf(at(0.8), undefined)).toEqual({ kind: 'filling', bytes: at(0.8).bytes, limit: LIMIT })
    expect(roomOf(at(0.999), undefined).kind).toBe('filling')
  })

  it('is full at its limit and past it', () => {
    expect(roomOf(at(1), undefined)).toEqual({ kind: 'document-full', bytes: LIMIT, limit: LIMIT })
    expect(roomOf(at(1.1), undefined).kind).toBe('document-full')
  })

  it('reads its collection full, in the room’s words, however much room it has itself', () => {
    expect(roomOf(null, COLLECTION_FULL)).toEqual({ kind: 'collection-full', message: COLLECTION_FULL })
    expect(roomOf(at(0.9), COLLECTION_FULL)).toEqual({ kind: 'collection-full', message: COLLECTION_FULL })
  })

  it('reads as full itself when both are full: freeing storage would not help it', () => {
    expect(roomOf(at(1), COLLECTION_FULL).kind).toBe('document-full')
  })

  it('refuses additions, in the channel’s words, only while full', () => {
    expect(refusing(ROOM)).toBeNull()
    expect(refusing(roomOf(at(0.9), undefined))).toBeNull()
    expect(refusing(roomOf(at(1), undefined))).toBe(DOCUMENT_FULL)
    expect(refusing(roomOf(null, COLLECTION_FULL))).toBe(COLLECTION_FULL)
  })

  it('is said in whole percent, never 100 before it is full', () => {
    expect(percentOf(at(0.825).bytes, LIMIT)).toBe(82)
    expect(percentOf(LIMIT - 1, LIMIT)).toBe(99)
  })
})

describe('what a document says of its room', () => {
  it('says nothing while it has plenty', () => {
    expect(fullnessShown(ROOM, false, household)).toBeNull()
  })

  it('warns from 80% with how full it is and how much is left, and offers no storage to free, which would not shrink it', () => {
    const shown = fullnessShown(roomOf(at(0.825), undefined), false, household)!
    expect(shown.label).toBe('82% full')
    expect(shown.tone).toBe('filling')
    expect(shown.why.join(' ')).toContain('holds 8.2 MB of the 10 MB one document can hold: 1.7 MB is left')
    expect(shown.why.join(' ')).toMatch(/only removing is possible/)
    expect(shown.why.join(' ')).toMatch(/Removing records, fields, tables, blocks or text makes room\. Freeing the collection’s storage does not/)
    expect(shown.storage).toBeNull()
  })

  it('says Document full at its limit: only removing, no room left, and nothing to free elsewhere', () => {
    const shown = fullnessShown(roomOf(at(1), undefined), false, household)!
    expect(shown).toMatchObject({ tone: 'full', label: 'Document full', storage: null })
    expect(shown.why.join(' ')).toContain('no room is left')
    expect(shown.why.join(' ')).toContain('only removing is possible')
  })

  it('says Collection full in the room’s words, with the way to its storage screen', () => {
    const shown = fullnessShown(roomOf(null, COLLECTION_FULL), false, household)!
    expect(shown).toMatchObject({ tone: 'full', label: 'Collection full', storage: { href: '#/storage/c1', label: 'Free storage in Household' } })
    expect(shown.why[0]).toBe(COLLECTION_FULL)
  })

  it('says nothing to a reader, who adds nothing', () => {
    expect(fullnessShown(roomOf(at(1), COLLECTION_FULL), true, household)).toBeNull()
    expect(fullnessShown(roomOf(at(0.9), undefined), true, household)).toBeNull()
  })

  it('announces the level it reached, and nothing once it has plenty', () => {
    expect(fullnessAnnouncement(fullnessShown(roomOf(at(1), undefined), false, household))).toMatch(/^Document full\. .*only removing is possible/)
    expect(fullnessAnnouncement(null)).toBe('')
  })
})

describe('a refused change as the app says it', () => {
  it('carries the way to free the collection only when the collection is why', () => {
    expect(refusalOf(COLLECTION_FULL, { message: COLLECTION_FULL, collectionId: 'c1' })).toEqual(new Refused(COLLECTION_FULL, 'c1'))
    expect(refusalOf(DOCUMENT_FULL, { message: COLLECTION_FULL, collectionId: 'c1' })).toEqual(new Refused(DOCUMENT_FULL, null))
    expect(refusalOf(DOCUMENT_FULL, null).collectionId).toBeNull()
  })

  it('leaves a control that adds unavailable, saying why, while full', () => {
    expect(addable(null, 'Add a field')).toEqual({ disabled: false, title: 'Add a field' })
    expect(addable(DOCUMENT_FULL, 'Add a field')).toEqual({ disabled: true, title: DOCUMENT_FULL })
  })
})

describe('when a document is encoded again to say how full it is', () => {
  const known = at(0.85).bytes

  it('not while what changed cannot have moved it a level or a whole percent', () => {
    expect(worthMeasuring(known, known + 30 * 1000, 0, LIMIT)).toBe(false)
    expect(worthMeasuring(known, known, 1000, LIMIT)).toBe(false)
  })

  it('once what was added may have moved it a whole percent or past a level', () => {
    expect(worthMeasuring(known, known + Math.ceil(LIMIT / 100), 0, LIMIT)).toBe(true)
    expect(worthMeasuring(LIMIT - 10, LIMIT, 0, LIMIT)).toBe(true)
  })

  it('once what was removed may have moved it a whole percent or under a level, counted at half', () => {
    expect(worthMeasuring(known, known, Math.ceil(LIMIT / 100), LIMIT)).toBe(true)
    expect(worthMeasuring(LIMIT + 10, LIMIT + 10, 4, LIMIT)).toBe(false)
    expect(worthMeasuring(LIMIT + 10, LIMIT + 10, 6, LIMIT)).toBe(true)
  })

  it('when something else measured it since, which costs nothing to read', () => {
    expect(worthMeasuring(known, known - 1, 0, LIMIT)).toBe(true)
  })
})

describe('typing into a box while its document has no room', () => {
  it('takes text taken out of one stretch, and nothing put in', () => {
    expect(onlyRemoves('hello world', 'hello')).toBe(true)
    expect(onlyRemoves('hello world', 'hello d')).toBe(true)
    expect(onlyRemoves('hello world', '')).toBe(true)
    expect(onlyRemoves('hello', 'hello')).toBe(true)
    expect(onlyRemoves('hello', 'hello!')).toBe(false)
    expect(onlyRemoves('hello world', 'help')).toBe(false)
    expect(onlyRemoves('hello', 'jello')).toBe(false)
  })
})
