import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { ANNOUNCE_EVERY_MS, SILENT_AFTER_MS, frame, keepPresence } from './presence-keeper'

/** Undo `frame`, as the room and the other clients do on receipt. */
function unframe(message: Uint8Array): Uint8Array {
  expect(message[0]).toBe(1)
  let at = 1
  let length = 0
  let shift = 0
  for (;;) {
    const byte = message[at++]!
    length |= (byte & 0x7f) << shift
    if (byte < 0x80) break
    shift += 7
  }
  expect(message.length - at).toBe(length)
  return message.subarray(at)
}

function client(name: string) {
  const awareness = new Awareness(new Y.Doc())
  // The provider turns off the protocol's own timer, so nothing but the keeper renews or expires a state.
  clearInterval((awareness as unknown as { _checkInterval: ReturnType<typeof setInterval> })._checkInterval)
  awareness.setLocalState({ user: { id: name } })
  const sent: Uint8Array[] = []
  const stop = keepPresence(awareness, (message) => sent.push(message))
  return { awareness, sent, stop }
}

const names = (awareness: Awareness) =>
  [...awareness.getStates().values()].map((state) => (state as { user: { id: string } }).user.id).sort()

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('keeping presence without the server', () => {
  it('frames an update of any length the way the sync protocol reads it', () => {
    for (const size of [0, 5, 127, 128, 20_000]) {
      const update = new Uint8Array(size).fill(7)
      expect(unframe(frame(update))).toEqual(update)
    }
  })

  it('says it is here again when someone appears, so a newcomer sees who was already present', () => {
    const ana = client('ana')
    const ben = client('ben')
    applyAwarenessUpdate(ana.awareness, encodeAwarenessUpdate(ben.awareness, [ben.awareness.clientID]), 'remote')
    expect(ana.sent).toHaveLength(1)
    applyAwarenessUpdate(ben.awareness, unframe(ana.sent[0]!), 'remote')
    expect(names(ben.awareness)).toEqual(['ana', 'ben'])
    ana.stop()
    ben.stop()
  })

  it('keeps someone listed for as long as they keep announcing', () => {
    const ana = client('ana')
    const ben = client('ben')
    applyAwarenessUpdate(ana.awareness, encodeAwarenessUpdate(ben.awareness, [ben.awareness.clientID]), 'remote')
    let dropped = 0
    ana.awareness.on('change', ({ removed }: { removed: number[] }) => {
      dropped += removed.length
    })
    for (let elapsed = 0; elapsed < SILENT_AFTER_MS * 3; elapsed += ANNOUNCE_EVERY_MS) {
      vi.advanceTimersByTime(ANNOUNCE_EVERY_MS)
      applyAwarenessUpdate(ana.awareness, unframe(ben.sent.at(-1)!), 'remote')
    }
    expect(names(ana.awareness)).toEqual(['ana', 'ben'])
    expect(dropped).toBe(0)
    ana.stop()
    ben.stop()
  })

  it('forgets someone it has not heard from, and never itself', () => {
    const ana = client('ana')
    const ben = client('ben')
    applyAwarenessUpdate(ana.awareness, encodeAwarenessUpdate(ben.awareness, [ben.awareness.clientID]), 'remote')
    vi.advanceTimersByTime(SILENT_AFTER_MS - ANNOUNCE_EVERY_MS)
    expect(names(ana.awareness)).toEqual(['ana', 'ben'])
    vi.advanceTimersByTime(ANNOUNCE_EVERY_MS)
    expect(names(ana.awareness)).toEqual(['ana'])
    ana.stop()
    ben.stop()
  })

  it('stops when the document is closed', () => {
    const ana = client('ana')
    ana.stop()
    vi.advanceTimersByTime(ANNOUNCE_EVERY_MS * 2)
    expect(ana.sent).toHaveLength(0)
  })
})
