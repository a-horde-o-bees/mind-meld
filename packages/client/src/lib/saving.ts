import { buildHash } from './router'

/**
 * Whether a document's room takes the changes made here, as the room last
 * said. Information only: the room decides what it keeps, whatever this says.
 */
export type Saving = { taking: true } | { taking: false; reason: 'collection' | 'document' | 'change'; message: string }

/** What a copy holds until its room says otherwise: a room tells an editor only when it takes none of its changes. */
export const SAVING: Saving = { taking: true }

const SAVING_PREFIX = 'saving:'

/** What a copy sends when its tab comes back into view, asking a room that takes none of its changes to look again. */
export const LOOK_AGAIN_MESSAGE = 'look-again'

/** What a room's message says of saving, or null for any other message. */
export function readSavingMessage(message: string): Saving | null {
  if (!message.startsWith(SAVING_PREFIX)) return null
  try {
    const read = JSON.parse(message.slice(SAVING_PREFIX.length)) as Partial<{ taking: boolean; reason: string; message: string }>
    if (read.taking === true) return SAVING
    if (read.taking === false && (read.reason === 'collection' || read.reason === 'document' || read.reason === 'change') && typeof read.message === 'string') {
      return { taking: false, reason: read.reason, message: read.message }
    }
  } catch {
    // Not one this version reads.
  }
  return null
}

/** Where an editor frees a collection's storage, which is how a full collection takes changes again. */
export function storageLink(collection: { id: string; name: string }): { href: string; label: string } {
  return { href: buildHash({ collectionId: collection.id, page: 'storage' }), label: `Free storage in ${collection.name}` }
}

export interface Indicator {
  tone: 'connected' | 'connecting' | 'offline' | 'not-saving'
  label: string
  title: string
  /** Why the changes made here are not saved, and where to act on it, while they are not. */
  notSaving: { message: string; storage: { href: string; label: string } | null } | null
}

const KEPT_HERE = 'What you change here stays on this device and is sent once the document takes changes again.'

/**
 * What stands where a document says how it stands. A reader's changes are
 * never kept, so a reader is never told it is not saving; a document over
 * what one may hold is not helped by freeing its collection, so it is offered
 * no way to.
 */
export function indicatorOf(status: 'connecting' | 'connected' | 'offline', saving: Saving, readOnly: boolean, collection: { id: string; name: string }): Indicator {
  if (status === 'connecting') return { tone: 'connecting', label: 'Connecting', title: 'Reconnecting…', notSaving: null }
  if (status === 'offline') return { tone: 'offline', label: 'Offline', title: 'Working offline — changes are saved on this device and will sync when you reconnect', notSaving: null }
  if (saving.taking || readOnly) return { tone: 'connected', label: 'Live', title: 'Changes are syncing with every member of the collection', notSaving: null }
  return {
    tone: 'not-saving',
    label: 'Not saving',
    title: KEPT_HERE,
    notSaving: { message: saving.message, storage: saving.reason === 'collection' ? storageLink(collection) : null },
  }
}

/** What is announced when whether the document is saving changes. Nothing is announced while it saves as it always has. */
export function savingAnnouncement(indicator: Indicator, wasNotSaving: boolean): string {
  if (indicator.notSaving) return `Not saving. ${indicator.notSaving.message} ${KEPT_HERE}`
  return wasNotSaving && indicator.tone === 'connected' ? 'Live. Changes are saving again.' : ''
}

/** A copy's word from its room on saving, which a reconnecting copy forgets until its room says again. */
export interface SavingState {
  current(): Saving
  /**
   * Why the document's collection takes only removals, as its room last said
   * it, kept while the copy is offline: the collection is not freed by a
   * device losing its connection.
   */
  collectionFull(): string | undefined
  hear(message: string): void
  /** The copy lost its connection: whatever the room said no longer stands. */
  forget(): void
  subscribe(listener: () => void): () => void
}

export function createSavingState(): SavingState {
  let current = SAVING
  let collectionFull: string | undefined
  const listeners = new Set<() => void>()
  const set = (next: Saving) => {
    if (next === current) return
    current = next
    for (const listener of [...listeners]) listener()
  }
  return {
    current: () => current,
    collectionFull: () => collectionFull,
    hear: (message) => {
      const heard = readSavingMessage(message)
      if (!heard) return
      // A room past its own limits says so first, and says nothing then of its collection.
      if (heard.taking) collectionFull = undefined
      else if (heard.reason === 'collection') collectionFull = heard.message
      set(heard)
    },
    forget: () => set(SAVING),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/**
 * Run `ask` each time the page comes back into view. Nothing asks on a
 * timer: a copy waits for its room to say, or for the person to come back.
 */
export function onReturn(page: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>, ask: () => void): () => void {
  const listener = () => {
    if (page.visibilityState === 'visible') ask()
  }
  page.addEventListener('visibilitychange', listener)
  return () => page.removeEventListener('visibilitychange', listener)
}

/** Ask the rooms that take none of their copy's changes to look again; a room that takes them has nothing to look at, and is not woken. */
export function lookAgain(copies: Iterable<{ saving: Saving; send: (message: string) => void }>): void {
  for (const copy of copies) if (!copy.saving.taking) copy.send(LOOK_AGAIN_MESSAGE)
}

/** A new document, or a copy of one, that its collection refused, in the words the server gave. */
export class Refused extends Error {
  constructor(
    message: string,
    readonly collectionId: string,
  ) {
    super(message)
  }
}
