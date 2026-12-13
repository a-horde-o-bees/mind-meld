import * as Y from 'yjs'
import { listChildren } from './collection-list'
import { CONTENTS_PLACES } from './contents-conflicts'
import { entryAt, openPlaceConflicts, plain, prefixOf, same, type Held } from './conflict-entries'
import { UNKNOWN_WRITER } from '../lib/writers'
import { UNSETTLED_WORDS } from '../lib/unsettled'
import type { OnlineChangeRecord, OnlineChangeRecordCollection } from './online'

/**
 * A collection's history: every change to its contents and every change made
 * to it online, in one list, newest first, each with who made it and when.
 *
 * The contents change in the collection's list, offline as often as not, and
 * arrive as a merge: no call is made at which one could be logged. So each
 * step the list's room stored is read as the difference it made, by comparing
 * what the list held before it with what it held after (`ContentsReplay`).
 * What a step changed that nobody would call a change, such as the time a
 * document last changed or who the room recorded saving a block, makes no
 * difference. Online changes are recorded as they are made (`online.ts`).
 */

/** The kinds of thing a collection's contents hold. */
export type ContentsThing = 'document' | 'folder' | 'template' | 'block'

/** Where a document or a folder sits: the folder it is in and the title that folder had then, both null at the top of the collection. */
export interface CollectionHistoryPlace {
  folder: string | null
  title: string | null
}

/** A thing of the contents as a difference shows it whole, where it was added or deleted. */
export interface CollectionHistoryThing {
  name: string
  icon?: string
  place?: CollectionHistoryPlace
}

/** One value of a conflict, as words, with the writer the room recorded setting it. */
export interface CollectionHistoryCandidate {
  value: string
  by: string
}

/** The part of a thing a conflict is over: `block` is what a custom block holds, its name aside. */
export type CollectionHistoryPart = 'name' | 'icon' | 'place' | 'order' | 'block' | 'structure'

/**
 * One difference a step made to the contents: what was there before beside
 * what replaced it. `name` is what the thing was called after the step, or
 * before it where the step deleted it.
 */
export type CollectionHistoryDifference = { thing: ContentsThing; id: string; name: string } & (
  | { change: 'added'; after: CollectionHistoryThing }
  | { change: 'deleted'; before: CollectionHistoryThing }
  | { change: 'renamed'; before: string; after: string }
  | { change: 'icon'; before: string; after: string }
  | { change: 'moved'; before: CollectionHistoryPlace; after: CollectionHistoryPlace }
  /** Moved among what is in the same place: what it then stood between, null at either end. */
  | { change: 'reordered'; place: CollectionHistoryPlace; between: [string | null, string | null] }
  /** A custom block saved over with what it holds now: its name before and after. */
  | { change: 'saved_over'; before: string; after: string }
  /** What it left this collection for, or came from, by a move made online. */
  | { change: 'left'; before: CollectionHistoryThing; to: OnlineChangeRecordCollection }
  | { change: 'arrived'; after: CollectionHistoryThing; from: OnlineChangeRecordCollection }
  | { change: 'conflict_kept'; part: CollectionHistoryPart; candidates: CollectionHistoryCandidate[] }
  /** `kept` is the candidate that stands, as the writer who set it. */
  | { change: 'conflict_settled'; part: CollectionHistoryPart; kept: CollectionHistoryCandidate; candidates: CollectionHistoryCandidate[] }
)

/** A step of the list's history, as the differences it made. `at` is when the room stored it; a step older than the detailed history is a day's changes, from `from`. */
export interface CollectionHistoryContents {
  kind: 'contents'
  version: number
  from: number
  at: number
  writers: string[]
  differences: CollectionHistoryDifference[]
}

/**
 * One entry of a collection's history: a step of its contents, or a change
 * made online as its record holds it. A move to or from another collection
 * carries `titles`, what each document and folder it moved was called here,
 * by id, where this collection's list knew it.
 */
export type CollectionHistoryEntry = CollectionHistoryContents | ({ kind: 'online'; titles?: Record<string, string> } & OnlineChangeRecord)

