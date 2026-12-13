import type * as Y from 'yjs'
import { UNKNOWN_NAME, UNKNOWN_WRITER } from '@mind-meld/core/lib/writers'
import { createSavingState } from '../lib/saving'
import type { DocHandle } from './docs'
import type { Colours } from './colours'
import { NO_WATCH } from './fullness'
import type { Glow } from './highlights'
import { createLastChange } from './last-edit'

/**
 * A handle on a copy of a document that stands at one version: no connection,
 * no cache, and lit by whatever it is told to show.
 */
export function standingHandle(room: string, doc: Y.Doc, colours: Colours): { handle: DocHandle; show(glows: ReadonlyMap<string, Glow>): void } {
  let glows: ReadonlyMap<string, Glow> = new Map()
  const listeners = new Set<() => void>()
  const settled = Promise.resolve()
  const nobody: readonly string[] = []
  const handle = {
    room,
    doc,
    highlights: {
      glows: () => glows,
      subscribe(listener: () => void) {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      arriving: () => null,
      writerOf: () => null,
      namedWriter: () => ({ id: UNKNOWN_WRITER, name: UNKNOWN_NAME }),
      hueOf: colours.hueOf,
      writers: () => nobody,
      nameWith() {},
      hearWriters() {},
      destroy() {},
    },
    whenLocalReady: settled,
    whenSynced: settled,
    showing() {},
    saving: createSavingState(),
    fullness: NO_WATCH,
    lastChange: createLastChange(),
    // A document's screens read neither its connection nor its cache: only the
    // status line and the last-edit time do, and a version shows neither.
  } as Omit<DocHandle, 'provider' | 'persistence'> as DocHandle
  return {
    handle,
    show(next) {
      glows = next
      for (const listener of [...listeners]) listener()
    },
  }
}
