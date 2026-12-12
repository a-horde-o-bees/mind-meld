import * as Y from 'yjs'
import type { CollectionItem } from '@mind-meld/document/lib/types'
import type { Base } from '@mind-meld/document/lib/types'
import { adoptItem, createItem, deleteFolder, deleteItem, folderContents, plantFolders, saveTemplate, updateItem, type SavedTemplate } from '@mind-meld/document/collab/collection-index'
import { applyShape, applyTemplate, inferBase, readShape, type Shape, type Template } from '@mind-meld/document/collab/templates'
import { COPY_TOO_LARGE, DOCUMENT_LIMIT, sizeOf } from '@mind-meld/document/collab/fullness'
import { Refused } from '../lib/saving'
import { acquireDoc, indexRoomFor, makeId, releaseDoc, roomFor, type DocHandle } from './docs'

const SYNC_WAIT_MS = 10_000

/** Both moving and copying decide on what the server holds, so neither works from the local cache alone. */
async function synced(handle: DocHandle): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The server could not be reached. Try again when you are online.')), SYNC_WAIT_MS)
  })
  try {
    await Promise.race([handle.whenSynced, late])
  } finally {
    clearTimeout(timer)
  }
}

/** Fill a new, empty document with everything `source` holds now. The two share no room, so they never sync again. */
export function seedCopy(source: Y.Doc, target: Y.Doc): void {
  Y.applyUpdate(target, Y.encodeStateAsUpdate(source))
}

/** Have the server hand a document to another collection. Until it has, that collection's members cannot open it. */
async function repoint(item: CollectionItem, targetCollectionId: string): Promise<void> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomFor(item.type, item.id))}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ collectionId: targetCollectionId }),
  })
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { error?: string }
    throw new Error(payload.error ?? 'The server refused that.')
  }
}

/**
 * Register a new document in its collection before anything lists it, so a
 * collection that has no room for it refuses it, saying why, and nothing is
 * left looking made. Offline, it is made all the same, and its room registers
 * it on first connecting.
 */
