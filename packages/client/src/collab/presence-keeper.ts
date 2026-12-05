import { encodeAwarenessUpdate, removeAwarenessStates, type Awareness } from 'y-protocols/awareness'

export const ANNOUNCE_EVERY_MS = 30_000
export const SILENT_AFTER_MS = 90_000

const AWARENESS_MESSAGE = 1

/** The sync protocol's framing for an awareness update: message type, length, bytes. */
export function frame(update: Uint8Array): Uint8Array {
  const head = [AWARENESS_MESSAGE]
  let length = update.length
  while (length > 0x7f) {
    head.push(0x80 | (length & 0x7f))
    length >>>= 7
  }
  head.push(length)
  const message = new Uint8Array(head.length + update.length)
  message.set(head)
  message.set(update, head.length)
  return message
}

/**
 * Keep the list of who is here correct without the server's help. The room
 * sleeps between messages and wakes with no memory of who is present, so it
 * cannot tell a newcomer who is already here or notice someone going quiet.
 * Each client says it is here again whenever someone appears and on a timer,
 * and forgets anyone it has not heard from.
 */
export function keepPresence(awareness: Awareness, send: (message: Uint8Array) => void): () => void {
  const announce = () => {
    const state = awareness.getLocalState()
    if (state === null) return
    // Setting the same state raises its clock; a repeat of a clock already
    // seen would be ignored and would not count as hearing from this client.
    awareness.setLocalState(state)
    send(frame(encodeAwarenessUpdate(awareness, [awareness.clientID])))
  }

  const onChange = ({ added }: { added: number[] }, origin: unknown) => {
    if (origin !== 'local' && added.some((id) => id !== awareness.clientID)) announce()
  }
  awareness.on('change', onChange)

  const timer = setInterval(() => {
    announce()
    const now = Date.now()
    const silent = [...awareness.meta]
      .filter(([id, meta]) => id !== awareness.clientID && awareness.getStates().has(id) && now - meta.lastUpdated >= SILENT_AFTER_MS)
      .map(([id]) => id)
    if (silent.length > 0) removeAwarenessStates(awareness, silent, 'timeout')
  }, ANNOUNCE_EVERY_MS)

  return () => {
    clearInterval(timer)
    awareness.off('change', onChange)
  }
}
