import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import type * as Y from 'yjs'
import type { LocalCollection, PlaceConflict } from '@mind-meld/core/collab/collection-channel'
import { contentsOf, type Changing } from './transfer'

export { contentsOf }

/** The channel onto a collection's list, made again only when what it is made from changes. */
export function useContents(list: Y.Doc | null, changing: Changing): LocalCollection | null {
  const { id, role, writer } = changing
  return useMemo(() => (list ? contentsOf(list, { id, role, writer }) : null), [list, id, role, writer])
}

/** Read a collection's contents and re-render when they change. `deps` are what `read` reads besides the list. */
export function useContentsValue<T>(contents: LocalCollection | null, read: (contents: LocalCollection) => T, fallback: T, deps: readonly unknown[] = []): T {
  const readRef = useRef(read)
  readRef.current = read
  const cache = useRef<{ value: T; dirty: boolean }>({ value: fallback, dirty: true })
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!contents) return () => {}
      return contents.watch(() => {
        cache.current.dirty = true
        onChange()
      })
    },
    [contents],
  )
  useMemo(() => {
    cache.current.dirty = true
  }, [contents, ...deps])
  const snapshot = useCallback(() => {
    if (cache.current.dirty) cache.current = { value: contents ? readRef.current(contents) : fallback, dirty: false }
    return cache.current.value
  }, [contents, fallback])
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

const NO_CONFLICTS: PlaceConflict[] = []

/** What is in conflict in a collection's contents, read as it changes. */
export const useContentsConflicts = (contents: LocalCollection | null): PlaceConflict[] => useContentsValue(contents, (read) => read.conflicts(), NO_CONFLICTS)

/** The ids of the documents and folders with something in conflict. */
export const conflictedIds = (conflicts: readonly PlaceConflict[]): Set<string> => new Set(conflicts.filter((each) => each.map === 'documents' || each.map === 'folders').map((each) => each.id))

/** The ids of the custom blocks, or of the custom templates, in conflict. */
export const conflictedIn = (conflicts: readonly PlaceConflict[], map: 'blocks' | 'templates'): Set<string> => new Set(conflicts.filter((each) => each.map === map).map((each) => each.id))