async function register(room: string, collectionId: string): Promise<void> {
  let response: Response
  try {
    response = await fetch(`/api/rooms/${encodeURIComponent(room)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collectionId }),
    })
  } catch {
    return
  }
  if (response.ok) return
  const payload = (await response.json().catch(() => ({}))) as { error?: string }
  if (response.status === 409 && payload.error) throw new Refused(payload.error, collectionId)
  throw new Error(payload.error ?? 'The server refused that.')
}

/**
 * Move a document to another collection. The server repoints it first, and the
 * two sidebar lists follow as two writes: a failure between them leaves the
 * document listed twice, never unlisted.
 */
export async function moveDocument(item: CollectionItem, fromIndex: Y.Doc, targetCollectionId: string): Promise<void> {
  await repoint(item, targetCollectionId)
  const room = indexRoomFor(targetCollectionId)
  const target = acquireDoc(room, targetCollectionId)
  try {
    await synced(target)
    adoptItem(target.doc, item)
    deleteItem(fromIndex, item.id)
  } finally {
    releaseDoc(room)
  }
}

/**
 * Move or copy a folder to another collection with every folder and document
 * under it. The folders are made there first and the documents follow one at a
 * time, so a failure part-way leaves what has not gone yet where it was. A
 * moved folder is removed from its old collection only once it is empty.
 * Returns the documents as they are listed in the target.
 */
export async function transferFolder(
  kind: 'move' | 'copy',
  folderId: string,
  fromIndex: Y.Doc,
  fromCollectionId: string,
  targetCollectionId: string,
  authorId: string,
): Promise<CollectionItem[]> {
  const room = indexRoomFor(targetCollectionId)
  const target = acquireDoc(room, targetCollectionId)
  try {
    await synced(target)
    const { folders, items } = folderContents(fromIndex, folderId)
    const ids = plantFolders(target.doc, folders)
    const arrived: CollectionItem[] = []
    for (const item of items) {
      const place = { folder: ids.get(item.folder!)!, order: item.order }
      if (kind === 'move') {
        await repoint(item, targetCollectionId)
        adoptItem(target.doc, item, place)
        deleteItem(fromIndex, item.id)
        arrived.push({ ...item, ...place })
      } else {
        try {
          arrived.push(await copyInto(target.doc, item, fromCollectionId, targetCollectionId, authorId, item.title, place))
        } catch (err) {
          // A copy refused before any of its documents arrived leaves no empty folders looking copied.
          if (err instanceof Refused && arrived.length === 0) for (const planted of [...ids.values()].reverse()) deleteFolder(target.doc, planted)
          throw err
        }
      }
    }
    // Deepest first, so no folder is lifted out of one that is about to go.
    if (kind === 'move') for (const folder of [...folders].reverse()) deleteFolder(fromIndex, folder.id)
    return arrived
  } finally {
    releaseDoc(room)
  }
}

/** List a new document in `index` and fill it with what `item` holds now. */
async function copyInto(
  index: Y.Doc,
  item: CollectionItem,
  fromCollectionId: string,
  targetCollectionId: string,
  authorId: string,
  title: string,
  place?: { folder: string; order: string },
): Promise<CollectionItem> {
  const sourceRoom = roomFor(item.type, item.id)
  const source = acquireDoc(sourceRoom, fromCollectionId)
  try {
    await synced(source)
    if (sizeOf(source.doc).wouldPass(0, DOCUMENT_LIMIT)) throw new Error(COPY_TOO_LARGE)
    const id = makeId()
    await register(roomFor(item.type, id), targetCollectionId)
    const created = createItem(index, item.type, title, authorId, place?.folder ?? null, item.icon, item.base, id)
    if (place) updateItem(index, created.id, { order: place.order })
    const copyRoom = roomFor(created.type, created.id)
    const copy = acquireDoc(copyRoom, targetCollectionId)
    seedCopy(source.doc, copy.doc)
    releaseDoc(copyRoom)
    return { ...created, ...(place ? { order: place.order } : {}) }
  } finally {
    releaseDoc(sourceRoom)
  }
}

/** Make a separate document in `targetCollectionId` that starts as a copy of `item`. */
export async function copyDocument(
  item: CollectionItem,
  fromCollectionId: string,
  targetCollectionId: string,
  authorId: string,
): Promise<CollectionItem> {
  const indexRoom = indexRoomFor(targetCollectionId)
  const index = acquireDoc(indexRoom, targetCollectionId)
  try {
    await synced(index)
    return await copyInto(index.doc, item, fromCollectionId, targetCollectionId, authorId, `${item.title || 'Untitled'} copy`)
  } finally {
    releaseDoc(indexRoom)
  }
}

/** What a new document starts from: one of the app's starting shapes, or one saved in its collection. */
export type Starter = { title: string; icon: string; base: Base; from: { template: Template } | { shape: string } }

export function starterOf(template: Template): Starter {
  return { title: template.title, icon: template.icon, base: template.base, from: { template } }
}

export function starterOfSaved(template: SavedTemplate): Starter {
  return { title: template.title, icon: template.icon, base: template.base, from: { shape: template.shape } }
}

/**
 * Make a document that already has its starting shape, so nothing is ever
 * listed without one. The shape is written locally before the document is
 * first opened; its fixed ids make that safe to do without the server.
 */
export async function createDocument(
  index: Y.Doc,
  collectionId: string,
  starter: Starter,
  authorId: string,
  folder: string | null = null,
): Promise<CollectionItem> {
  const id = makeId()
  await register(roomFor('doc', id), collectionId)
  const created = createItem(index, 'doc', starter.title, authorId, folder, starter.icon, starter.base, id)
  const room = roomFor(created.type, created.id)
  const doc = acquireDoc(room, collectionId).doc
  if ('template' in starter.from) applyTemplate(doc, starter.from.template)
  else applyShape(doc, JSON.parse(starter.from.shape) as Shape)
  releaseDoc(room)
  return created
}

/** Offer a document's structure and blocks, without its data, as a template to everyone in its collection. */
export async function saveAsTemplate(item: CollectionItem, collectionId: string, index: Y.Doc): Promise<SavedTemplate> {
  const room = roomFor(item.type, item.id)
  const source = acquireDoc(room, collectionId)
  try {
    await synced(source)
    return saveTemplate(index, { title: item.title || 'Untitled', icon: item.icon, base: item.base ?? inferBase(source.doc), shape: JSON.stringify(readShape(source.doc)) })
  } finally {
    releaseDoc(room)
  }
}
