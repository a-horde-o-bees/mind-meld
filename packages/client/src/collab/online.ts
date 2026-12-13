import type { Consequence } from '@mind-meld/document/collab/consequences'
import { onlineCollection, type CollectionChannel } from '@mind-meld/document/collab/collection-channel'
import { NeedsAccepting, OperationError } from '@mind-meld/document/collab/operations'
import { OFFLINE, type Online } from '@mind-meld/document/collab/online'

/**
 * The online kind of a collection's channel, as this device reaches it: one
 * request to the server for each list of changes, each read, and each of the
 * account's own collection requests. The only module of the app that calls
 * the collection routes. With no connection nothing is sent, and the
 * refusal says a connection is needed.
 */

const path = (collection: string, rest: string) => `/api/collections/${encodeURIComponent(collection)}/${rest}`

async function send(url: string, init?: RequestInit): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch {
    throw new OperationError(OFFLINE)
  }
  const payload = (await response.json().catch(() => ({}))) as { error?: string; consequences?: Consequence[] }
  // Held until accepted: rebuilt here, so the app asks in the words the channel gives.
  if (response.status === 409 && payload.consequences) throw new NeedsAccepting(payload.consequences)
  if (!response.ok) throw new OperationError(payload.error ?? 'The server refused that.')
  return payload
}

const posting = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

export const serverOnline: Online = {
  change: async (collection, changes, accepting) => ((await send(path(collection, 'changes'), posting({ changes, ...(accepting.confirm ? { confirm: true } : {}) }))) as { done: never }).done,
  whatIf: async (collection, changes) => (await send(path(collection, 'changes'), posting({ changes, what_if: true }))) as never,
  read: async (collection, read) => (await send(path(collection, `reads?${new URLSearchParams(read as Record<string, string>)}`))) as never,
  collections: async () => (await send('/api/collections')) as never,
  make: async (name) => ((await send('/api/collections', posting({ name }))) as { collection: never }).collection,
}

/** The channel onto a collection's online side, for a screen that holds no list of it. */
export function onlineOf(collectionId: string): CollectionChannel {
  return onlineCollection(serverOnline, collectionId)
}

/** What to tell a person a change was refused for: the reason alone, without which change of a list it was. */
export function refusalSaid(err: unknown): string {
  if (err instanceof OperationError) return err.reason
  return err instanceof Error ? err.message : 'That did not work.'
}
