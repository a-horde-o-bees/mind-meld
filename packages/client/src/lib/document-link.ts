import { parseHash } from './router'
import { isDocumentLink } from '@mind-meld/document/lib/document-ref'

export { isDocumentLink, linkedDocument } from '@mind-meld/document/lib/document-ref'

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