/**
 * A page of a collection's history, newest first, with what to call each
 * account it names today: one that is gone has no name. `changed` where the
 * history was thinned since the page before, so the page asked for no longer
 * follows on from it: it is read again from the newest.
 */
export interface CollectionHistoryPage {
  entries: CollectionHistoryEntry[]
  names: Record<string, string>
  /** Where the next page begins, as `cursor`; absent on the last. */
  next?: string
  changed?: true
}

export const TOP_OF_COLLECTION = 'Top of the collection'

interface DocumentState {
  title: string
  icon: string
  folder: string | null
  order: string
}
interface FolderState {
  title: string
  parent: string | null
  order: string
}
interface TemplateState {
  title: string
  icon: string
}
interface BlockState {
  name: string
  version: string
  /** What it holds, its name aside. */
  holds: string
}
interface ConflictState {
  map: string
  id: string
  key: string
  candidates: Held[]
}

interface Lookup<T> {
  get(id: string): T | undefined
  has(id: string): boolean
}

/** What the list held, as plain values. */
interface View {
  documents: Lookup<DocumentState>
  folders: Lookup<FolderState>
  templates: Lookup<TemplateState>
  blocks: Lookup<BlockState>
  conflicts: Map<string, ConflictState>
}

interface State extends View {
  documents: Map<string, DocumentState>
  folders: Map<string, FolderState>
  templates: Map<string, TemplateState>
  blocks: Map<string, BlockState>
}

/** `held` with what a step changed laid over it: null where it went. */
function overlaid<T>(held: Map<string, T>, changed: Map<string, T | null>): Lookup<T> {
  if (changed.size === 0) return held
  return {
    get: (id) => (changed.has(id) ? (changed.get(id) ?? undefined) : held.get(id)),
    has: (id) => (changed.has(id) ? changed.get(id) !== null : held.has(id)),
  }
}

const MAPS = { documents: 'document', folders: 'folder', templates: 'template', blocks: 'block' } as const
type MapName = keyof typeof MAPS

// A step may write a custom block whole, its name inside, under `saved`.
const PARTS: Record<string, CollectionHistoryPart> = { title: 'name', name: 'name', icon: 'icon', folder: 'place', parent: 'place', order: 'order', block: 'block', saved: 'block', structure: 'structure' }

const text = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback)

function readDocument(entry: Y.Map<unknown>): DocumentState | null {
  if (typeof entry.get('id') !== 'string' || entry.get('type') !== 'document') return null
  const folder = entry.get('folder')
  return { title: text(entry.get('title'), 'Untitled'), icon: text(entry.get('icon')), folder: typeof folder === 'string' ? folder : null, order: text(entry.get('order')) }
}

function readFolder(entry: Y.Map<unknown>): FolderState | null {
  const order = entry.get('order')
  if (typeof order !== 'string') return null
  const parent = entry.get('parent')
  return { title: text(entry.get('title')), parent: typeof parent === 'string' ? parent : null, order }
}

function readTemplate(entry: Y.Map<unknown>): TemplateState | null {
  if (typeof entry.get('structure') !== 'string') return null
  return { title: text(entry.get('title')) || 'Untitled', icon: text(entry.get('icon')) }
}

function readBlock(entry: Y.Map<unknown>): BlockState | null {
  const [version, held, legacy] = [entry.get('version'), entry.get('block'), entry.get('saved')]
  if (typeof version !== 'string') return null
  try {
    if (typeof held === 'string') return { name: text(entry.get('name'), 'Custom block'), version, holds: JSON.stringify(JSON.parse(held)) }
    if (typeof legacy !== 'string') return null
    const { name, ...holds } = JSON.parse(legacy) as { name?: unknown }
    return { name: text(entry.get('name'), text(name, 'Custom block')), version, holds: JSON.stringify(holds) }
  } catch {
    return null
  }
}

type Stated<M extends MapName> = State[M] extends Map<string, infer S> ? S : never

const READERS: { [M in MapName]: (entry: Y.Map<unknown>) => Stated<M> | null } = {
  documents: readDocument,
  folders: readFolder,
  templates: readTemplate,
  blocks: readBlock,
}

