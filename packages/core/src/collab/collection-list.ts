import * as Y from 'yjs'
import { byOrder, keyBetween } from '../lib/fractional'
import { BASES, type Base, type ListedType, type ListedDocument } from '../lib/types'
import { makeId } from '../lib/id'
import { clearPlaceConflict } from './conflict-entries'

/**
 * A collection's list: one small document listing everything in it.
 *
 * Each listed document's content lives in a document of its own, so this stays tiny and loads
 * instantly even when the collection holds large tables nobody has opened.
 */

export const DEFAULT_ICONS: Record<ListedType, string> = {
  document: '🗂️',
}

export const TYPE_LABELS: Record<ListedType, string> = {
  document: 'Document',
}

export function listedMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>('documents')
}

// Folders are entries of their own beside the documents, each pointing at the
// folder it sits in. A folder that held its contents as a list would be
// replaced whole when two devices filed into it at once.
function foldersMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>('folders')
}

function toListed(doc: Y.Doc, entry: Y.Map<unknown>): ListedDocument | null {
  const id = entry.get('id')
  const type = entry.get('type')
  if (typeof id !== 'string' || type !== 'document') return null
  const folder = entry.get('folder')
  const base = BASES.find((each) => each === entry.get('base'))
  return {
    id,
    type,
    title: (entry.get('title') as string) ?? 'Untitled',
    icon: (entry.get('icon') as string) ?? DEFAULT_ICONS[type],
    order: (entry.get('order') as string) ?? '',
    // A document filed in a folder that was deleted meanwhile is shown at the top.
    folder: typeof folder === 'string' && foldersMap(doc).has(folder) ? folder : null,
    createdAt: (entry.get('createdAt') as number) ?? 0,
    createdBy: (entry.get('createdBy') as string) ?? '',
    updatedAt: (entry.get('updatedAt') as number) ?? 0,
    ...(base ? { base } : {}),
  }
}

export function listedDocuments(doc: Y.Doc): ListedDocument[] {
  const documents: ListedDocument[] = []
  for (const entry of listedMap(doc).values()) {
    const listed = toListed(doc, entry)
    // Skip half-written entries rather than rendering placeholders: a peer may
    // be mid-transaction, and the entry will arrive complete a moment later.
    if (listed && listed.order !== '') documents.push(listed)
  }
  return documents.sort(byOrder)
}

export function getListed(doc: Y.Doc, id: string): ListedDocument | null {
  const entry = listedMap(doc).get(id)
  return entry ? toListed(doc, entry) : null
}

export function listDocument(
  doc: Y.Doc,
  type: ListedType,
  title: string,
  writerId: string,
  folder: string | null = null,
  icon: string = DEFAULT_ICONS[type],
  base?: Base,
  id: string = makeId(),
): ListedDocument {
  const last = listChildren(doc, folder).at(-1)?.order ?? null
  const now = Date.now()
  const listed: ListedDocument = {
    id,
    type,
    title,
    icon,
    order: keyBetween(last, null),
    folder,
    createdAt: now,
    createdBy: writerId,
    updatedAt: now,
    ...(base ? { base } : {}),
  }

  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    for (const [key, value] of Object.entries(listed)) if (value !== null) entry.set(key, value)
    listedMap(doc).set(listed.id, entry)
  })

  return listed
}

/**
 * List a document that already exists, as a move from another collection does.
 * It keeps its id and goes last at the top, unless it arrives inside a folder
 * that came with it, where it keeps the place it had.
 */
export function adoptListed(doc: Y.Doc, listed: ListedDocument, place?: { folder: string; order: string }): void {
  const last = listChildren(doc, null).filter((other) => other.id !== listed.id).at(-1)?.order ?? null
  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    // The folder it was in belongs to the collection it came from.
    const { folder: _folder, ...kept } = listed
    for (const [key, value] of Object.entries({ ...kept, order: place?.order ?? keyBetween(last, null) })) if (value !== undefined) entry.set(key, value)
    if (place) entry.set('folder', place.folder)
    listedMap(doc).set(listed.id, entry)
  })
}

export function updateListed(doc: Y.Doc, id: string, patch: Partial<ListedDocument>): void {
  const entry = listedMap(doc).get(id)
  if (!entry) return
  doc.transact(() => {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue
      entry.set(key, value)
      settles(doc, 'documents', id, key)
    }
    entry.set('updatedAt', Date.now())
  })
}

/** How often, at most, a listed document is told it changed: the time is shown to the minute. */
export const TOUCH_EVERY_MS = 60_000

/**
 * Record that a listed document changed at `now`. The document and the list
 * that names it are separate rooms, so whoever changes the one says so in the
 * other, and not for every keystroke. Returns whether anything was written.
 */
export function touchListed(doc: Y.Doc, id: string, now = Date.now()): boolean {
  const entry = listedMap(doc).get(id)
  const last = entry?.get('updatedAt')
  if (!entry || (typeof last === 'number' && now - last < TOUCH_EVERY_MS)) return false
  entry.set('updatedAt', now)
  return true
}

