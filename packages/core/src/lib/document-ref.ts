import type { ListedType } from './types'

/**
 * An internal link stores only the linked document's room name. Kept apart
 * from the rest of `document-link.ts`, which needs a browser, because the
 * typed layer checks stored links wherever it runs.
 */
const ROOM = /^(document)_([A-Za-z0-9_-]{1,48})$/

export function isDocumentLink(value: unknown): value is string {
  return typeof value === 'string' && ROOM.test(value)
}

export function linkedDocument(value: string): { type: ListedType; id: string } | null {
  const match = ROOM.exec(value)
  return match ? { type: match[1] as ListedType, id: match[2]! } : null
}