function readOne<M extends MapName>(doc: Y.Doc, map: M, id: string): Stated<M> | null {
  const entry = doc.getMap<unknown>(map).get(id)
  return entry instanceof Y.Map ? (READERS[map] as (entry: Y.Map<unknown>) => Stated<M> | null)(entry) : null
}

function readConflicts(doc: Y.Doc): Map<string, ConflictState> {
  const found = new Map<string, ConflictState>()
  if (doc.getMap('conflicts').size === 0) return found
  for (const open of openPlaceConflicts(doc)) {
    if (!CONTENTS_PLACES[open.map]?.includes(open.key) && !(open.map === 'blocks' && open.key === 'saved')) continue
    found.set(prefixOf(open), { map: open.map, id: open.id, key: open.key, candidates: open.candidates })
  }
  return found
}

function readState(doc: Y.Doc): State {
  const state: State = { documents: new Map(), folders: new Map(), templates: new Map(), blocks: new Map(), conflicts: readConflicts(doc) }
  for (const map of Object.keys(MAPS) as MapName[]) {
    for (const id of doc.getMap<unknown>(map).keys()) {
      const read = readOne(doc, map, id)
      if (read) (state[map] as Map<string, unknown>).set(id, read)
    }
  }
  return state
}

/**
 * A collection's list replayed step by step, each step answered as the
 * differences it made. It holds one copy of the list and what the list held
 * as plain values, so what a step deleted still reads as it was. Only a
 * collection's list is replayed: a document's history is read on its own.
 */
export class ContentsReplay {
  private readonly doc = new Y.Doc({ gc: true })
  private state: State
  /** What each document and folder was last called, by id, whether or not it is still there. */
  private readonly called = new Map<string, string>()
  private touched: Record<MapName, Set<string>> | null = null

  /** Start from the oldest state the history keeps, which no step made. */
  constructor(oldest: Uint8Array) {
    if (oldest.byteLength > 0) Y.applyUpdate(this.doc, oldest)
    this.state = readState(this.doc)
    this.remember(this.state)
    const tops = new Map<Y.AbstractType<unknown>, MapName>((Object.keys(MAPS) as MapName[]).map((map) => [this.doc.getMap<unknown>(map) as Y.AbstractType<unknown>, map]))
    this.doc.on('afterTransaction', (tr: Y.Transaction) => {
      if (this.touched) collectTouched(tops, tr, this.touched)
    })
  }

  /** What a document or folder was last called in what was replayed, deleted ones too. */
  calledNow(id: string): string | undefined {
    return this.called.get(id)
  }

  /** Apply one step's changes, answering the differences they made. */
  step(update: Uint8Array): CollectionHistoryDifference[] {
    const touched: Record<MapName, Set<string>> = { documents: new Set(), folders: new Set(), templates: new Set(), blocks: new Set() }
    this.touched = touched
    try {
      Y.applyUpdate(this.doc, update)
    } finally {
      this.touched = null
    }
    const before = this.state
    // Only what the step touched is read again; the rest of what the list held stands as it was.
    const changed = Object.fromEntries((Object.keys(MAPS) as MapName[]).map((map) => [map, new Map([...touched[map]].map((id) => [id, readOne(this.doc, map, id)]))])) as { [M in MapName]: Map<string, Stated<M> | null> }
    const after: View = {
      documents: overlaid(before.documents, changed.documents),
      folders: overlaid(before.folders, changed.folders),
      templates: overlaid(before.templates, changed.templates),
      blocks: overlaid(before.blocks, changed.blocks),
      conflicts: before.conflicts.size === 0 && this.doc.getMap('conflicts').size === 0 ? before.conflicts : readConflicts(this.doc),
    }
    const differences = [...thingDifferences(this.doc, before, after, touched), ...conflictDifferences(this.doc, before, after)]
    for (const map of Object.keys(MAPS) as MapName[]) {
      const held = before[map] as Map<string, unknown>
      for (const [id, one] of changed[map]) {
        if (one === null) held.delete(id)
        else held.set(id, one)
      }
    }
    // A conflict over what a thing is called, opened or settled, changes what it is called too.
    for (const conflict of [...before.conflicts.values(), ...after.conflicts.values()]) if (conflict.map in touched) touched[conflict.map as MapName].add(conflict.id)
    before.conflicts = after.conflicts
    this.remember(before, touched)
    return differences
  }

