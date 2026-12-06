import * as Y from 'yjs'
import type { CollectionItem } from '../lib/types'
import { adoptItem, createItem, deleteItem, updateItem } from './collection-index'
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

/**
 * Move a document to another collection. The server repoints it first, and the
 * two sidebar lists follow as two writes: a failure between them leaves the
 * document listed twice, never unlisted.
 */
export async function moveDocument(item: CollectionItem, fromIndex: Y.Doc, targetCollectionId: string): Promise<void> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomFor(item.type, item.id))}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ collectionId: targetCollectionId }),
  })
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { error?: string }
    throw new Error(payload.error ?? 'The server refused that.')
  }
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

/** Make a separate document in `targetCollectionId` that starts as a copy of `item`. */
export async function copyDocument(
  item: CollectionItem,
  fromCollectionId: string,
  targetCollectionId: string,
  authorId: string,
): Promise<CollectionItem> {
  const sourceRoom = roomFor(item.type, item.id)
  const indexRoom = indexRoomFor(targetCollectionId)
  const source = acquireDoc(sourceRoom, fromCollectionId)
  const index = acquireDoc(indexRoom, targetCollectionId)
  try {
    await Promise.all([synced(source), synced(index)])
    const created = createItem(index.doc, item.type, `${item.title || 'Untitled'} copy`, authorId)
    updateItem(index.doc, created.id, { icon: item.icon })
    const copyRoom = roomFor(created.type, created.id)
    const copy = acquireDoc(copyRoom, targetCollectionId)
    seedCopy(source.doc, copy.doc)
    releaseDoc(copyRoom)
    return { ...created, icon: item.icon }
  } finally {
    releaseDoc(sourceRoom)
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
