import { useEffect, useMemo, useRef, useState } from 'react'
import type { LocalCollection, PlaceConflict } from '@mind-meld/core/collab/collection-channel'
import { UNKNOWN_NAME } from '@mind-meld/core/lib/writers'
import { useContentsConflicts } from '../collab/contents'
import { listRoomFor } from '../collab/docs'
import { onlineOf } from '../collab/online'
import type { Member } from '../lib/collections'
import { useWriterNames } from '../lib/writer-names'
import { Conflict } from './ConflictsPanel'
import { reporting } from './DocumentMenu'

/** What a mark of something in a collection's contents in conflict says. */
export const CONTENTS_CONFLICT_NOTE = 'Changed at the same time, each without seeing the other. What shows now stands until one is kept.'

const quoted = (name: string | undefined) => `“${name || 'Untitled'}”`

/** One thing of the contents with something in conflict, and each part of it that is. */
export interface ConflictedThing {
  /** `map|id`, as `thingOf` gives it. */
  key: string
  title: string
  parts: { key: string; aspect: string; candidates: { label: string; by: string; standing: boolean; keep: () => Promise<unknown> }[] }[]
}

/** The thing a conflict is on, as `map|id`. */
export const thingOf = ({ map, id }: Pick<PlaceConflict, 'map' | 'id'>) => `${map}|${id}`

const PLACE = ['folder', 'parent']

function customBlockName(stored: unknown): string | undefined {
  try {
    const saved = JSON.parse(String(stored)) as { name?: unknown }
    return typeof saved.name === 'string' ? saved.name : undefined
  } catch {
    return undefined
  }
}

/**
 * Everything in conflict in a collection's contents, thing by thing, in words:
 * each candidate with who wrote it, named by `nameOf`, and what keeping it
 * sends through the collection's channel. Where a thing's folder is in
 * conflict, its place among what is there goes with it and is not offered
 * apart: keeping either settles where it sits.
 */
export function conflictedThings(contents: LocalCollection, conflicts: readonly PlaceConflict[], nameOf: (writer: string) => string): ConflictedThing[] {
  const documents = new Map(contents.documents().map((each) => [each.id, each]))
  const folders = new Map(contents.folders().map((each) => [each.id, each]))
  const templates = new Map(contents.templates().map((each) => [each.id, each]))
  const customBlocks = new Map(contents.customBlocks().map((each) => [each.id, each]))
  const titleOf = ({ map, id }: PlaceConflict): string => {
    if (map === 'documents') return `Document ${quoted(documents.get(id)?.title)}`
    if (map === 'folders') return `Folder ${quoted(folders.get(id)?.title)}`
    if (map === 'templates') return `Template ${quoted(templates.get(id)?.title)}`
    return `Custom block ${quoted(customBlocks.get(id)?.customBlock.name)}`
  }
  const labelOf = (conflict: PlaceConflict, value: unknown, by: string, standing: boolean): string => {
    if (PLACE.includes(conflict.key)) {
      if (value === null) return 'Top of the collection'
      const folder = folders.get(String(value))
      return folder ? `In ${quoted(folder.title)}` : 'In a folder that is gone'
    }
    if (conflict.key === 'order') return by !== UNKNOWN_NAME ? `Where ${by} put it` : standing ? 'Where it is now' : 'Somewhere else'
    if (conflict.map === 'blocks') return quoted(customBlockName(value))
    if (conflict.key === 'structure') return by !== UNKNOWN_NAME ? `As ${by} saved it` : standing ? 'As it is now' : 'Another version'
    return value === null || value === '' ? 'Empty' : String(value)
  }
  const aspectOf = ({ key }: PlaceConflict): string => (key === 'title' ? 'title' : key === 'icon' ? 'icon' : PLACE.includes(key) ? 'folder' : key === 'order' ? 'position' : 'what it holds')

  const things = new Map<string, ConflictedThing>()
  const placed = new Set(conflicts.filter((each) => PLACE.includes(each.key)).map(thingOf))
  for (const conflict of conflicts) {
    if (conflict.key === 'order' && placed.has(thingOf(conflict))) continue
    const thing = things.get(thingOf(conflict)) ?? { key: thingOf(conflict), title: titleOf(conflict), parts: [] }
    things.set(thing.key, thing)
    thing.parts.push({
      key: conflict.key,
      aspect: aspectOf(conflict),
      candidates: conflict.candidates.map((each) => {
        const standing = JSON.stringify(each.value) === JSON.stringify(conflict.standing)
        const by = nameOf(each.by)
        return { label: labelOf(conflict, each.value, by, standing), by, standing, keep: () => contents.change([{ op: 'settle_conflict', map: conflict.map, id: conflict.id, key: conflict.key, value: each.value }]) }
      }),
    })
  }
  return [...things.values()]
}