  private remember(state: State, touched?: Record<MapName, Set<string>>): void {
    for (const map of ['documents', 'folders'] as const) {
      const ids = touched ? touched[map] : state[map].keys()
      for (const id of ids) {
        const one = state[map].get(id)
        if (one) this.called.set(id, titled(state, map, id, one.title))
      }
    }
  }
}

function collectTouched(tops: Map<Y.AbstractType<unknown>, MapName>, tr: Y.Transaction, touched: Record<MapName, Set<string>>): void {
  for (const [type, keys] of tr.changed) {
    const top = tops.get(type as Y.AbstractType<unknown>)
    if (top) {
      for (const key of keys) if (key !== null) touched[top].add(key)
      continue
    }
    const parent = type._item?.parent as Y.AbstractType<unknown> | undefined
    const within = parent ? tops.get(parent) : undefined
    if (within && typeof type._item?.parentSub === 'string') touched[within].add(type._item.parentSub)
  }
}

/** The folder a document or folder sits in, as `state` reads it: one that is not there is the top, as the list shows it. */
function placeIn(state: View, folder: string | null): CollectionHistoryPlace {
  const held = folder === null ? undefined : state.folders.get(folder)
  return held ? { folder, title: titled(state, 'folders', folder!, held.title) } : { folder: null, title: null }
}

/** The key what a thing is called is stored under, which a conflict over it is kept at. */
const NAMED_BY: Record<MapName, readonly string[]> = { documents: ['title'], folders: ['title'], templates: ['title'], blocks: ['name'] }

/** What a thing is called in `state`: "Unsettled" while what names it is in conflict there. */
const titled = (state: View, map: MapName, id: string, name: string): string => (NAMED_BY[map].some((key) => state.conflicts.has(prefixOf({ map, id, key }))) ? UNSETTLED_WORDS : name)

function thingDifferences(doc: Y.Doc, before: View, after: View, touched: Record<MapName, Set<string>>): CollectionHistoryDifference[] {
  const found: CollectionHistoryDifference[] = []
  // Folders first, so what a step put in a new folder reads after the folder it went into.
  for (const map of ['folders', 'documents', 'templates', 'blocks'] as const) {
    const thing = MAPS[map]
    for (const id of touched[map]) {
      const was = before[map].get(id) as Partial<DocumentState & FolderState & TemplateState & BlockState> | undefined
      const now = after[map].get(id) as Partial<DocumentState & FolderState & TemplateState & BlockState> | undefined
      const nameOf = (one: typeof was, state: View) => titled(state, map, id, one?.title ?? one?.name ?? '')
      const whole = (one: NonNullable<typeof was>, state: View): CollectionHistoryThing => ({
        name: nameOf(one, state),
        ...(one.icon !== undefined ? { icon: one.icon } : {}),
        ...(map === 'documents' ? { place: placeIn(state, one.folder ?? null) } : map === 'folders' ? { place: placeIn(state, one.parent ?? null) } : {}),
      })
      const base = { thing, id, name: now ? nameOf(now, after) : nameOf(was, before) }
      if (!was && !now) continue
      if (!was) {
        found.push({ ...base, change: 'added', after: whole(now!, after) })
        continue
      }
      if (!now) {
        found.push({ ...base, change: 'deleted', before: whole(was, before) })
        continue
      }
      if (map === 'blocks') {
        // A step that writes a custom block whole under `saved` renames it by saving it over with the same contents.
        const renamedOnly = was.holds === now.holds && was.name !== now.name
        if (was.version !== now.version && !renamedOnly) found.push({ ...base, change: 'saved_over', before: nameOf(was, before), after: nameOf(now, after) })
        else if (was.name !== now.name) found.push({ ...base, change: 'renamed', before: nameOf(was, before), after: nameOf(now, after) })
        continue
      }
      if (was.title !== now.title) found.push({ ...base, change: 'renamed', before: nameOf(was, before), after: nameOf(now, after) })
      if (was.icon !== now.icon && was.icon !== undefined && now.icon !== undefined) found.push({ ...base, change: 'icon', before: was.icon, after: now.icon })
      if (map === 'documents' || map === 'folders') {
        const key = map === 'documents' ? 'folder' : 'parent'
        const from = placeIn(before, was[key] ?? null)
        const to = placeIn(after, now[key] ?? null)
        if (from.folder !== to.folder) found.push({ ...base, change: 'moved', before: from, after: to })
        else if (was.order !== now.order) found.push({ ...base, change: 'reordered', place: to, between: neighbours(doc, after, to.folder, id) })
      }
    }
  }
  return found
}

