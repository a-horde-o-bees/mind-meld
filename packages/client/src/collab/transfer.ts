import * as Y from 'yjs'
import type { ListedDocument } from '@mind-meld/document/lib/types'
import type { Base } from '@mind-meld/document/lib/types'
// Moving to another collection changes who can reach a document, which is not a change to either collection's contents.
import { adoptListed, deleteFolder, deleteListed, folderContents, plantFolders } from '@mind-meld/document/collab/collection-list'
import { copyTitle } from '@mind-meld/document/collab/contents'
import { localCollection, type Beyond, type CollectionChange, type LocalCollection, type SavedTemplate } from '@mind-meld/document/collab/collection-channel'
import { COPY_TOO_LARGE, DOCUMENT_LIMIT, sizeOf } from '@mind-meld/document/collab/fullness'
import { applyTemplate, applyTemplateStructure, inferBase, readTemplateStructure, TEMPLATES, type Template, type TemplateStructure } from '@mind-meld/document/collab/templates'
import { Refused } from '../lib/saving'
import { acquireDoc, forgetDoc, listRoomFor, releaseDoc, roomFor, type DocHandle } from './docs'

const SYNC_WAIT_MS = 10_000

/** Copying and saving as a template decide on what the server holds, so neither works from the local cache alone. */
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

/** Read a document as the server holds it, and let it go. */
async function reading<T>(id: string, collectionId: string, read: (doc: Y.Doc) => T): Promise<T> {
  const room = roomFor('document', id)
  const handle = acquireDoc(room, collectionId)
  try {
    await synced(handle)
    return read(handle.doc)
  } finally {
    releaseDoc(room)
  }
}

/** Write a new document's starting contents into it as this device holds it. */
function filling(id: string, collectionId: string, fill: (doc: Y.Doc) => void): void {
  const room = roomFor('document', id)
  fill(acquireDoc(room, collectionId).doc)
  releaseDoc(room)
}

/**
 * What a change to a collection's contents reaches beyond its list, from this
 * device: the server, which registers a new document and removes a deleted
 * one, and the documents themselves, read and written as this device holds
 * them. `copiedFrom` is the collection a copied document is in.
 */
export function deviceBeyond(collectionId: string, copiedFrom = collectionId): Beyond {
  return {
    register: (id) => register(roomFor('document', id), collectionId),
    copy: (source) =>
      reading(source, copiedFrom, (doc) => {
        if (sizeOf(doc).wouldPass(0, DOCUMENT_LIMIT)) throw new Error(COPY_TOO_LARGE)
        return Y.encodeStateAsUpdate(doc)
      }),
    template: (source) => reading(source, collectionId, (doc) => ({ structure: JSON.stringify(readTemplateStructure(doc)), base: inferBase(doc) })),
    // Written locally before the document is first opened: a template's fixed ids make that safe without the server.
    fill: {
      template: async (id, key) => filling(id, collectionId, (doc) => applyTemplate(doc, TEMPLATES.find((each) => each.key === key)!)),
      structure: async (id, structure) => filling(id, collectionId, (doc) => applyTemplateStructure(doc, JSON.parse(structure) as TemplateStructure)),
      contents: async (id, contents) => filling(id, collectionId, (doc) => seedCopy(contents, doc)),
    },
    // Both on the server and in this browser's cache, so a deleted document cannot reappear from an offline copy.
    remove: async (id) => {
      const room = roomFor('document', id)
      await fetch(`/api/rooms/${encodeURIComponent(room)}`, { method: 'DELETE' }).catch(() => {})
      await forgetDoc(room).catch(() => {})
    },
  }
}

/** Who changes a collection here: the collection, with this account's role in it, and the account. */
export interface Changing {
  id: string
  role?: 'editor' | 'reader'
  writer?: string
  /** What to reach beyond the list in place of what `deviceBeyond` reaches. */
  beyond?: Partial<Beyond>
  copiedFrom?: string
}

/** The channel onto a collection's list this device holds. */
export function contentsOf(list: Y.Doc, changing: Changing): LocalCollection {
  return localCollection(list, {
    role: changing.role ?? 'editor',
    writer: changing.writer ?? '',
    beyond: { ...deviceBeyond(changing.id, changing.copiedFrom), ...changing.beyond },
  })
}

/** Fill a new, empty document with everything a copied one held, as `Beyond.copy` read it. The two share no room, so they never sync again. */
export function seedCopy(contents: Uint8Array, target: Y.Doc): void {
  Y.applyUpdate(target, contents)
}

