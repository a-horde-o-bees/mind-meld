import * as broadcastChannel from 'lib0/broadcastchannel'
import * as encoding from 'lib0/encoding'
import { clearDocument, IndexeddbPersistence } from 'y-indexeddb'
import YProvider from 'y-partyserver/provider'
import { writeUpdate } from 'y-protocols/sync'
import * as Y from 'yjs'
import { sizeOf } from '@mind-meld/core/collab/fullness'
import type { ChangeContext } from '@mind-meld/core/collab/operations'
import { createTeller, type Seen } from '@mind-meld/core/lib/seen'
import type { ListedType } from '@mind-meld/core/lib/types'
import { createSavingState, lookAgain, onReturn, Refused, type SavingState } from '../lib/saving'
import { nameWriter, readLearned, type Learned } from '../lib/writer-names'
import { createColours } from './colours'
import { createHighlights, type Highlights } from './highlights'
import { hearRoomMessage } from './notices'
import { watchRoom, type RoomWatch } from './fullness'
import { createOutbox, readCopies, type Outbox } from './outbox'
import { createLastChange, watchEdits, type LastChange } from './last-edit'

/**
 * Document manager.
 *
 * Every note, task list and table is its own Y.Doc in its own room, opened
 * lazily. Handles are reference counted so two views of the same document share
 * one socket, and a document that nobody is looking at is dropped.
 *
 * Each document is also mirrored into IndexedDB, so the app is readable and
 * editable offline and re-syncs on reconnect. That local copy is what makes the
 * installed app usable on a phone with no signal.
 */

/** The Durable Object class name, which is also the URL segment. */
const PARTY = 'room'

export function listRoomFor(collectionId: string): string {
  return `collection_${collectionId}`
}

export function roomFor(type: ListedType, id: string): string {
  return `${type}_${id}`
}

export interface DocHandle {
  room: string
  doc: Y.Doc
  provider: YProvider
  persistence: IndexeddbPersistence
  /** What someone else has just changed here, and who. */
  highlights: Highlights
  /** Resolves once the local cache has been read; remote sync may still be in flight. */
  whenLocalReady: Promise<void>
  /**
   * Resolves once the server's state has arrived. Anything that decides based
   * on a document being empty must wait for this: the local cache is empty on
   * a device that has never opened the document, so acting on `whenLocalReady`
   * would treat an existing document as new.
   */
  whenSynced: Promise<void>
  /** Whether the room takes the changes made here, as it last said. */
  saving: SavingState
  /** How much room the document has, as this device knows. */
  fullness: RoomWatch
  /** When the document last changed, as its room said on joining and as changes were seen since. */
  lastChange: LastChange
  /** Say what of the document is on screen here, or with null that none of it is. The room is told before the next change made here, and keeps it with that change. */
  showing(seen: Seen | null): void
}

interface Entry {
  handle: DocHandle
  collectionId: string
  outbox: Outbox
  refs: number
  /** Set when refs hit zero, so a quick remount reuses the live socket. */
  reaper: ReturnType<typeof setTimeout> | null
}

const entries = new Map<string, Entry>()

/** What each open document's room has said of saving, by document. */
const savings = new WeakMap<Y.Doc, SavingState>()

/** What a change to a document needs to know that the document itself cannot say: whether its collection is full, as its room last said. */
export function contextFor(doc: Y.Doc): ChangeContext {
  const collectionFull = savings.get(doc)?.collectionFull()
  return collectionFull === undefined ? {} : { collectionFull }
}

/** A change refused in `reason`'s words, with the way to free the collection when an open document's room last gave that reason for its collection. */
export function refusalFor(reason: string): Refused {
  const said = [...entries.values()].find((entry) => entry.handle.saving.collectionFull() === reason)
  return new Refused(reason, said?.collectionId ?? null)
}

const REAP_DELAY_MS = 30_000

export function acquireDoc(room: string, collectionId: string): DocHandle {
  const existing = entries.get(room)
  if (existing) {
    if (existing.reaper) {
      clearTimeout(existing.reaper)
      existing.reaper = null
    }
    existing.refs += 1
    return existing.handle
  }

  const doc = new Y.Doc()
  // Asked for while the document is empty, so how full it is stays bounded from its first change without encoding it.
  sizeOf(doc)
  const persistence = new IndexeddbPersistence(`mind-meld:${room}`, doc)
  const provider = new YProvider(location.host, room, doc, {
    party: PARTY,
    // The session cookie authorises the upgrade. The collection is not a
    // credential: it tells the server where a document it has never seen was
    // created, and the server checks the account's role there itself.
    params: { collection: collectionId },
    connect: true,
  })
  // Catching up on what was missed is not someone changing the document now.
  // Until a view of the document names writers as it does, they are called what this device last learned.
  let learned: Learned | null = null
  const highlights = createHighlights(doc, (origin) => origin === provider && provider.synced, Date.now, createColours(), (writer) => nameWriter(writer, (learned ??= readLearned())))
  provider.on('custom-message', highlights.hearWriters)

  const lastChange = createLastChange()
  provider.on('custom-message', lastChange.hear)
  // A change made here is taken by the view it is made in, which knows whether it is kept.
  watchEdits(doc, (origin) => origin === provider && provider.synced, (local) => {
    if (!local) lastChange.saw(Date.now())
  })

  const sending = paceSending(provider, doc)
  const saving = createSavingState()
  savings.set(doc, saving)
  provider.on('custom-message', saving.hear)
  provider.on('status', ({ status }: { status: string }) => {
    if (status !== 'connected') saving.forget()
  })
  const handle: DocHandle = {
    room,
    doc,
    provider,
    persistence,
    highlights,
    saving,
    fullness: watchRoom(doc, saving, collectionId),
    lastChange,
    showing: sending.show,
    whenLocalReady: new Promise<void>((resolve) => {
      persistence.once('synced', () => resolve())
    }),
    whenSynced: new Promise<void>((resolve) => {
      if (provider.synced) {
        resolve()
        return
      }
      provider.once('synced', () => resolve())
    }),
  }

  provider.on('custom-message', hearRoomMessage)
  entries.set(room, { handle, collectionId, outbox: sending.outbox, refs: 1, reaper: null })
  return handle
}