/** The members of a collection, asked for once its conflicts are on show, so who wrote each candidate is named. Null until answered. */
function useMembersOf(collectionId: string, asked: boolean): Member[] | null {
  const [members, setMembers] = useState<Member[] | null>(null)
  useEffect(() => {
    if (!asked) return
    let current = true
    onlineOf(collectionId).read({ of: 'members' }).then(
      (membership) => current && setMembers(membership.members),
      () => current && setMembers([]),
    )
    return () => {
      current = false
    }
  }, [collectionId, asked])
  return members
}

/**
 * The count of what is in conflict in a collection's contents, which opens
 * the list of it, pointed at one thing where it was opened from that thing's
 * mark. An editor keeps one candidate of each; a reader sees them. Draws
 * nothing when there is none.
 */
export function ContentsConflicts({
  contents,
  collectionId,
  readOnly,
  open,
  onOpen,
}: {
  contents: LocalCollection
  collectionId: string
  readOnly: boolean
  /** Null while closed, else the thing it was opened at as `map|id`, or '' for none. */
  open: string | null
  onOpen: (open: string | null) => void
}) {
  const conflicts = useContentsConflicts(contents)
  const members = useMembersOf(collectionId, open !== null)
  const writers = useMemo(() => conflicts.flatMap((each) => each.candidates.map((candidate) => candidate.by)), [conflicts])
  const nameOf = useWriterNames(listRoomFor(collectionId), members, writers)
  if (conflicts.length === 0) return null
  return (
    <>
      <button type="button" className="conflicts__badge sidebar__conflicts" aria-expanded={open !== null} onClick={() => onOpen(open === null ? '' : null)}>
        ⚠ {conflicts.length} {conflicts.length === 1 ? 'conflict' : 'conflicts'}
      </button>
      {open !== null && <ContentsConflictsDialog things={conflictedThings(contents, conflicts, nameOf)} readOnly={readOnly} pointed={open} onClose={() => onOpen(null)} />}
    </>
  )
}

/** The list itself, as a dialog that fits a phone as well as a desktop. */
export function ContentsConflictsDialog({ things, readOnly, pointed, onClose }: { things: ConflictedThing[]; readOnly: boolean; pointed: string; onClose: () => void }) {
  const at = useRef<HTMLElement>(null)
  useEffect(() => {
    at.current?.scrollIntoView({ block: 'nearest' })
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Conflicts">
      <div className="modal__panel conflicts__list">
        <h2>Conflicts</h2>
        <p className="conflicts__note">These were changed at the same time, each without seeing the other. What shows now stands until one is kept. {readOnly ? '' : 'Keep the one that should stand.'}</p>
        {things.flatMap((thing) =>
          thing.parts.map((part, index) => (
            <Conflict
              key={`${thing.key}|${part.key}`}
              title={`${thing.title} · ${part.aspect}`}
              pointed={thing.key === pointed}
              at={thing.key === pointed && index === 0 ? at : undefined}
              candidates={part.candidates.map((each) => ({ ...each, keep: () => void reporting(async () => { await each.keep() }) }))}
              readOnly={readOnly}
            />
          )),
        )}
        <div className="modal__actions">
          <button type="button" className="button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

/** The mark beside a document or folder with something in conflict, which opens the list at it. */
export function ConflictMark({ name, onOpen }: { name: string; onOpen: () => void }) {
  return (
    <button type="button" className="records__unsettled sidebar__conflict" title={CONTENTS_CONFLICT_NOTE} aria-haspopup="dialog" aria-label={`${name || 'Untitled'}: in conflict`} onClick={onOpen}>
      <span aria-hidden="true">⚠</span>
    </button>
  )
}
