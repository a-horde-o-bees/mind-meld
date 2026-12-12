import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSavingState, indicatorOf, lookAgain, LOOK_AGAIN_MESSAGE, onReturn, readSavingMessage, SAVING, savingAnnouncement, type Saving } from './saving'

const household = { id: 'c1', name: 'Household' }
const collectionFull: Saving = { taking: false, reason: 'collection', message: 'This document is not taking changes: its collection stores more than 100 MB.' }
const documentFull: Saving = { taking: false, reason: 'document', message: 'This document is not taking changes: it holds more than 10 MB.' }
const overshot: Saving = { taking: false, reason: 'change', message: 'A change made here would take this document far past 10 MB.' }
const said = (saving: Saving) => `saving:${JSON.stringify(saving)}`

describe('what a room says of saving', () => {
  it('reads that it takes changes, and why it does not', () => {
    expect(readSavingMessage(said(SAVING))).toEqual(SAVING)
    expect(readSavingMessage(said(collectionFull))).toEqual(collectionFull)
    expect(readSavingMessage(said(documentFull))).toEqual(documentFull)
    expect(readSavingMessage(said(overshot))).toEqual(overshot)
  })

  it('takes no other message for one, nor one it cannot read', () => {
    for (const message of ['copies:2', 'collections', 'saving:{', 'saving:{"taking":false,"reason":"other","message":"x"}']) {
      expect(readSavingMessage(message)).toBeNull()
    }
  })
})

describe('where a document says how it stands', () => {
  it('stands Live while the room takes changes', () => {
    expect(indicatorOf('connected', SAVING, false, household)).toMatchObject({ tone: 'connected', label: 'Live', notSaving: null })
  })

  it('stands Not saving for a full collection, naming the collection and linking to its storage screen', () => {
    expect(indicatorOf('connected', collectionFull, false, household)).toMatchObject({
      tone: 'not-saving',
      label: 'Not saving',
      notSaving: { message: collectionFull.message, storage: { href: '#/storage/c1', label: 'Free storage in Household' } },
    })
  })

  it('stands Not saving for a document over what one may hold, offering no storage to free, which would not shrink it', () => {
    expect(indicatorOf('connected', documentFull, false, household)).toMatchObject({ tone: 'not-saving', notSaving: { message: documentFull.message, storage: null } })
  })

  it('never tells a reader it is not saving', () => {
    expect(indicatorOf('connected', collectionFull, true, household)).toMatchObject({ label: 'Live', notSaving: null })
  })

  it('says Connecting or Offline while there is no room to hear from', () => {
    expect(indicatorOf('connecting', collectionFull, false, household)).toMatchObject({ label: 'Connecting', notSaving: null })
    expect(indicatorOf('offline', collectionFull, false, household)).toMatchObject({ label: 'Offline', notSaving: null })
  })

  it('announces that it stopped saving and why, that it saves again, and nothing while it always has', () => {
    const notSaving = indicatorOf('connected', collectionFull, false, household)
    const live = indicatorOf('connected', SAVING, false, household)
    expect(savingAnnouncement(notSaving, false)).toContain(collectionFull.message)
    expect(savingAnnouncement(live, true)).toBe('Live. Changes are saving again.')
    expect(savingAnnouncement(live, false)).toBe('')
  })
})

describe('a copy’s word from its room on saving', () => {
  it('keeps why its collection is full through losing the connection, until the room says it takes changes', () => {
    const state = createSavingState()
    expect(state.collectionFull()).toBeUndefined()
    state.hear(said(collectionFull))
    state.forget()
    expect(state.collectionFull()).toBe(collectionFull.message)
    state.hear(said(documentFull))
    state.hear(said(overshot))
    expect(state.collectionFull()).toBe(collectionFull.message)
    state.hear(said(SAVING))
    expect(state.collectionFull()).toBeUndefined()
  })

  it('follows what the room says, back to saving without a reload, and forgets it when the connection goes', () => {
    const state = createSavingState()
    const heard = vi.fn()
    state.subscribe(heard)
    expect(state.current()).toEqual(SAVING)
    state.hear(said(collectionFull))
    expect(state.current()).toEqual(collectionFull)
    state.hear('copies:2')
    expect(state.current()).toEqual(collectionFull)
    state.hear(said(SAVING))
    expect(state.current()).toEqual(SAVING)
    state.hear(said(documentFull))
    state.forget()
    expect(state.current()).toEqual(SAVING)
    expect(heard).toHaveBeenCalledTimes(4)
  })
})

describe('asking the room to look again', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('asks each time the tab comes back into view, never on a timer, and stops when told to', () => {
    vi.useFakeTimers()
    const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' as DocumentVisibilityState })
    const ask = vi.fn()
    const stop = onReturn(page as unknown as Document, ask)
    expect(vi.getTimerCount()).toBe(0)

    page.dispatchEvent(new Event('visibilitychange'))
    expect(ask).not.toHaveBeenCalled()
    page.visibilityState = 'visible'
    page.dispatchEvent(new Event('visibilitychange'))
    expect(ask).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(24 * 60 * 60 * 1000)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    stop()
    page.dispatchEvent(new Event('visibilitychange'))
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('asks only the rooms that take none of their copy’s changes, so a saving room is not woken', () => {
    const sent = { saving: vi.fn(), full: vi.fn() }
    lookAgain([
      { saving: SAVING, send: sent.saving },
      { saving: collectionFull, send: sent.full },
    ])
    expect(sent.saving).not.toHaveBeenCalled()
    expect(sent.full).toHaveBeenCalledWith(LOOK_AGAIN_MESSAGE)
  })
})
