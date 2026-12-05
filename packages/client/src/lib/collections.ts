import { useCallback, useEffect, useState } from 'react'

export type Role = 'owner' | 'editor' | 'reader'

export interface Collection {
  id: string
  name: string
  role: Role
  personal: boolean
}

export function canWrite(collection: Collection): boolean {
  return collection.role !== 'reader'
}

const cacheKey = (userId: string) => `mind-meld:collections:${userId}`

export function readCachedCollections(storage: Pick<Storage, 'getItem'>, userId: string): Collection[] | null {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(cacheKey(userId)) ?? 'null')
    return Array.isArray(parsed) ? (parsed as Collection[]) : null
  } catch {
    return null
  }
}

async function request(path: string, method: string, body?: unknown): Promise<unknown> {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const payload = (await response.json().catch(() => ({}))) as { error?: string }
  if (!response.ok) throw new Error(payload.error ?? 'The server refused that.')
  return payload
}

const pathOf = (id: string) => `/api/collections/${encodeURIComponent(id)}`

export async function createCollection(name: string): Promise<Collection> {
  const payload = (await request('/api/collections', 'POST', { name })) as { collection: Collection }
  return payload.collection
}

export async function renameCollection(id: string, name: string): Promise<void> {
  await request(pathOf(id), 'PATCH', { name })
}

export async function deleteCollection(id: string): Promise<void> {
  await request(pathOf(id), 'DELETE')
}

/**
 * The collections this account belongs to.
 *
 * The last answer is kept on the device, because the list decides which
 * documents the sidebar can show at all: without it an offline start would
 * open onto nothing. `null` means no answer has ever arrived here.
 */
export function useCollections(userId: string): {
  collections: Collection[] | null
  refresh: () => Promise<void>
} {
  const [collections, setCollections] = useState<Collection[] | null>(() =>
    readCachedCollections(localStorage, userId),
  )

  const refresh = useCallback(async () => {
    try {
      const payload = (await request('/api/collections', 'GET')) as { collections: Collection[] }
      localStorage.setItem(cacheKey(userId), JSON.stringify(payload.collections))
      setCollections(payload.collections)
    } catch {
      setCollections((current) => current ?? readCachedCollections(localStorage, userId))
    }
  }, [userId])

  useEffect(() => {
    void refresh()
    window.addEventListener('online', refresh)
    return () => window.removeEventListener('online', refresh)
  }, [refresh])

  return { collections, refresh }
}
