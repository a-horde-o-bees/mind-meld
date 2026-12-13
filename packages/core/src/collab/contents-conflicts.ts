import type * as Y from 'yjs'
import { entryAt, plain } from './conflict-entries'
import { PLACE_KEYS, settles, updateListed } from './collection-list'
import { listPlaceConflicts, type ConflictingPlaces, type Place, type PlaceConflict } from './place-conflicts'
import { listCustomBlocks, readCustomBlock, renameCustomBlock, saveOver } from './custom-blocks'

/**
 * A collection's contents keep their conflicts as a document keeps its own:
 * each value two people set at one place without sight of each other's is
 * kept, under the same key shape, in the list's own `conflicts` map
 * (`conflict-entries.ts`). What combining kept stands meanwhile, and writing
 * the place settles it.
 */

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

function asBlock(conflict: PlaceConflict): PlaceConflict | null {
  const candidates = conflict.candidates.map((each) => ({ ...each, value: nameless(each.value) })).filter((each, at, all) => all.findIndex((other) => other.value === each.value) === at)
  return candidates.length > 1 ? { ...conflict, key: 'block', standing: nameless(conflict.standing), candidates } : null
}

/** Every place of the contents still in question, each with what stands there meanwhile and every candidate with its writer. */
export function contentsConflicts(list: Y.Doc): PlaceConflict[] {
  return listPlaceConflicts(list).flatMap((each) => (inContents(each) ? [each] : isLegacy(each) ? (asBlock(each) ?? []) : []))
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
