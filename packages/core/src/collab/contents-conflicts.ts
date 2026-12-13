import type * as Y from 'yjs'
import { makeId } from '../lib/id'
import { conflictEntry, conflictsMap, entryAt, placeOfEntry, plain, prefixOf, writerOf } from './conflict-entries'
import { PLACE_KEYS, settles, updateListed } from './collection-list'
import { listPlaceConflicts, type ConflictingPlaces, type Place, type PlaceConflict } from './place-conflicts'
import type { Held } from './conflict-entries'
import { listCustomBlocks, readCustomBlock, renameCustomBlock, saveOver } from './custom-blocks'

/**
 * A collection's contents keep their conflicts as a document keeps its own:
 * each value two people set at one place without sight of each other's is
 * kept, under the same key shape, in the list's own `conflicts` map
 * (`conflict-entries.ts`). A part in conflict has no value until one is kept:
 * a read leaves it out of the thing and names it under the thing's
 * `unsettled`. Writing the part settles it.
 */

/** A place of the contents in conflict, with every value set there, each with its writer. */
export interface ContentsConflict extends Place {
  candidates: Held[]
}

/** What can be in conflict in a collection's list, by map. A custom block's `block` is what it holds, its name aside. */
export const CONTENTS_PLACES: ConflictingPlaces = {
  documents: ['title', 'icon', ...PLACE_KEYS.documents],
  folders: ['title', ...PLACE_KEYS.folders],
  templates: ['title', 'icon', 'structure'],
  blocks: ['name', 'block'],
}

const inContents = ({ map, key }: Place) => CONTENTS_PLACES[map]?.includes(key) === true

/** Every place of the contents still in question, each with every candidate and its writer. */
export function contentsConflicts(list: Y.Doc): ContentsConflict[] {
  return listPlaceConflicts(list)
    .filter(inContents)
    .map(({ map, id, key, candidates }) => ({ map, id, key, candidates }))
}

/**
 * The parts of a thing a read names, by the key each is stored under where it
 * can be in conflict. Where a thing sits is one part of two keys: either in
 * conflict leaves both unsettled. What a custom block holds, its name aside,
 * is read as `customBlock`.
 */
const READ_AS: Record<string, Record<string, readonly string[]>> = {
  documents: { title: ['title'], icon: ['icon'], folder: PLACE_KEYS.documents, order: PLACE_KEYS.documents },
  folders: { title: ['title'], parent: PLACE_KEYS.folders, order: PLACE_KEYS.folders },
  templates: { title: ['title'], icon: ['icon'], structure: ['structure'] },
  blocks: { name: ['name'], block: ['customBlock'] },
}

const RANKED = ['title', 'name', 'icon', 'folder', 'parent', 'order', 'structure', 'customBlock']

/** By `map|id`, the parts of each thing of the contents that are in conflict, as its read names them. */
export function unsettledParts(list: Y.Doc): Map<string, string[]> {
  const found = new Map<string, string[]>()
  if (list.getMap('conflicts').size === 0) return found
  for (const { map, id, key } of contentsConflicts(list)) {
    const at = `${map}|${id}`
    found.set(at, [...new Set([...(found.get(at) ?? []), ...(READ_AS[map]?.[key] ?? [])])].sort((a, b) => RANKED.indexOf(a) - RANKED.indexOf(b)))
  }
  return found
}

/** A thing as a read gives it: the parts in conflict are left out, and named under `unsettled`. */
export type Unsettling<T, P extends keyof T> = Omit<T, P> & Partial<Pick<T, P>> & { unsettled?: P[] }

/** `thing` with the parts in `parts` left out and named under `unsettled`, or as it is where none are. */
export function unsettle<T extends object, P extends keyof T>(thing: T, parts: readonly string[] | undefined): Unsettling<T, P> {
  if (!parts || parts.length === 0) return thing
  const read: Record<string, unknown> = { ...(thing as Record<string, unknown>) }
  for (const part of parts) delete read[part]
  return { ...read, unsettled: [...parts] } as unknown as Unsettling<T, P>
}

