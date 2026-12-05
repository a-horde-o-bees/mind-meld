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

export interface Member {
  userId: string
  name: string
  email: string
  image: string | null
  role: Role
}

export interface Invite {
  email: string
  role: Role
}

export const ROLE_LABELS: Record<Role, string> = { owner: 'Owner', editor: 'Editor', reader: 'Reader' }

const memberPath = (id: string, userId: string) => `${pathOf(id)}/members/${encodeURIComponent(userId)}`

export async function listPeople(id: string): Promise<{ members: Member[]; invites: Invite[] }> {
  return (await request(`${pathOf(id)}/members`, 'GET')) as { members: Member[]; invites: Invite[] }
}

export async function addPerson(id: string, email: string, role: Role): Promise<{ email: string; joined: boolean }> {
  return (await request(`${pathOf(id)}/members`, 'POST', { email, role })) as { email: string; joined: boolean }
}

export async function setRole(id: string, userId: string, role: Role): Promise<void> {
  await request(memberPath(id, userId), 'PATCH', { role })
}

export async function removeMember(id: string, userId: string): Promise<void> {
  await request(memberPath(id, userId), 'DELETE')
}

export async function cancelInvite(id: string, email: string): Promise<void> {
  await request(`${pathOf(id)}/invites/${encodeURIComponent(email)}`, 'DELETE')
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
    // Someone else can add this account to a collection, or change its role,
    // at any time; coming back to the app is when that should show.
    window.addEventListener('online', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('online', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])

  return { collections, refresh }
}