/** Have the server hand a document to another collection. Until it has, that collection's members cannot open it. */
async function repoint(listed: ListedDocument, targetCollectionId: string): Promise<void> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomFor(listed.type, listed.id))}`, {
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
export async function moveDocument(listed: ListedDocument, fromList: Y.Doc, targetCollectionId: string): Promise<void> {
  await repoint(listed, targetCollectionId)
  const room = listRoomFor(targetCollectionId)
  const target = acquireDoc(room, targetCollectionId)
  try {
    await synced(target)
    adoptListed(target.doc, listed)
    deleteListed(fromList, listed.id)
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
  fromList: Y.Doc,
  fromCollectionId: string,
  targetCollectionId: string,
  writerId: string,
): Promise<ListedDocument[]> {
  const room = listRoomFor(targetCollectionId)
  const target = acquireDoc(room, targetCollectionId)
  try {
    await synced(target)
    if (kind === 'copy') return await copyFolder(folderId, fromList, fromCollectionId, target.doc, targetCollectionId, writerId)
    const { folders, documents } = folderContents(fromList, folderId)
    const ids = plantFolders(target.doc, folders)
    const arrived: ListedDocument[] = []
    for (const listed of documents) {
      const place = { folder: ids.get(listed.folder!)!, order: listed.order }
      await repoint(listed, targetCollectionId)
      adoptListed(target.doc, listed, place)
      deleteListed(fromList, listed.id)
      arrived.push({ ...listed, ...place })
    }
    // Deepest first, so no folder is lifted out of one that is about to go.
    for (const folder of [...folders].reverse()) deleteFolder(fromList, folder.id)
    return arrived
  } finally {
    releaseDoc(room)
  }
}

/** Copy a folder with what is under it, each folder and document where it stands among the others there. */
async function copyFolder(folderId: string, fromList: Y.Doc, fromCollectionId: string, targetList: Y.Doc, targetCollectionId: string, writerId: string): Promise<ListedDocument[]> {
  const from = contentsOf(fromList, { id: fromCollectionId })
  const into = contentsOf(targetList, { id: targetCollectionId, writer: writerId, copiedFrom: fromCollectionId })
  const root = from.folders().find((folder) => folder.id === folderId)
  if (!root) return []
  // Each folder after the one it is in, each named for the folder it copies.
  const planting: CollectionChange[] = [{ op: 'add_folder', title: root.title || 'Untitled', as: root.id }]
  const documents: { listed: ListedDocument; folder: string; index: number }[] = []
  for (let at = 0; at < planting.length; at += 1) {
    const parent = (planting[at] as { as: string }).as
    from.children(parent).forEach((child, index) => {
      if (child.kind === 'folder') planting.push({ op: 'add_folder', title: child.folder.title || 'Untitled', in: `@${parent}`, as: child.id })
      else documents.push({ listed: child.listed, folder: parent, index })
    })
  }
  const planted = new Map((await into.change(planting)).map((made) => [made.as!, made.id]))
  const arrived: ListedDocument[] = []
  for (const { listed, folder, index } of documents) {
    try {
      arrived.push(await copyInto(into, listed, listed.title || 'Untitled', planted.get(folder)!, index))
    } catch (err) {
      // A copy refused before any of its documents arrived leaves no empty folders looking copied.
      if (err instanceof Refused && arrived.length === 0) await into.change([...planted.values()].reverse().map((id) => ({ op: 'delete_folder', folder: id })))
      throw err
    }
  }
  return arrived
}

/** List a new document through `into` that starts as a copy of what `listed` holds now. */
async function copyInto(into: LocalCollection, listed: ListedDocument, title: string, folder: string | null = null, index?: number): Promise<ListedDocument> {
  const [created] = await into.change([
    { op: 'add_document', title, icon: listed.icon, ...(listed.base ? { base: listed.base } : {}), copy_of: listed.id, in: folder, ...(index === undefined ? {} : { index }) },
  ])
  return into.document(created!.id)!
}

/** Make a separate document in `targetCollectionId` that starts as a copy of `listed`. */
export async function copyDocument(
  listed: ListedDocument,
  fromCollectionId: string,
  targetCollectionId: string,
  writerId: string,
): Promise<ListedDocument> {
  const listRoom = listRoomFor(targetCollectionId)
  const list = acquireDoc(listRoom, targetCollectionId)
  try {
    await synced(list)
    return await copyInto(contentsOf(list.doc, { id: targetCollectionId, writer: writerId, copiedFrom: fromCollectionId }), listed, copyTitle(listed.title))
  } finally {
    releaseDoc(listRoom)
  }
}

/** What a new document starts from: one of the app's templates, or one saved in its collection. */
export type Starter = { title: string; icon: string; base: Base; from: { template: Template } | { structure: string } }

export function starterOf(template: Template): Starter {
  return { title: template.title, icon: template.icon, base: template.base, from: { template } }
}

export function starterOfSaved(template: SavedTemplate): Starter {
  return { title: template.title, icon: template.icon, base: template.base, from: { structure: template.structure } }
}

/**
 * Make a document that already has its template, so nothing is ever
 * listed without one.
 */
export async function createDocument(
  list: Y.Doc,
  collectionId: string,
  starter: Starter,
  writerId: string,
  folder: string | null = null,
): Promise<ListedDocument> {
  const contents = contentsOf(list, { id: collectionId, writer: writerId })
  const from = 'template' in starter.from ? { template: starter.from.template.key } : { structure: starter.from.structure }
  const [created] = await contents.change([{ op: 'add_document', title: starter.title, icon: starter.icon, base: starter.base, in: folder, ...from }])
  return contents.document(created!.id)!
}

/** Offer a document's structure and blocks, without its data, as a template to everyone in its collection. */
export async function saveAsTemplate(listed: ListedDocument, collectionId: string, list: Y.Doc): Promise<SavedTemplate> {
  const contents = contentsOf(list, { id: collectionId })
  const [created] = await contents.change([{ op: 'save_template', document: listed.id }])
  return contents.templates().find((template) => template.id === created!.id)!
}
