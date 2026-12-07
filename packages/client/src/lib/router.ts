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
 *   #/<collectionId>/doc/<id>/<recordId or ->/<via>/<value>   one group of records, opened as a page
 *   #/settings                   the signed-in person's settings
 */

export interface Route {
  collectionId: string | null
  type: ItemType | null
  id: string | null
  /** The record opened as a page. Absent when the document itself is shown. */
  record?: string
  /**
   * A group of records opened as a page: those listed through `via` (under
   * `record` when there is one) whose group field holds `value`.
   */
  group?: { via: string; value: string }
  /** A page that is not a document. Absent on every other route. */
  page?: 'settings'
}

const TYPES: ItemType[] = ['doc']
// Stands where a record id would, for a group that is not under any record. No id is a lone hyphen.
const NO_RECORD = '-'

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, '')
  const [path = ''] = raw.split('?')
  const [collectionId, type, id, record, via, value] = path.split('/')

  if (path === 'settings') return { collectionId: null, type: null, id: null, page: 'settings' }

  if (!collectionId || !type || !TYPES.includes(type as ItemType) || !id) {
    return { collectionId: null, type: null, id: null }
  }
  return {
    collectionId: decodeURIComponent(collectionId),
    type: type as ItemType,
    id: decodeURIComponent(id),
    ...(record && record !== NO_RECORD ? { record: decodeURIComponent(record) } : {}),
    ...(record && via && value !== undefined ? { group: { via: decodeURIComponent(via), value: decodeURIComponent(value) } } : {}),
  }
}

export function buildHash(route: Partial<Route>): string {
  if (route.page === 'settings') return '#/settings'
  if (!route.collectionId || !route.type || !route.id) return '#/'
  const document = `#/${encodeURIComponent(route.collectionId)}/${route.type}/${encodeURIComponent(route.id)}`
  if (route.group) return `${document}/${route.record ? encodeURIComponent(route.record) : NO_RECORD}/${encodeURIComponent(route.group.via)}/${encodeURIComponent(route.group.value)}`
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
