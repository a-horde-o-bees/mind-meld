import { useCallback, useEffect, useState } from 'react'
import { onCollectionsChanged } from '../collab/notices'
import { keyBetween, keysBetween } from '@mind-meld/document/lib/fractional'

export type Role = 'editor' | 'reader'

export interface Collection {
  id: string
  name: string
  role: Role
  personal: boolean
  /** This account's own sidebar position for the collection; null until placed. */
  order: string | null
}

export function canWrite(collection: Collection): boolean {
  return collection.role !== 'reader'
}

/**
 * The collections as the sidebar groups them: the Private one, those this
 * account can edit, then those it can only read, each group in the account's
 * own order.
 */
export function groupCollections<C extends Collection>(collections: readonly C[]): { personal: C[]; editing: C[]; reading: C[] } {
  const shared = collections.filter((collection) => !collection.personal)
  return {
    personal: collections.filter((collection) => collection.personal),
    editing: shared.filter(canWrite),
    reading: shared.filter((collection) => !canWrite(collection)),
  }
}

/** A collection this account is invited to and has neither joined nor declined. */
export interface Invitation {
  collectionId: string
  name: string
  role: Role
  /** Who invited the account, first inviter first; empty for an invitation older than the record of who made it. */
  invitedBy: string[]
}

function listOfNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** What opening an invitation says it is. */
export function invitationText(invitation: Pick<Invitation, 'name' | 'role' | 'invitedBy'>): string {
  const what = `${invitation.role === 'editor' ? 'edit' : 'read'} “${invitation.name}”`
  return invitation.invitedBy.length > 0
    ? `${listOfNames(invitation.invitedBy)} invited you to ${what}.`
    : `You are invited to ${what}.`
}

export async function joinCollection(id: string): Promise<void> {
  await request(`${pathOf(id)}/join`, 'POST')
}