export function deleteListed(doc: Y.Doc, id: string): void {
  listedMap(doc).delete(id)
}

/** Put a listed document at `targetIndex` among the documents of `folder`, which may be another folder than the one it is in. */
export function moveListed(doc: Y.Doc, id: string, targetIndex: number, folder?: string | null): void {
  const current = getListed(doc, id)
  if (!current) return
  const target = folder === undefined ? current.folder : folder
  if (target !== null && !foldersMap(doc).has(target)) return
  const order = slot(doc, id, target, targetIndex)
  const entry = listedMap(doc).get(id)!
  doc.transact(() => {
    entry.set('order', order)
    entry.set('folder', target)
    settles(doc, 'documents', id, ...PLACE_KEYS.documents)
  })
}

/**
 * Where a document or a folder sits: the folder it is in and its place among
 * what is there. Its top is stored as null rather than as nothing, so a move
 * to the top made apart from a move into a folder is seen as one of two
 * changes to the same place.
 */
export const PLACE_KEYS = { documents: ['folder', 'order'], folders: ['parent', 'order'] } as const

// Writing a part of something settles a conflict on it, as writing a document's configuration does: whoever writes has seen every candidate this copy holds.
export function settles(doc: Y.Doc, map: string, id: string, ...keys: string[]): void {
  for (const key of keys) clearPlaceConflict(doc, { map, id, key })
}

/** One thing listed inside a folder, or at the top of the collection. */
export type Child = { id: string; order: string } & ({ kind: 'folder'; folder: Folder } | { kind: 'doc'; listed: ListedDocument })

/**
 * What `parent` holds, folders and documents together in one hand-set order.
 * Two entries can carry the same key when they were added on devices that
 * could not see each other, so ties are broken by id.
 */
export function listChildren(doc: Y.Doc, parent: string | null): Child[] {
  const children: Child[] = [
    ...listFolders(doc)
      .filter((folder) => folder.parent === parent)
      .map((folder) => ({ kind: 'folder' as const, id: folder.id, order: folder.order, folder })),
    ...listedDocuments(doc)
      .filter((listed) => listed.folder === parent)
      .map((listed) => ({ kind: 'doc' as const, id: listed.id, order: listed.order, listed })),
  ]
  return children.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : 1))
}

/** The order key that puts `id` at `targetIndex` among the other children of `parent`. */
function slot(doc: Y.Doc, id: string, parent: string | null, targetIndex: number): string {
  const others = listChildren(doc, parent).filter((child) => child.id !== id)
  const index = Math.max(0, Math.min(targetIndex, others.length))
  const before = index > 0 ? others[index - 1]!.order : null
  // Skip neighbours tied with the one before: no key fits between equal keys.
  const after = others.slice(index).find((child) => before === null || child.order > before)?.order ?? null
  return keyBetween(before, after)
}

export interface Folder {
  id: string
  title: string
  order: string
  /** The folder this one is inside, or null at the top of the collection. */
  parent: string | null
  /**
   * Set when the stored place could not be honoured and the folder is shown at
   * the top instead: `loop` when concurrent moves put folders inside each
   * other, `orphan` when the folder it was in is gone.
   */
  unplaced: 'loop' | 'orphan' | null
}

/**
 * Every folder, with the tree settled the same way on every device: Yjs
 * combines two valid moves into a loop, or keeps a folder inside one deleted
 * meanwhile, so the folder with the lowest id in a loop, and any folder whose
 * parent is missing, is shown at the top and marked unplaced until someone moves it.
 */
export function listFolders(doc: Y.Doc): Folder[] {
  const folders: Folder[] = []
  for (const [id, entry] of foldersMap(doc)) {
    const order = entry.get('order')
    if (typeof order !== 'string') continue
    const title = entry.get('title')
    const parent = entry.get('parent')
    folders.push({ id, order, title: typeof title === 'string' ? title : '', parent: typeof parent === 'string' ? parent : null, unplaced: null })
  }
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  for (const folder of folders) {
    if (folder.parent !== null && !byId.has(folder.parent)) {
      folder.parent = null
      folder.unplaced = 'orphan'
    }
  }
  const settled = new Set<string>()
  for (const start of folders) {
    const path: string[] = []
    let current: Folder | undefined = start
    while (current && !settled.has(current.id) && !path.includes(current.id)) {
      path.push(current.id)
      current = current.parent === null ? undefined : byId.get(current.parent)
    }
    if (current && !settled.has(current.id)) {
      const loop = path.slice(path.indexOf(current.id))
      const lifted = byId.get(loop.reduce((lowest, id) => (id < lowest ? id : lowest)))!
      lifted.parent = null
      lifted.unplaced = 'loop'
    }
    for (const id of path) settled.add(id)
  }
  return folders.sort(byOrder)
}

export function createFolder(doc: Y.Doc, title: string, parent: string | null = null): Folder {
  if (parent !== null && !foldersMap(doc).has(parent)) parent = null
  const last = listChildren(doc, parent).at(-1)?.order ?? null
  const folder: Folder = { id: makeId(), title, order: keyBetween(last, null), parent, unplaced: null }
  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    entry.set('title', title)
    entry.set('order', folder.order)
    if (parent !== null) entry.set('parent', parent)
    foldersMap(doc).set(folder.id, entry)
  })
  return folder
}

