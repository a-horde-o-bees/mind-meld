import { DOCUMENT_FULL, type Fullness } from '@mind-meld/document/collab/fullness'
import { Refused, storageLink } from './saving'
import { formatBytes } from './usage'

/** The share of its limit at which a document starts saying how full it is. */
export const WARNING = 0.8

/**
 * How much room a document has, as this device knows: plenty, filling past
 * the warning, full itself, or in a collection that is full. A full document
 * reads as full whatever its collection says: freeing storage would not help
 * it.
 */
export type Room =
  | { kind: 'room' }
  | { kind: 'filling'; bytes: number; limit: number }
  | { kind: 'document-full'; bytes: number; limit: number }
  | { kind: 'collection-full'; message: string }

export const ROOM: Room = { kind: 'room' }

/** How full a document is, from its size, or null where a bound already shows it short of the warning, and from why its collection takes only removals, if it does. */
export function roomOf(size: Fullness | null, collectionFull: string | undefined): Room {
  if (size?.full) return { kind: 'document-full', bytes: size.bytes, limit: size.limit }
  if (collectionFull !== undefined) return { kind: 'collection-full', message: collectionFull }
  if (size && size.bytes >= size.limit * WARNING) return { kind: 'filling', bytes: size.bytes, limit: size.limit }
  return ROOM
}

/** Why an addition is refused while the document has the room it has, in the channel's words; null while it is taken. */
export function refusing(room: Room): string | null {
  if (room.kind === 'document-full') return DOCUMENT_FULL
  if (room.kind === 'collection-full') return room.message
  return null
}

/** A refused change, as the app's notice says it: with the way to free the collection when the collection's storage is why. */
export function refusalOf(reason: string, collectionFull: { message: string; collectionId: string } | null): Refused {
  return new Refused(reason, collectionFull && collectionFull.message === reason ? collectionFull.collectionId : null)
}

/** A share of the limit in whole percent, never reading as 100 before the document is full. */
export function percentOf(bytes: number, limit: number): number {
  return Math.min(99, Math.floor((bytes / limit) * 100))
}

type Level = 'room' | 'filling' | 'full'

function levelOf(bytes: number, limit: number): Level {
  if (bytes >= limit) return 'full'
  return bytes >= limit * WARNING ? 'filling' : 'room'
}

/**
 * Whether the document is worth encoding again to say how full it is, from
 * `known`, its size when last measured; `bound`, what it takes at most now;
 * and `freed`, an estimate of what was removed since. It is when the size
 * may have moved it past a level or by a whole percent. What is removed is
 * counted at half its estimate, which leaves out what holds it in place.
 */
export function worthMeasuring(known: number, bound: number, freed: number, limit: number): boolean {
  const step = limit / 100
  if (bound < known) return true
  if (levelOf(bound, limit) !== levelOf(known, limit) || bound - known >= step) return true
  return freed >= step || levelOf(Math.max(0, known - 2 * freed), limit) !== levelOf(known, limit)
}

/** What stands beside the document's status while it is past the warning or full, and what opening it says. */
export interface FullnessShown {
  tone: 'filling' | 'full'
  label: string
  /** Why, how much room is left, and what makes room. */
  why: string[]
  storage: { href: string; label: string } | null
}

const MAKES_ROOM = 'Removing records, fields, tables, blocks or text makes room. Freeing the collection’s storage does not: it does not shrink what a document holds.'

/** What a document says of its room; nothing while it has plenty, and nothing to a reader, who cannot add to it. */
export function fullnessShown(room: Room, readOnly: boolean, collection: { id: string; name: string }): FullnessShown | null {
  if (readOnly) return null
  switch (room.kind) {
    case 'room':
      return null
    case 'filling':
      return {
        tone: 'filling',
        label: `${percentOf(room.bytes, room.limit)}% full`,
        why: [
          `This document holds ${formatBytes(room.bytes)} of the ${formatBytes(room.limit)} one document can hold: ${formatBytes(room.limit - room.bytes)} is left.`,
          'Once it is full, nothing can be added to it until room is made: only removing is possible.',
          MAKES_ROOM,
        ],
        storage: null,
      }
    case 'document-full':
      return {
        tone: 'full',
        label: 'Document full',
        why: [
          `This document holds ${formatBytes(room.bytes)}, and one document can hold ${formatBytes(room.limit)}: no room is left.`,
          'Nothing can be added to it, here or on any other device, until room is made: only removing is possible.',
          MAKES_ROOM,
        ],
        storage: null,
      }
    case 'collection-full':
      return {
        tone: 'full',
        label: 'Collection full',
        why: [room.message, `Until storage in ${collection.name} is freed, nothing can be added to its documents: only removing is possible.`],
        storage: storageLink(collection),
      }
  }
}

/** What is announced when the document's room changes level. */
export function fullnessAnnouncement(shown: FullnessShown | null): string {
  if (!shown) return ''
  return `${shown.label}. ${shown.why.slice(0, 2).join(' ')}`
}

/** Whether `after` is `before` with one stretch of it taken out, and nothing put in. */
export function onlyRemoves(before: string, after: string): boolean {
  if (after.length >= before.length) return after === before
  let start = 0
  while (start < after.length && after[start] === before[start]) start += 1
  return before.slice(start + before.length - after.length) === after.slice(start)
}

/** What a control that adds carries while the document or its collection is full: unavailable, saying why. */
export function addable(refused: string | null, title?: string): { disabled: boolean; title: string | undefined } {
  return { disabled: refused !== null, title: refused ?? title }
}
