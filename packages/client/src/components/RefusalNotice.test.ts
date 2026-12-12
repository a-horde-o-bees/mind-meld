import { describe, expect, it, vi } from 'vitest'
import { DOCUMENT_FULL } from '@mind-meld/document/collab/fullness'
import { NoRoom, OperationError } from '@mind-meld/document/collab/operations'
import type { RoomWatch } from '../collab/fullness'
import { ROOM, type Room } from '../lib/fullness'
import { Refused } from '../lib/saving'
import { sayRefusedChanges, typingIn } from './RefusalNotice'

const COLLECTION_FULL = 'Household stores all it may.'

/** A page's error events, as a change thrown from a control and not caught raises them. */
function page() {
  const target = new EventTarget()
  const raise = (type: 'error' | 'unhandledrejection', thrown: unknown) => {
    const event = Object.assign(new Event(type, { cancelable: true }), type === 'error' ? { error: thrown } : { reason: thrown })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  return { target, raise }
}

describe('a change refused for want of room', () => {
  it('is said by the app’s notice in the channel’s words, from a control or from a promise, and kept out of the console', () => {
    const { target, raise } = page()
    const shown: Refused[] = []
    const refusalFor = (reason: string) => new Refused(reason, reason === COLLECTION_FULL ? 'c1' : null)
    sayRefusedChanges(target as unknown as Window, refusalFor, (refused) => shown.push(refused))
    expect(raise('error', new NoRoom(DOCUMENT_FULL))).toBe(true)
    expect(raise('unhandledrejection', new NoRoom(COLLECTION_FULL))).toBe(true)
    expect(shown).toEqual([new Refused(DOCUMENT_FULL, null), new Refused(COLLECTION_FULL, 'c1')])
  })

  it('leaves every other error as it was', () => {
    const { target, raise } = page()
    const shown = vi.fn()
    sayRefusedChanges(target as unknown as Window, (reason) => new Refused(reason, null), shown)
    expect(raise('error', new OperationError('not a refusal for room'))).toBe(false)
    expect(raise('unhandledrejection', new Error('broken'))).toBe(false)
    expect(shown).not.toHaveBeenCalled()
  })
})

/** A watch on a document with the room given, telling of a refusal as a watch does: once until it has room again. */
function watching(room: Room): RoomWatch {
  let told = false
  return {
    current: () => room,
    subscribe: () => () => {},
    firstRefusal: () => !told && (told = true),
    refusal: (reason) => new Refused(reason, null),
  }
}

describe('typing into a value while the document has no room', () => {
  it('takes anything while there is room, and with no document to watch', () => {
    const shown = vi.fn()
    expect(typingIn(watching(ROOM), shown).takes('a', 'ab')).toBe(true)
    expect(typingIn(null, shown).takes('a', 'ab')).toBe(true)
    expect(shown).not.toHaveBeenCalled()
  })

  it('takes text taken out, and refuses text put in, saying so once', () => {
    const shown = vi.fn()
    const typing = typingIn(watching({ kind: 'document-full', bytes: 1, limit: 1 }), shown)
    expect(typing.takes('hello', 'hell')).toBe(true)
    expect(typing.takes('hello', 'hello!')).toBe(false)
    expect(typing.takes('hello', 'hello?')).toBe(false)
    expect(shown).toHaveBeenCalledTimes(1)
    expect(shown).toHaveBeenCalledWith(new Refused(DOCUMENT_FULL, null))
  })
})
