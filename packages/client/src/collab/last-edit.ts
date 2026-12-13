import { useEffect, useState, useSyncExternalStore } from 'react'
import type * as Y from 'yjs'
import type { DocHandle } from './docs'

/**
 * Call back for each change made to a document now: `true` for one made on
 * this device, `false` for one arriving from someone else as they make it.
 * What the local cache and a reconnect bring in was made earlier, and is
 * neither.
 */
export function watchEdits(doc: Y.Doc, arrivingLive: (origin: unknown) => boolean, onEdit: (local: boolean) => void): () => void {
  const heard = (_update: Uint8Array, origin: unknown, _doc: Y.Doc, transaction: Y.Transaction) => {
    if (transaction.local) onEdit(true)
    else if (arrivingLive(origin)) onEdit(false)
  }
  doc.on('update', heard)
  return () => doc.off('update', heard)
}

const CHANGED_PREFIX = 'changed:'

/** When a room says its document last changed, as it tells a copy joining it; undefined for any other message. */
export function readChangedMessage(message: string): number | null | undefined {
  if (!message.startsWith(CHANGED_PREFIX)) return undefined
  try {
    const at: unknown = JSON.parse(message.slice(CHANGED_PREFIX.length))
    return typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : null
  } catch {
    return undefined
  }
}

/** When an open document last changed, as far as this device knows: 0 until its room says or a change is seen. */
export interface LastChange {
  current(): number
  /** Take a change seen at `at`. */
  saw(at: number): void
  /** Take what the room says, ignoring every other message. */
  hear(message: string): void
  subscribe(listener: () => void): () => void
}

export function createLastChange(): LastChange {
  let at = 0
  const listeners = new Set<() => void>()
  const saw = (seen: number) => {
    if (seen <= at) return
    at = seen
    for (const listener of listeners) listener()
  }
  return {
    current: () => at,
    saw,
    hear: (message) => {
      const said = readChangedMessage(message)
      if (said) saw(said)
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

const REDRAW_MS = 30_000

/**
 * When the open document last changed: what its room said as this device
 * joined it, or the latest change seen since, whichever is later. 0 while
 * neither is known, as offline on a device that has not seen a change.
 */
export function useLastEdit(handle: DocHandle, readOnly: boolean): number {
  const [, redraw] = useState(0)

  useEffect(
    () =>
      watchEdits(
        handle.doc,
        // Someone else's change is taken as the handle hears it, open here or not.
        () => false,
        (local) => {
          // A reader's change is undone as it is made.
          if (local && !readOnly) handle.lastChange.saw(Date.now())
        },
      ),
    [handle, readOnly],
  )

  // The time is shown as how long ago, which changes without the document doing so.
  useEffect(() => {
    const timer = setInterval(() => redraw((count) => count + 1), REDRAW_MS)
    return () => clearInterval(timer)
  }, [])

  return useSyncExternalStore(handle.lastChange.subscribe, handle.lastChange.current)
}

/** When a document last changed, asked of its room: null when its room can date no change, or cannot be asked, as offline. */
export async function askChangedAt(room: string, fetcher: typeof fetch = fetch): Promise<number | null> {
  try {
    const response = await fetcher(`/api/rooms/${encodeURIComponent(room)}/changed`)
    if (!response.ok) return null
    const { changedAt } = (await response.json()) as { changedAt?: unknown }
    return typeof changedAt === 'number' && changedAt > 0 ? changedAt : null
  } catch {
    return null
  }
}
