import type * as Y from 'yjs'
import { entryAt, plain } from './conflict-entries'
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

/** A conflict kept under `saved`, where a custom block is held whole with its name inside, read as one on what it holds. */
const isLegacy = ({ map, key }: Place) => map === 'blocks' && key === 'saved'

function nameless(value: unknown): unknown {
  try {
    const { name: _name, ...held } = JSON.parse(String(value)) as Record<string, unknown>
    return JSON.stringify(held)
  } catch {
    return value
  }
}

function asBlock(conflict: PlaceConflict): ContentsConflict | null {
  const candidates = conflict.candidates.map((each) => ({ ...each, value: nameless(each.value) })).filter((each, at, all) => all.findIndex((other) => other.value === each.value) === at)
  return candidates.length > 1 ? { map: conflict.map, id: conflict.id, key: 'block', candidates } : null
}

/** Every place of the contents still in question, each with every candidate and its writer. */
export function contentsConflicts(list: Y.Doc): ContentsConflict[] {
  return listPlaceConflicts(list).flatMap(({ map, id, key, candidates }) => {
    const place = { map, id, key }
    if (inContents(place)) return [{ ...place, candidates }]
    return isLegacy(place) ? (asBlock({ ...place, candidates }) ?? []) : []
  })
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