/** The keys that together say where a thing sits, where `place` is one of them: keeping one of them settles where it sits. */
function placeKeys({ map, key }: Place): readonly string[] | null {
  const keys = (PLACE_KEYS as Record<string, readonly string[] | undefined>)[map]
  return keys?.includes(key) ? keys : null
}

/**
 * Say which value holds at a place of the contents, and end its conflict. The
 * value is written even where it already stands, so that two people who
 * settle one conflict two ways apart are themselves in conflict. Keeping one
 * part of where a thing sits settles where it sits. What a custom block holds,
 * kept, is saved over again, so every copy placed from it is offered the one
 * kept.
 */
export function settleContentsConflict(list: Y.Doc, place: Place, value: unknown): void {
  const entry = entryAt(list, place)
  list.transact(() => {
    const name = entry && place.map === 'blocks' ? listCustomBlocks(list).find((each) => each.id === place.id)?.customBlock.name : undefined
    if (name !== undefined && place.key === 'block') {
      const customBlock = typeof value === 'string' ? readCustomBlockText(value, name) : null
      if (customBlock) {
        saveOver(list, place.id, customBlock)
        return
      }
    }
    if (name !== undefined && place.key === 'name' && typeof value === 'string') {
      renameCustomBlock(list, place.id, value, true)
      return
    }
    if (entry && place.map === 'documents' && (place.key === 'title' || place.key === 'icon') && typeof value === 'string') updateListed(list, place.id, { [place.key]: value })
    else if (entry) entry.set(place.key, plain(value))
    settles(list, place.map, place.id, ...(placeKeys(place) ?? [place.key]))
  })
}

function readCustomBlockText(text: string, name: string) {
  try {
    return readCustomBlock({ ...(JSON.parse(text) as object), name })
  } catch {
    return null
  }
}

/** One value kept in conflict in a collection's list, as stored, under the place it is kept for and the writer recorded setting it: what a move or a copy carries to another list. */
export interface CarriedConflict extends Place {
  value: unknown
  writer: string
}

/** Every value kept in conflict at the parts `keys` names, by map, of the things `ids` names, by map, as stored. */
export function conflictsHeld(list: Y.Doc, ids: Record<string, readonly string[]>, keys: (place: Place) => boolean): CarriedConflict[] {
  const found: CarriedConflict[] = []
  if (conflictsMap(list).size === 0) return found
  for (const [entryKey, held] of conflictsMap(list)) {
    const place = placeOfEntry(entryKey)
    if (!place || !ids[place.map]?.includes(place.id) || !keys(place) || typeof held !== 'object' || held === null) continue
    found.push({ ...place, value: plain((held as { value?: unknown }).value), writer: writerOf(held) })
  }
  return found
}

/**
 * Keep in `list` the values another list kept in conflict, each under the
 * writer recorded for it there, in place of any this list keeps at the same
 * places. A list's room writes these itself: no copy of a list may write one.
 * One kept for a thing not listed yet waits for it, as a read finds nothing in
 * conflict at a thing that is not there.
 */
export function carryConflicts(list: Y.Doc, carried: readonly CarriedConflict[]): void {
  if (carried.length === 0) return
  const map = conflictsMap(list)
  list.transact(() => {
    const places = new Set(carried.map(prefixOf))
    for (const key of [...map.keys()]) if ([...places].some((prefix) => key.startsWith(prefix))) map.delete(key)
    for (const each of carried) map.set(`${prefixOf(each)}${makeId()}`, conflictEntry(each.value, each.writer))
  })
}

/** End every conflict kept for the things `ids` names, by map, as a move does for what leaves the list. */
export function dropConflicts(list: Y.Doc, ids: Record<string, readonly string[]>): void {
  const map = conflictsMap(list)
  if (map.size === 0) return
  const prefixes = Object.entries(ids).flatMap(([of, each]) => each.map((id) => `${of}|${id}|`))
  if (prefixes.length === 0) return
  list.transact(() => {
    for (const key of [...map.keys()]) if (prefixes.some((prefix) => key.startsWith(prefix))) map.delete(key)
  })
}
