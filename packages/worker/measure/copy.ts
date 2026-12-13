// A copy of a document open on a room over a real socket, speaking the sync protocol as a browser's provider does.
import * as Y from 'yjs'
import { syncMessage, readSync, STEP_1, STEP_2, UPDATE } from '../test/room-harness'
import { openSocket } from './workerd'

export interface Copy {
  doc: Y.Doc
  /** Ask the room for everything, as a copy holding nothing does; settles with the reply's bytes once it has arrived. */
  sync(): Promise<number>
  /** Make `change` on the copy and send it as the one update it is; answers its bytes. */
  change(change: () => void): number
  closed(): { code: number; reason: string } | null
  close(): void
}

export async function openCopy(port: number, room: string, state: Uint8Array | null): Promise<Copy> {
  const doc = new Y.Doc()
  if (state) Y.applyUpdate(doc, state, 'room')
  const socket = openSocket(`ws://127.0.0.1:${port}/parties/room/${room}?room=${room}`)
  socket.binaryType = 'arraybuffer'
  let onReply: ((bytes: number) => void) | null = null
  socket.onmessage = (event) => {
    if (typeof event.data === 'string') return
    const bytes = new Uint8Array(event.data)
    const sync = readSync(bytes)
    // The room asking what it lacks is not answered: a copy that does sends nothing the room has not got.
    if (!sync || sync.kind === STEP_1) return
    Y.applyUpdate(doc, sync.payload, 'room')
    if (sync.kind === STEP_2) onReply?.(bytes.byteLength)
  }
  await new Promise<void>((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = (event) => reject(new Error(`socket: ${event.message ?? 'no connection'}`))
  })
  let closed: { code: number; reason: string } | null = null
  socket.onclose = (event) => {
    closed = { code: event.code, reason: event.reason }
  }
  return {
    doc,
    sync: () =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no full reply in 120 s; closed: ${JSON.stringify(closed)}`)), 120_000)
        onReply = (bytes) => {
          clearTimeout(timer)
          resolve(bytes)
        }
        socket.send(syncMessage(STEP_1, Y.encodeStateVector(new Y.Doc())))
      }),
    change(change) {
      let sent = 0
      const send = (update: Uint8Array, origin: unknown) => {
        if (origin === 'room') return
        sent += update.byteLength
        socket.send(syncMessage(UPDATE, update))
      }
      doc.on('update', send)
      doc.transact(change)
      doc.off('update', send)
      return sent
    },
    closed: () => closed,
    close: () => socket.close(),
  }
}
