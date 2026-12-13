import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { ListedType } from '@mind-meld/core/lib/types'

/**
 * Hash routing. A hash keeps deep links working from a static host with no
 * server rewrites, which matters for the installed PWA and the Play Store TWA
 * as much as for the browser.
 *
 *   #/                           the overview
 *   #/<collectionId>/document/<id>    a document, by collection and type
 *   #/<collectionId>/document/<id>/<recordId>   one record of it, opened as a page
 *   #/<collectionId>/document/<id>/~<block>[/<recordId>][?w=<values>]   one of its blocks, opened as a page
 *   #/settings                   the signed-in person's settings
 *   #/storage/<collectionId>     freeing a collection's storage
 *   #/history/<collectionId>     a collection's history
 */

export interface Route {
  collectionId: string | null
  type: ListedType | null
  id: string | null
  /** The record opened as a page. Absent when the document itself is shown. */
  record?: string
  /**
   * One of the document's blocks opened as a page. With `record` it shows
   * that record. `where` narrows a block of many records to those holding
   * these values, by field id.
   */
  block?: string
  where?: Record<string, string | number | boolean | null>
  /** A page that is not a document. Absent on every other route. `storage` and `history` are of the route's collection. */
  page?: 'settings' | 'storage' | 'history'
}

const TYPES: ListedType[] = ['document']
// Marks a block id where a record id would stand. No id starts with it.
const BLOCK = '~'

function readWhere(query: string | undefined): Route['where'] {
  const packed = new URLSearchParams(query ?? '').get('w')
  if (packed === null) return undefined
  try {
    const raw: unknown = JSON.parse(packed)
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
    const kept = Object.entries(raw).filter(([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value))
    return kept.length > 0 ? (Object.fromEntries(kept) as Route['where']) : undefined
  } catch {
    return undefined
  }
}

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, '')
  const [path = '', query] = raw.split('?')
  const [collectionId, type, id, first, second] = path.split('/')

  if (path === 'settings') return { collectionId: null, type: null, id: null, page: 'settings' }
  if ((collectionId === 'storage' || collectionId === 'history') && type && id === undefined) return { collectionId: decodeURIComponent(type), type: null, id: null, page: collectionId }

  if (!collectionId || !type || !TYPES.includes(type as ListedType) || !id) {
    return { collectionId: null, type: null, id: null }
  }
  const document = { collectionId: decodeURIComponent(collectionId), type: type as ListedType, id: decodeURIComponent(id) }
  if (first?.startsWith(BLOCK) && first.length > 1) {
    const where = readWhere(query)
    return { ...document, block: decodeURIComponent(first.slice(1)), ...(second ? { record: decodeURIComponent(second) } : {}), ...(where ? { where } : {}) }
  }
  return { ...document, ...(first ? { record: decodeURIComponent(first) } : {}) }
}

export function buildHash(route: Partial<Route>): string {
  if (route.page === 'settings') return '#/settings'
  if (route.page === 'storage' || route.page === 'history') return route.collectionId ? `#/${route.page}/${encodeURIComponent(route.collectionId)}` : '#/settings'
  if (!route.collectionId || !route.type || !route.id) return '#/'
  const document = `#/${encodeURIComponent(route.collectionId)}/${route.type}/${encodeURIComponent(route.id)}`
  const record = route.record ? `/${encodeURIComponent(route.record)}` : ''
  if (!route.block) return `${document}${record}`
  const where = route.where && Object.keys(route.where).length > 0 ? `?w=${encodeURIComponent(JSON.stringify(route.where))}` : ''
  return `${document}/${BLOCK}${encodeURIComponent(route.block)}${record}${where}`
}

/**
 * The address as something to read and to listen to. A view reads it as it is
 * drawn and again once it listens, so one drawn just before the address
 * changes still follows it.
 */
export const address = {
  current: (): string => location.hash,
  listen(changed: () => void): () => void {
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  },
}

export function useRoute(): [Route, (next: Partial<Route>) => void] {
  const hash = useSyncExternalStore(address.listen, address.current)
  const route = useMemo(() => parseHash(hash), [hash])

  const navigate = useCallback((next: Partial<Route>) => {
    const hash = buildHash(next)
    if (location.hash === hash) return
    location.hash = hash
  }, [])

  return [route, navigate]
}
