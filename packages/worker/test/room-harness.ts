/** A room's sockets and sync messages, as a Durable Object and a browser's provider see them, for driving a room in Node. */

// partyserver reads a socket's attachment through the Workers runtime's
// WebSocket, which Node's lacks.
const runtime = globalThis.WebSocket as unknown as { READY_STATE_OPEN: number; prototype: Record<string, unknown> }
runtime.READY_STATE_OPEN = 1
runtime.prototype.serializeAttachment = function (this: FakeSocket, attachment: unknown) {
  this.attachment = structuredClone(attachment)
}
runtime.prototype.deserializeAttachment = function (this: FakeSocket) {
  return this.attachment
}

export class FakeSocket {
  readyState = 1
  attachment: unknown
  received: (string | Uint8Array)[] = []
  read = 0
  send(message: string | ArrayBuffer | Uint8Array) {
    this.received.push(typeof message === 'string' ? message : new Uint8Array(message))
  }
  close() {
    this.readyState = 3
  }
}

const SYNC = 0
export const STEP_1 = 0
export const STEP_2 = 1
export const UPDATE = 2

function varUint(value: number): number[] {
  const bytes: number[] = []
  for (; value >= 0x80; value = Math.floor(value / 128)) bytes.push((value & 0x7f) | 0x80)
  bytes.push(value)
  return bytes
}

export function syncMessage(kind: number, payload: Uint8Array): Uint8Array {
  const head = [SYNC, kind, ...varUint(payload.byteLength)]
  const message = new Uint8Array(head.length + payload.byteLength)
  message.set(head)
  message.set(payload, head.length)
  return message
}

/** The kind and payload of a sync message, or null for anything else. */
export function readSync(message: string | Uint8Array): { kind: number; payload: Uint8Array } | null {
  if (typeof message === 'string' || message[0] !== SYNC) return null
  let at = 2
  let length = 0
  for (let shift = 0; ; shift += 7) {
    const byte = message[at++]!
    length += (byte & 0x7f) * 2 ** shift
    if (byte < 0x80) break
  }
  return { kind: message[1]!, payload: message.subarray(at, at + length) }
}