export function renameFolder(doc: Y.Doc, id: string, title: string): void {
  const entry = foldersMap(doc).get(id)
  if (!entry) return
  doc.transact(() => {
    entry.set('title', title)
    settles(doc, 'folders', id, 'title')
  })
}

/**
 * Put a folder at `targetIndex` among the folders inside `parent`. A move into
 * itself or a folder inside it is refused and returns false.
 */
export function moveFolder(doc: Y.Doc, id: string, parent: string | null, targetIndex: number): boolean {
  const folders = listFolders(doc)
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  if (!byId.has(id) || (parent !== null && !byId.has(parent))) return false
  for (let at = parent; at !== null; at = byId.get(at)!.parent) if (at === id) return false
  const order = slot(doc, id, parent, targetIndex)
  const entry = foldersMap(doc).get(id)!
  doc.transact(() => {
    entry.set('order', order)
    entry.set('parent', parent)
    settles(doc, 'folders', id, ...PLACE_KEYS.folders)
  })
  return true
}

/**
 * Remove a folder and keep what was in it: its folders and documents move up
 * to where it was. Deleting a document is a separate, deliberate act.
 */
export function deleteFolder(doc: Y.Doc, id: string): void {
  const folder = listFolders(doc).find((each) => each.id === id)
  if (!folder) return
  doc.transact(() => {
    for (const [childId, entry] of foldersMap(doc)) {
      if (childId === id || entry.get('parent') !== id) continue
      entry.set('parent', folder.parent)
    }
    for (const entry of listedMap(doc).values()) {
      if (entry.get('folder') !== id) continue
      entry.set('folder', folder.parent)
    }
    foldersMap(doc).delete(id)
  })
}

/** A folder with every folder and document under it, at any depth. Each folder comes after the one it is inside. */
export function folderContents(doc: Y.Doc, id: string): { folders: Folder[]; documents: ListedDocument[] } {
  const every = listFolders(doc)
  const root = every.find((folder) => folder.id === id)
  if (!root) return { folders: [], documents: [] }
  const folders = [root]
  for (let at = 0; at < folders.length; at += 1) folders.push(...every.filter((folder) => folder.parent === folders[at]!.id))
  const inside = new Set(folders.map((folder) => folder.id))
  return { folders, documents: listedDocuments(doc).filter((listed) => listed.folder !== null && inside.has(listed.folder)) }
}

/**
 * Recreate folders taken from another collection, as `folderContents` lists
 * them: the first goes last at the top, and the rest keep their names, nesting
 * and order beneath it. Returns the id each one has here, by the id it had there.
 */
export function plantFolders(doc: Y.Doc, folders: Folder[]): Map<string, string> {
  const ids = new Map<string, string>()
  const [root, ...rest] = folders
  if (!root) return ids
  ids.set(root.id, createFolder(doc, root.title).id)
  doc.transact(() => {
    for (const folder of rest) {
      const parent = folder.parent === null ? undefined : ids.get(folder.parent)
      if (!parent) continue
      const id = makeId()
      const entry = new Y.Map<unknown>()
      entry.set('title', folder.title)
      entry.set('order', folder.order)
      entry.set('parent', parent)
      foldersMap(doc).set(id, entry)
      ids.set(folder.id, id)
    }
  })
  return ids
}

/** A template someone saved from a document of this collection, offered to everyone in it. */
export interface CustomTemplate {
  id: string
  title: string
  icon: string
  /** The plain kind it is a customized version of. */
  base: Base
  /** The document's structure and blocks as JSON. It holds no data, so the list stays small. */
  structure: string
  order: string
}

function templatesMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>('templates')
}

export function listTemplates(doc: Y.Doc): CustomTemplate[] {
  const templates: CustomTemplate[] = []
  for (const [id, entry] of templatesMap(doc)) {
    const base = BASES.find((each) => each === entry.get('base'))
    const structure = entry.get('structure')
    const order = entry.get('order')
    if (!base || typeof structure !== 'string' || typeof order !== 'string') continue
    templates.push({ id, base, structure, order, title: (entry.get('title') as string) || 'Untitled', icon: (entry.get('icon') as string) || DEFAULT_ICONS.document })
  }
  return templates.sort(byOrder)
}

export function saveTemplate(doc: Y.Doc, input: { id?: string; title: string; icon: string; base: Base; structure: string }): CustomTemplate {
  const template: CustomTemplate = { id: makeId(), ...input, order: keyBetween(listTemplates(doc).at(-1)?.order ?? null, null) }
  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    for (const [key, value] of Object.entries(template)) if (key !== 'id') entry.set(key, value)
    templatesMap(doc).set(template.id, entry)
  })
  return template
}

export function deleteTemplate(doc: Y.Doc, id: string): void {
  templatesMap(doc).delete(id)
}
