import { parseHash } from './router'
import type { ItemType } from './types'

/**
 * An internal link stores only the linked document's room name. Its title and
 * whether it opens at all are decided when it is read, by what the reader is
 * allowed to see.
 */
const ROOM = /^(note|tasks|table|doc)_([A-Za-z0-9_-]{1,48})$/

export function isDocumentLink(value: unknown): value is string {
  return typeof value === 'string' && ROOM.test(value)
}

export function linkedDocument(value: string): { type: ItemType; id: string } | null {
  const match = ROOM.exec(value)
  return match ? { type: match[1] as ItemType, id: match[2]! } : null
}

/** The link for a document's address as copied from the browser, or null. */
export function documentLinkFromAddress(address: string): string | null {
  const hash = address.indexOf('#')
  if (hash === -1) return null
  const route = parseHash(address.slice(hash))
  if (!route.type || !route.id) return null
  const link = `${route.type}_${route.id}`
  return isDocumentLink(link) ? link : null
}

const located = new Map<string, Promise<string | null>>()

/**
 * The collection a linked document is in, asked of the server as the signed-in
 * reader. Null covers private, deleted and unreachable alike. A failure is not
 * remembered, so the link recovers once the device is back online.
 */
export function locateDocument(link: string): Promise<string | null> {
  const known = located.get(link)
  if (known) return known
  const request = fetch(`/api/rooms/${encodeURIComponent(link)}`)
    .then(async (response) => {
      if (!response.ok) return null
      const body = (await response.json()) as { collectionId?: unknown }
      return typeof body.collectionId === 'string' ? body.collectionId : null
    })
    .catch(() => null)
    .then((collectionId) => {
      if (collectionId === null) located.delete(link)
      return collectionId
    })
  located.set(link, request)
  return request
}
