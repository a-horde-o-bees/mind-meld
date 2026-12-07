import { useCallback, useEffect, useState } from 'react'
import type { ItemType } from './types'

/**
 * Hash routing. A hash keeps deep links working from a static host with no
 * server rewrites, which matters for the installed PWA and the Play Store TWA
 * as much as for the browser.
 *
 *   #/                           the overview
 *   #/<collectionId>/doc/<id>    a document, by collection and type
 *   #/<collectionId>/doc/<id>/<recordId>   one record of it, opened as a page
 *   #/<collectionId>/doc/<id>/~<screen>[/<recordId>][?w=<values>]   one of its screens, opened as a page
 *   #/settings                   the signed-in person's settings
 */

export interface Route {
  collectionId: string | null
  type: ItemType | null
  id: string | null
  /** The record opened as a page. Absent when the document itself is shown. */
  record?: string
  /**
   * One of the document's screens opened as a page. With `record` it shows
   * that record, or the items that record holds in a list. `where` narrows a
   * screen of many records to those holding these values, by field id.
   */
  screen?: string
  where?: Record<string, string | number | boolean | null>
  /** A page that is not a document. Absent on every other route. */
  page?: 'settings'
}

const TYPES: ItemType[] = ['doc']
// Marks a screen id where a record id would stand. No id starts with it.
const SCREEN = '~'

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

  if (!collectionId || !type || !TYPES.includes(type as ItemType) || !id) {
    return { collectionId: null, type: null, id: null }
  }
  const document = { collectionId: decodeURIComponent(collectionId), type: type as ItemType, id: decodeURIComponent(id) }
  if (first?.startsWith(SCREEN) && first.length > 1) {
    const where = readWhere(query)
    return { ...document, screen: decodeURIComponent(first.slice(1)), ...(second ? { record: decodeURIComponent(second) } : {}), ...(where ? { where } : {}) }
  }
  return { ...document, ...(first ? { record: decodeURIComponent(first) } : {}) }
}

export function buildHash(route: Partial<Route>): string {
  if (route.page === 'settings') return '#/settings'
  if (!route.collectionId || !route.type || !route.id) return '#/'
  const document = `#/${encodeURIComponent(route.collectionId)}/${route.type}/${encodeURIComponent(route.id)}`
  const record = route.record ? `/${encodeURIComponent(route.record)}` : ''
  if (!route.screen) return `${document}${record}`
  const where = route.where && Object.keys(route.where).length > 0 ? `?w=${encodeURIComponent(JSON.stringify(route.where))}` : ''
  return `${document}/${SCREEN}${encodeURIComponent(route.screen)}${record}${where}`
}

export function useRoute(): [Route, (next: Partial<Route>) => void] {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash))

  useEffect(() => {
    const update = () => setRoute(parseHash(location.hash))
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])

  const navigate = useCallback((next: Partial<Route>) => {
    const hash = buildHash(next)
    if (location.hash === hash) return
    location.hash = hash
  }, [])

  return [route, navigate]
}