export async function declineInvitation(id: string): Promise<void> {
  await request(`${pathOf(id)}/decline`, 'POST')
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

export async function request(path: string, method: string, body?: unknown): Promise<unknown> {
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

/**
 * The order keys to store when the collection at `from` in `listed` is moved
 * to `to`. One key when its new neighbours are placed; otherwise every
 * collection gets one, because an unplaced neighbour has no key to sit beside.
 */
export function ordersForMove(listed: readonly Collection[], from: number, to: number): Record<string, string> {
  const moved = listed[from]
  if (!moved || from === to || to < 0 || to >= listed.length) return {}
  const next = listed.filter((_, index) => index !== from)
  next.splice(to, 0, moved)
  const before = to > 0 ? next[to - 1]!.order : null
  const after = to < next.length - 1 ? next[to + 1]!.order : null
  const othersPlaced = next.every((collection) => collection === moved || collection.order != null)
  if (othersPlaced && (before == null || after == null || before < after)) {
    return { [moved.id]: keyBetween(before ?? null, after ?? null) }
  }
  const keys = keysBetween(null, null, next.length)
  return Object.fromEntries(next.map((collection, index) => [collection.id, keys[index]!]))
}

export async function orderCollections(order: Record<string, string>): Promise<void> {
  await request('/api/collections', 'PATCH', { order })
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
  /** Whether a confirmed account has the address, so the person can join now. */
  hasAccount: boolean
}

/** How an invitation waiting in the people table is described. */
export function waitingInvite(invite: Pick<Invite, 'hasAccount'>): string {
  return invite.hasAccount ? 'Invited, not joined yet' : 'Invited, no account yet'
}

/** What an editor is told once they have invited someone. */
export function invitedNotice(added: { email: string; hasAccount: boolean }): string {
  return added.hasAccount
    ? `${added.email} is invited. They get access once they join.`
    : `${added.email} has no account yet. They can join once they sign up with that address.`
}

export const ROLE_LABELS: Record<Role, string> = { editor: 'Editor', reader: 'Reader' }

const memberPath = (id: string, userId: string) => `${pathOf(id)}/members/${encodeURIComponent(userId)}`

export async function listMembers(id: string): Promise<{ members: Member[]; invites: Invite[] }> {
  return (await request(`${pathOf(id)}/members`, 'GET')) as { members: Member[]; invites: Invite[] }
}

export async function addPerson(id: string, email: string, role: Role): Promise<{ email: string; hasAccount: boolean }> {
  return (await request(`${pathOf(id)}/members`, 'POST', { email, role })) as { email: string; hasAccount: boolean }
}

export async function setRole(id: string, userId: string, role: Role): Promise<void> {
  await request(memberPath(id, userId), 'PATCH', { role })
}

/** `deleteIfLast` says the person was shown that leaving as the last editor deletes the collection, and accepted. */
export async function removeMember(id: string, userId: string, deleteIfLast = false): Promise<void> {
  await request(memberPath(id, userId), 'DELETE', deleteIfLast ? { deleteIfLast } : undefined)
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

/** What to ask before an editor deletes a collection. */
export function deletionQuestion(collection: Pick<Collection, 'name'>, documents: number): string {
  return `Delete “${collection.name}” and its ${plural(documents, 'document')} for everyone in it? This cannot be undone.`
}

/**
 * What to ask before `member` leaves or is removed, and whether it deletes the
 * collection: it does when the last editor leaves, whoever can still read it.
 */
export function removalQuestion(
  collection: Pick<Collection, 'name'>,
  members: readonly Pick<Member, 'userId' | 'name' | 'role'>[],
  member: Pick<Member, 'userId' | 'name' | 'role'>,
  selfId: string,
  documents: number,
): { question: string; deletes: boolean } {
  if (member.userId !== selfId) return { question: `Remove ${member.name} from “${collection.name}”?`, deletes: false }
  const lastEditor = member.role === 'editor' && !members.some((other) => other.userId !== selfId && other.role === 'editor')
  if (!lastEditor) return { question: `Leave “${collection.name}”?`, deletes: false }
  const readers = members.filter((other) => other.userId !== selfId && other.role === 'reader').length
  return {
    question:
      `You are the last editor of “${collection.name}”. Leaving deletes the collection and its ${plural(documents, 'document')} ` +
      `for everyone, including ${plural(readers, 'reader')}. This cannot be undone. To keep it, make someone else an editor first.`,
    deletes: true,
  }
}

export async function cancelInvite(id: string, email: string): Promise<void> {
  await request(`${pathOf(id)}/invites/${encodeURIComponent(email)}`, 'DELETE')
}

/**
 * The collections this account belongs to, and those it is invited to.
 *
 * The last list of collections is kept on the device, because it decides
 * which documents the sidebar can show at all: without it an offline start
 * would open onto nothing. `null` means no answer has ever arrived here.
 * Invitations are not kept: one can only be answered online.
 */
export function useCollections(userId: string): {
  collections: Collection[] | null
  invitations: Invitation[]
  refresh: () => Promise<void>
} {
  const [collections, setCollections] = useState<Collection[] | null>(() =>
    readCachedCollections(localStorage, userId),
  )
  const [invitations, setInvitations] = useState<Invitation[]>([])

  const refresh = useCallback(async () => {
    try {
      const payload = (await request('/api/collections', 'GET')) as { collections: Collection[]; invitations: Invitation[] }
      localStorage.setItem(cacheKey(userId), JSON.stringify(payload.collections))
      setCollections(payload.collections)
      setInvitations(payload.invitations)
    } catch {
      setCollections((current) => current ?? readCachedCollections(localStorage, userId))
    }
  }, [userId])

  useEffect(() => {
    void refresh()
    // Someone else can invite this account to a collection, or change its
    // role, at any time. The server says so on an open socket; coming back to the
    // app covers whatever was missed while there was none.
    const stopListening = onCollectionsChanged(() => void refresh())
    window.addEventListener('online', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      stopListening()
      window.removeEventListener('online', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])

  return { collections, invitations, refresh }
}
