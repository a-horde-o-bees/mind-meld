import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import * as Y from 'yjs'
import { DOCUMENT_LIMIT, sizeOf, type Fullness } from '@mind-meld/document/collab/fullness'
import { refusalOf, refusing, ROOM, roomOf, WARNING, worthMeasuring, type Room } from '../lib/fullness'
import { Refused, type SavingState } from '../lib/saving'

/** How much room a document has as this device knows it, kept as the document and its room's word change. */
export interface RoomWatch {
  current(): Room
  subscribe(listener: () => void): () => void
  /** True the first time it is asked while the document has no room, and not again until it has had room: typing refused is said once, not at every key. */
  firstRefusal(): boolean
  /** A refusal in `reason`'s words, with the way to free the collection when its storage is why. */
  refusal(reason: string): Refused
}

/** What a removal took out of the document, roughly: the content of each thing it removed that was there before it. */
export function removedBy(transaction: Y.Transaction): number {
  let removed = 0
  Y.iterateDeletedStructs(transaction, transaction.deleteSet, (struct) => {
    if (!(struct instanceof Y.Item) || struct.id.clock >= (transaction.beforeState.get(struct.id.client) ?? 0)) return
    removed += struct.parentSub?.length ?? 0
    for (const value of struct.content.getContent() as unknown[]) {
      if (typeof value === 'string') removed += value.length
      else if (value instanceof Uint8Array) removed += value.byteLength
      else if (value instanceof Y.AbstractType) removed += 1
      else removed += JSON.stringify(value)?.length ?? 1
    }
  })
  return removed
}

const sameRoom = (a: Room, b: Room) =>
  a.kind === b.kind && (a.kind === 'room' || (a.kind === 'collection-full' ? a.message === (b as typeof a).message : a.bytes === (b as typeof a).bytes))

/**
 * Watch how much room a document has. It is read again after each change,
 * once for all the changes of a moment. Below the warning the size's bound
 * answers without encoding the document; past it, the document is encoded
 * again only when what changed may have moved it a level or a whole percent,
 * so typing past the warning encodes it about once every few thousand keys.
 */
export function watchRoom(doc: Y.Doc, saving: Pick<SavingState, 'collectionFull' | 'subscribe'>, collectionId: string): RoomWatch {
  const size = sizeOf(doc)
  const listeners = new Set<() => void>()
  let room: Room = ROOM
  let measured: Fullness | null = null
  let freed = 0
  let told = false
  let reading = false

  const read = () => {
    reading = false
    const bound = size.bound()
    if (bound < DOCUMENT_LIMIT * WARNING) {
      measured = null
      freed = 0
    } else if (!measured || worthMeasuring(measured.bytes, bound, freed, DOCUMENT_LIMIT)) {
      measured = size.fullness()
      freed = 0
    }
    const next = roomOf(measured, saving.collectionFull())
    if (refusing(next) === null) told = false
    if (sameRoom(next, room)) return
    room = next
    for (const listener of [...listeners]) listener()
  }
  const readSoon = () => {
    if (reading) return
    reading = true
    queueMicrotask(read)
  }

  doc.on('afterTransaction', (transaction: Y.Transaction) => {
    if (measured && transaction.deleteSet.clients.size > 0) freed += removedBy(transaction)
    readSoon()
  })
  saving.subscribe(readSoon)
  read()

  return {
    current: () => room,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    firstRefusal() {
      if (told || refusing(room) === null) return false
      told = true
      return true
    },
    refusal(reason) {
      const message = saving.collectionFull()
      return refusalOf(reason, message === undefined ? null : { message, collectionId })
    },
  }
}

/** The room of a copy nothing can be added to, such as one standing at a version. */
export const NO_WATCH: RoomWatch = { current: () => ROOM, subscribe: () => () => {}, firstRefusal: () => false, refusal: (reason) => new Refused(reason, null) }

const Watched = createContext<RoomWatch | null>(null)

/** The room of the document on screen, for those who may add to it; a reader is given none. */
export const RoomProvider = Watched.Provider

/** The watch on the document on screen, or null for a reader or outside a document. */
export function useRoomWatch(): RoomWatch | null {
  return useContext(Watched)
}

const PLENTY = () => ROOM

/** How much room the document on screen has; plenty for a reader, who adds nothing. */
export function useRoom(): Room {
  const watch = useRoomWatch()
  const subscribe = useCallback((listener: () => void) => (watch ? watch.subscribe(listener) : () => {}), [watch])
  const current = watch ? watch.current : PLENTY
  return useSyncExternalStore(subscribe, current, current)
}

/** Why a control that adds is unavailable, in the channel's words; null while it is available. */
export function useRefusing(): string | null {
  return refusing(useRoom())
}
