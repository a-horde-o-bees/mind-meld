import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { createOutbox, readCopies, SHARED, SOLO } from './outbox'

/** A document whose every change goes through an outbox, and the document its messages reach. */
function pair() {
  const local = new Y.Doc()
  const remote = new Y.Doc()
  const sent: Uint8Array[] = []
  const outbox = createOutbox((update) => {
    sent.push(update)
    Y.applyUpdate(remote, update)
  })
  local.on('update', (update: Uint8Array) => outbox.push(update))
  const type = (text: string) => local.getText('body').insert(local.getText('body').length, text)
  return { outbox, sent, type, received: () => remote.getText('body').toString() }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('a copy nobody else has open', () => {
  it('sends nothing while typing continues', () => {
    const { sent, type } = pair()
    for (let second = 0; second < 14; second += 1) {
      type('a')
      vi.advanceTimersByTime(1000)
    }
    expect(sent).toHaveLength(0)
  })

  it('sends everything typed as one message once typing pauses', () => {
    const { sent, type, received } = pair()
    type('one ')
    vi.advanceTimersByTime(1000)
    type('two ')
    type('three')
    vi.advanceTimersByTime(SOLO.pauseMs - 1)
    expect(sent).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(sent).toHaveLength(1)
    expect(received()).toBe('one two three')
  })

  it('waits for a 2 second pause, and no longer than 15 seconds', () => {
    expect(SOLO).toEqual({ pauseMs: 2_000, maxWaitMs: 15_000 })
  })

  it('sends every 15 seconds through typing that never pauses', () => {
    const { sent, type } = pair()
    for (let second = 0; second < 60; second += 1) {
      type('a')
      vi.advanceTimersByTime(1000)
    }
    expect(sent).toHaveLength(4)
  })

  it('sends at once when asked, as on leaving a field or the tab', () => {
    const { outbox, sent, type, received } = pair()
    type('unsent')
    outbox.flush()
    expect(received()).toBe('unsent')
    vi.advanceTimersByTime(SOLO.maxWaitMs)
    expect(sent).toHaveLength(1)
  })

  it('sends nothing when nothing changed', () => {
    const { outbox, sent } = pair()
    outbox.flush()
    vi.advanceTimersByTime(SOLO.maxWaitMs)
    expect(sent).toHaveLength(0)
  })
})

describe('a copy someone else has open too', () => {
  it('sends about once a second while typing continues', () => {
    const { outbox, sent, type } = pair()
    outbox.setShared(true)
    for (let tick = 0; tick < 50; tick += 1) {
      type('a')
      vi.advanceTimersByTime(200)
    }
    expect(sent).toHaveLength(10)
  })

  it('sends what was already waiting soon after the other copy opens', () => {
    const { outbox, type, received } = pair()
    type('waiting')
    vi.advanceTimersByTime(500)
    outbox.setShared(true)
    vi.advanceTimersByTime(SHARED.maxWaitMs - 500)
    expect(received()).toBe('waiting')
  })

  it('gears back down when the other copy closes', () => {
    const { outbox, sent, type } = pair()
    outbox.setShared(true)
    outbox.setShared(false)
    type('a')
    vi.advanceTimersByTime(SOLO.pauseMs - 1)
    expect(sent).toHaveLength(0)
  })
})

describe('a dropped connection', () => {
  it('forgets what was waiting, since reconnecting sends all the server lacks', () => {
    const { outbox, sent, type } = pair()
    type('a')
    outbox.drop()
    vi.advanceTimersByTime(SOLO.maxWaitMs)
    expect(sent).toHaveLength(0)
  })
})

describe('the count of open copies', () => {
  it('is read from the message the server sends', () => {
    expect(readCopies('copies:1')).toBe(1)
    expect(readCopies('copies:12')).toBe(12)
  })

  it('is absent from any other message', () => {
    expect(readCopies('hello')).toBeNull()
    expect(readCopies('copies:many')).toBeNull()
  })
})