const SYNC_MESSAGE = 0

function syncMessage(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, SYNC_MESSAGE)
  writeUpdate(encoder, update)
  return encoding.toUint8Array(encoder)
}

/**
 * Take over from the provider the sending of local changes, which it does one
 * message per change, and its announcing of who is here, which nothing shows.
 * Other tabs of this browser still hear each change at once: that costs
 * nothing.
 */
function paceSending(provider: YProvider, doc: Y.Doc): { outbox: Outbox; show(seen: Seen | null): void } {
  provider.awareness.setLocalState(null)

  const outbox = createOutbox((update) => {
    if (provider.ws?.readyState === WebSocket.OPEN) provider.ws.send(syncMessage(update))
  })

  const teller = createTeller({
    ready: () => provider.synced && provider.ws?.readyState === WebSocket.OPEN,
    flush: () => outbox.flush(),
    send: (message) => provider.sendMessage(message),
  })

  doc.off('update', provider._updateHandler)
  doc.on('update', (update: Uint8Array, origin: unknown, _doc: Y.Doc, transaction: Y.Transaction) => {
    if (origin === provider) return
    if (provider.bcconnected) broadcastChannel.publish(provider.bcChannel, syncMessage(update), provider)
    // Only what is changed here was changed on this screen: the cache being read back was not.
    if (transaction.local) teller.beforeChange()
    outbox.push(update)
  })

  provider.on('custom-message', (message: string) => {
    const copies = readCopies(message)
    if (copies !== null) outbox.setShared(copies > 1)
  })
  provider.on('status', ({ status }: { status: string }) => {
    if (status !== 'disconnected') return
    outbox.drop()
    outbox.setShared(false)
    teller.forget()
  })
  return { outbox, show: teller.show }
}

function sendWaitingChanges(): void {
  for (const entry of entries.values()) entry.outbox.flush()
}

// Leaving a field, the window or the tab is when someone expects their work to
// have gone, and the last moment a closing tab can send it.
if (typeof window !== 'undefined') {
  window.addEventListener('blur', sendWaitingChanges)
  window.addEventListener('pagehide', sendWaitingChanges)
  document.addEventListener('focusout', sendWaitingChanges)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') sendWaitingChanges()
  })
  // Something elsewhere may have freed a full collection while the tab was away.
  onReturn(document, () =>
    lookAgain(
      [...entries.values()]
        .filter((entry) => entry.handle.provider.ws?.readyState === WebSocket.OPEN)
        .map((entry) => ({ saving: entry.handle.saving.current(), send: (message: string) => entry.handle.provider.sendMessage(message) })),
    ),
  )
}

export function releaseDoc(room: string): void {
  const entry = entries.get(room)
  if (!entry) return
  entry.refs -= 1
  if (entry.refs > 0) return

  entry.reaper = setTimeout(() => {
    const current = entries.get(room)
    if (!current || current.refs > 0) return
    entries.delete(room)
    current.outbox.flush()
    current.handle.highlights.destroy()
    current.handle.provider.destroy()
    void current.handle.persistence.destroy()
    current.handle.doc.destroy()
  }, REAP_DELAY_MS)
}

export async function forgetDoc(room: string): Promise<void> {
  const entry = entries.get(room)
  if (entry) {
    entries.delete(room)
    if (entry.reaper) clearTimeout(entry.reaper)
    entry.outbox.drop()
    entry.handle.highlights.destroy()
    entry.handle.provider.destroy()
    await entry.handle.persistence.destroy()
    entry.handle.doc.destroy()
  }
  await clearDocument(`mind-meld:${room}`)
}

export type ConnectionStatus = 'connecting' | 'connected' | 'offline'

export function statusOf(handle: DocHandle): ConnectionStatus {
  if (handle.provider.wsconnected) return 'connected'
  return handle.provider.wsconnecting ? 'connecting' : 'offline'
}

export { makeId } from '@mind-meld/core/lib/id'
