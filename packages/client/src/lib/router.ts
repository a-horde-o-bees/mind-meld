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
 *   #/settings                   the signed-in person's settings
 */

export interface Route {
  collectionId: string | null
  type: ItemType | null
  id: string | null
  /** The record opened as a page. Absent when the document itself is shown. */
  record?: string
  /** A page that is not a document. Absent on every other route. */
  page?: 'settings'
}

const TYPES: ItemType[] = ['doc']

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, '')
  const [path = ''] = raw.split('?')
  const [collectionId, type, id, record] = path.split('/')

  if (path === 'settings') return { collectionId: null, type: null, id: null, page: 'settings' }

  if (!collectionId || !type || !TYPES.includes(type as ItemType) || !id) {
    return { collectionId: null, type: null, id: null }
  }
  return {
    collectionId: decodeURIComponent(collectionId),
    type: type as ItemType,
    id: decodeURIComponent(id),
    ...(record ? { record: decodeURIComponent(record) } : {}),
  }
}

export function buildHash(route: Partial<Route>): string {
  if (route.page === 'settings') return '#/settings'
  if (!route.collectionId || !route.type || !route.id) return '#/'
  const document = `#/${encodeURIComponent(route.collectionId)}/${route.type}/${encodeURIComponent(route.id)}`
  return route.record ? `${document}/${encodeURIComponent(route.record)}` : document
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
