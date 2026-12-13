import type * as Y from 'yjs'
import { entryAt, plain } from './conflict-entries'
import { PLACE_KEYS, settles, updateListed } from './collection-list'
import { listPlaceConflicts, type ConflictingPlaces, type Place, type PlaceConflict } from './place-conflicts'
import { readCustomBlock, saveOver } from './custom-blocks'

/**
 * A collection's contents keep their conflicts as a document keeps its own:
 * each value two people set at one place without sight of each other's is
 * kept, under the same key shape, in the list's own `conflicts` map
 * (`conflict-entries.ts`). What combining kept stands meanwhile, and writing
 * the place settles it.
 */

/** What can be in conflict in a collection's list, by map. A custom block's name is part of what it holds. */
export const CONTENTS_PLACES: ConflictingPlaces = {
  documents: ['title', 'icon', ...PLACE_KEYS.documents],
  folders: ['title', ...PLACE_KEYS.folders],
  templates: ['title', 'icon', 'structure'],
  // `saved` is the key a custom block's contents are stored under.
  blocks: ['saved'],
}

const inContents = ({ map, key }: Place) => CONTENTS_PLACES[map]?.includes(key) === true

/** Every place of the contents still in question, each with what stands there meanwhile and every candidate with its writer. */
export function contentsConflicts(list: Y.Doc): PlaceConflict[] {
  return listPlaceConflicts(list).filter(inContents)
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
 * part of where a thing sits settles where it sits. A custom block kept is
 * saved over again, so every copy placed from it is offered the one kept.
 */
export function settleContentsConflict(list: Y.Doc, place: Place, value: unknown): void {
  const entry = entryAt(list, place)
  list.transact(() => {
    if (place.map === 'blocks' && place.key === 'saved') {
      const customBlock = typeof value === 'string' ? readCustomBlockText(value) : null
      if (customBlock && entry) {
        saveOver(list, place.id, customBlock)
        return
      }
    }
    if (entry && place.map === 'documents' && (place.key === 'title' || place.key === 'icon') && typeof value === 'string') updateListed(list, place.id, { [place.key]: value })
    else if (entry) entry.set(place.key, plain(value))
    settles(list, place.map, place.id, ...(placeKeys(place) ?? [place.key]))
  })
}

function readCustomBlockText(text: string) {
  try {
    return readCustomBlock(JSON.parse(text))
  } catch {
    return null
  }
}