/** What stands either side of a thing among what is in its place, by name. */
function neighbours(doc: Y.Doc, state: View, folder: string | null, id: string): [string | null, string | null] {
  const children = listChildren(doc, folder)
  const at = children.findIndex((child) => child.id === id)
  const called = (index: number) => {
    const child = children[index]
    return child ? (child.kind === 'folder' ? titled(state, 'folders', child.id, child.folder.title) : titled(state, 'documents', child.id, child.listed.title)) : null
  }
  return at === -1 ? [null, null] : [called(at - 1), called(at + 1)]
}

/** A value in conflict as words: a folder by its title, a custom block by its name. */
function said(conflict: ConflictState, value: unknown, state: View): string {
  switch (conflict.key) {
    case 'folder':
    case 'parent':
      return placeIn(state, typeof value === 'string' ? value : null).title ?? TOP_OF_COLLECTION
    case 'order':
      return 'Another place among the others'
    case 'structure':
      return 'Another structure'
    case 'block':
      return 'Another version'
    case 'saved':
      try {
        return text((JSON.parse(String(value)) as { name?: unknown }).name, 'Custom block')
      } catch {
        return 'Custom block'
      }
    default:
      return typeof value === 'string' ? value : JSON.stringify(value)
  }
}

function conflictDifferences(doc: Y.Doc, before: View, after: View): CollectionHistoryDifference[] {
  const found: CollectionHistoryDifference[] = []
  const thingName = (conflict: ConflictState): string | null => {
    const map = conflict.map as MapName
    if (!(map in MAPS)) return null
    const now = after[map].get(conflict.id) as { title?: string; name?: string } | undefined
    const one = now ?? (before[map].get(conflict.id) as { title?: string; name?: string } | undefined)
    return one ? titled(now ? after : before, map, conflict.id, one.title ?? one.name ?? '') : null
  }
  for (const [key, now] of after.conflicts) {
    const was = before.conflicts.get(key)
    const grew = was && now.candidates.some((candidate) => !was.candidates.some((other) => same(other.value, candidate.value) && other.by === candidate.by))
    if (was && !grew) continue
    const name = thingName(now)
    if (name === null) continue
    found.push({ thing: MAPS[now.map as MapName], id: now.id, name, change: 'conflict_kept', part: PARTS[now.key] ?? 'name', candidates: now.candidates.map((each) => ({ value: said(now, each.value, after), by: each.by })) })
  }
  for (const [key, was] of before.conflicts) {
    if (after.conflicts.has(key)) continue
    const map = was.map as MapName
    const entry = entryAt(doc, was)
    // A thing deleted takes its conflicts with it, and its deleting says so.
    if (!(map in MAPS) || !after[map].has(was.id) || !entry) continue
    const stored = plain(entry.get(was.key))
    const kept = was.candidates.find((each) => same(each.value, stored)) ?? was.candidates.find((each) => said(was, each.value, before) === said(was, stored, after))
    found.push({
      thing: MAPS[map],
      id: was.id,
      name: thingName(was) ?? '',
      change: 'conflict_settled',
      part: PARTS[was.key] ?? 'name',
      kept: { value: said(was, stored, after), by: kept?.by ?? UNKNOWN_WRITER },
      candidates: was.candidates.map((each) => ({ value: said(was, each.value, before), by: each.by })),
    })
  }
  return found
}

