/** A new id for a document, field, record or block. Free of browser imports, as it is used wherever documents are written. */
export function makeId(): string {
  const bytes = new Uint8Array(9)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(36).padStart(2, '0')).join('').slice(0, 12)
}
