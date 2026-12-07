import * as Y from 'yjs'
import type { CollectionItem } from '../lib/types'
import { adoptItem, createItem, deleteFolder, deleteItem, folderContents, plantFolders, updateItem } from './collection-index'
import { applyTemplate, type Template } from './templates'
import { acquireDoc, indexRoomFor, releaseDoc, roomFor, type DocHandle } from './docs'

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
        arrived.push(await copyInto(target.doc, item, fromCollectionId, targetCollectionId, authorId, item.title, place))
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
    const created = createItem(index, item.type, title, authorId, place?.folder ?? null, item.icon)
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

/**
 * Make a document that already has its starting shape, so nothing is ever
 * listed without one. The shape is written locally before the document is
 * first opened; its fixed field ids make that safe to do without the server.
 */
export function createDocument(
  index: Y.Doc,
  collectionId: string,
  template: Template,
  authorId: string,
  folder: string | null = null,
): CollectionItem {
  const created = createItem(index, 'doc', template.title, authorId, folder, template.icon)
  const room = roomFor(created.type, created.id)
  applyTemplate(acquireDoc(room, collectionId).doc, template)
  releaseDoc(room)
  return created
}
