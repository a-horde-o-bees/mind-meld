import { useCallback, useEffect, useState } from 'react'
import { onCollectionsChanged } from '../collab/notices'
import { serverOnline } from '../collab/online'
import { keyBetween, keysBetween } from '@mind-meld/core/lib/fractional'
import type { CollectionSummary, Invite, Member, OnlineChange, ReceivedInvite, Role } from '@mind-meld/core/collab/online'

export type { Invite, Member, ReceivedInvite, Role }

export type Collection = CollectionSummary

export function canWrite(collection: Collection): boolean {
  return collection.role !== 'reader'
}

/** A change of a member's role from the one the members table shows them with. */
export const roleChange = (member: Member, role: Role): OnlineChange => ({ op: 'change_role', member: member.userId, role, was: member.role })

/** A change of the role an invite offers from the one the members table shows it offering. */
export const inviteRoleChange = (invite: Invite, role: Role): OnlineChange => ({ op: 'change_invite_role', invite: invite.id, role, was: invite.role })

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

function listOfNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** What opening an invite says it is. */
export function inviteText(invite: Pick<ReceivedInvite, 'name' | 'role' | 'invitedBy'>): string {
  const what = `${invite.role === 'editor' ? 'edit' : 'read'} “${invite.name}”`
  return invite.invitedBy.length > 0
    ? `${listOfNames(invite.invitedBy)} invited you to ${what}.`
    : `You are invited to ${what}.`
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

/** Where this account keeps its collections in its own sidebar: an account setting, not a change to any collection. */
export async function orderCollections(order: Record<string, string>): Promise<void> {
  await request('/api/collections', 'PATCH', { order })
}

/** Who an invite waiting in the members table is for: its address to a member who invited it, and to anyone else only who invited it. */
export function invitedWho(invite: Pick<Invite, 'email' | 'invitedBy'>): string {
  if (invite.email !== undefined) return invite.email
  return invite.invitedBy.length > 0 ? `Someone invited by ${listOfNames(invite.invitedBy)}` : 'Someone invited'
}

/** What an editor is told once they have invited someone, the same whoever has the address. */
export const INVITED = 'Invited. They get access once they join with that address.'

export const ROLE_LABELS: Record<Role, string> = { editor: 'Editor', reader: 'Reader' }

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

/** What to ask before an editor deletes a collection. */
export function deletionQuestion(collection: Pick<Collection, 'name'>, documents: number): string {
  return `Delete “${collection.name}” and its ${plural(documents, 'document')} for all its members? This cannot be undone.`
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
      `for every member, including ${plural(readers, 'reader')}. This cannot be undone. To keep it, make another member an editor first.`,
    deletes: true,
  }
}

/**
 * The collections this account belongs to, and those it is invited to.
 *
 * The last list of collections is kept on the device, because it decides
 * which documents the sidebar can show at all: without it an offline start
 * would open onto nothing. `null` means no answer has ever arrived here.
 * Invites are not kept: one can only be answered online.
 */
export function useCollections(userId: string): {
  collections: Collection[] | null
  invites: ReceivedInvite[]
  refresh: () => Promise<void>
} {
  const [collections, setCollections] = useState<Collection[] | null>(() =>
    readCachedCollections(localStorage, userId),
  )
  const [invites, setInvites] = useState<ReceivedInvite[]>([])

  const refresh = useCallback(async () => {
    try {
      const payload = await serverOnline.collections()
      localStorage.setItem(cacheKey(userId), JSON.stringify(payload.collections))
      setCollections(payload.collections)
      setInvites(payload.invites)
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

  return { collections, invites, refresh }
}
