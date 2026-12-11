import { describe, expect, it } from 'vitest'
import { createTeller, readSeen, readSeenMessage, sameSeen, seenMessage } from './seen'

describe('what a device says it has on screen', () => {
  it('names a block, a record or both, and what a block of many is narrowed to', () => {
    expect(readSeen({ block: 'tasks' })).toEqual({ block: 'tasks' })
    expect(readSeen({ record: 'r1' })).toEqual({ record: 'r1' })
    expect(readSeen({ block: 'orders', record: 'r1', where: { who: 'Sam', at: 'r2', done: null } })).toEqual({ block: 'orders', record: 'r1', where: { at: 'r2', done: null, who: 'Sam' } })
  })

  it('is nothing when it names neither a block nor a record', () => {
    for (const raw of [null, 'tasks', [], {}, { block: '' }, { block: 7 }, { where: { who: 'Sam' } }]) expect(readSeen(raw)).toBeNull()
  })

  it('drops what it cannot read of what it is narrowed to', () => {
    expect(readSeen({ block: 'orders', where: { who: 'Sam', deep: { a: 1 }, list: [1] } })).toEqual({ block: 'orders', where: { who: 'Sam' } })
    expect(readSeen({ block: 'orders', where: 'Sam' })).toEqual({ block: 'orders' })
  })

  it('loses what it is narrowed to before anything else when it is too long to keep, and is nothing when still too long', () => {
    expect(readSeen({ block: 'orders', record: 'r1', where: { who: 'x'.repeat(500) } })).toEqual({ block: 'orders', record: 'r1' })
    expect(readSeen({ block: 'x'.repeat(500) })).toBeNull()
  })

  it('is the same however its narrowing was written down', () => {
    expect(sameSeen(readSeen({ block: 'b', where: { a: 1, b: 2 } }), readSeen({ where: { b: 2, a: 1 }, block: 'b' }))).toBe(true)
    expect(sameSeen(readSeen({ block: 'b' }), readSeen({ block: 'b', record: 'r' }))).toBe(false)
    expect(sameSeen(null, undefined)).toBe(true)
  })

  it('travels as a message of its own kind', () => {
    expect(readSeenMessage(seenMessage({ block: 'tasks', record: 'r1' }))).toEqual({ block: 'tasks', record: 'r1' })
    expect(readSeenMessage(seenMessage(null))).toBeNull()
    expect(readSeenMessage('seen:{not json')).toBeNull()
    expect(readSeenMessage('copies:2')).toBeUndefined()
  })
})

describe('telling a room what is on screen', () => {
  const linked = () => {
    const sent: string[] = []
    const state = { ready: true }
    const teller = createTeller({ ready: () => state.ready, flush: () => sent.push('waiting changes'), send: (message) => sent.push(message) })
    return { sent, state, teller }
  }

  it('sends nothing for moving around, and tells the room before the first change made somewhere new', () => {
    const { sent, teller } = linked()
    teller.show({ block: 'a' })
    teller.show({ block: 'b' })
    expect(sent).toEqual([])
    teller.beforeChange()
    // What was waiting was changed where the room last heard, so it goes first.
    expect(sent).toEqual(['waiting changes', seenMessage({ block: 'b' })])
    teller.beforeChange()
    teller.show({ block: 'b' })
    teller.beforeChange()
    expect(sent).toHaveLength(2)
  })

  it('says when nothing of the document is on screen any more', () => {
    const { sent, teller } = linked()
    teller.beforeChange()
    expect(sent).toEqual([])
    teller.show({ block: 'a' })
    teller.beforeChange()
    teller.show(null)
    teller.beforeChange()
    expect(sent.at(-1)).toBe(seenMessage(null))
  })

  it('tells nothing while the room cannot hear or is still catching up, and tells a new connection afresh', () => {
    const { sent, state, teller } = linked()
    teller.show({ block: 'a' })
    teller.beforeChange()
    state.ready = false
    teller.forget()
    // Written while away: it reaches the room by catching up, before anything is told.
    teller.beforeChange()
    expect(sent).toHaveLength(2)
    state.ready = true
    teller.beforeChange()
    expect(sent.slice(2)).toEqual(['waiting changes', seenMessage({ block: 'a' })])
  })
})
