// A store's keys and values in one request body, so a store is put into a room's storage over HTTP. A value is
// bytes, a record holding bytes under `inline`, or anything JSON holds: the three kinds a room stores.
// Each frame: head length (u32), head (JSON), bytes length (u32), bytes.

type Head = { k: string; t: 'bytes' | 'inline' | 'json'; v?: unknown }

export function writeFrames(entries: Iterable<[string, unknown]>, most: number): Uint8Array[] {
  const bodies: Uint8Array[] = []
  let parts: Uint8Array[] = []
  let size = 0
  const encoder = new TextEncoder()
  const u32 = (n: number) => {
    const bytes = new Uint8Array(4)
    new DataView(bytes.buffer).setUint32(0, n)
    return bytes
  }
  const close = () => {
    if (parts.length === 0) return
    const body = new Uint8Array(size)
    let at = 0
    for (const part of parts) {
      body.set(part, at)
      at += part.byteLength
    }
    bodies.push(body)
    parts = []
    size = 0
  }
  for (const [k, value] of entries) {
    let head: Head
    let bytes = new Uint8Array(0)
    if (value instanceof ArrayBuffer) {
      head = { k, t: 'bytes' }
      bytes = new Uint8Array(value)
    } else if (value && typeof value === 'object' && (value as { inline?: unknown }).inline instanceof ArrayBuffer) {
      const { inline, ...rest } = value as { inline: ArrayBuffer }
      head = { k, t: 'inline', v: rest }
      bytes = new Uint8Array(inline)
    } else if (ArrayBuffer.isView(value)) throw new Error(`${k} holds a typed array, which the frames do not carry: give it a kind`)
    else head = { k, t: 'json', v: value }
    const headBytes = encoder.encode(JSON.stringify(head))
    parts.push(u32(headBytes.byteLength), headBytes, u32(bytes.byteLength), bytes)
    size += 8 + headBytes.byteLength + bytes.byteLength
    if (size > most) close()
  }
  close()
  return bodies
}

export function readFrames(body: Uint8Array): [string, unknown][] {
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
  const decoder = new TextDecoder()
  const out: [string, unknown][] = []
  let at = 0
  while (at < body.byteLength) {
    const headLength = view.getUint32(at)
    at += 4
    const head = JSON.parse(decoder.decode(body.subarray(at, at + headLength))) as Head
    at += headLength
    const length = view.getUint32(at)
    at += 4
    const bytes = body.slice(at, at + length).buffer
    at += length
    out.push([head.k, head.t === 'bytes' ? bytes : head.t === 'inline' ? { ...(head.v as object), inline: bytes } : head.v])
  }
  return out
}
