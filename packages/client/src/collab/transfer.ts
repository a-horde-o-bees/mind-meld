import * as Y from 'yjs'
import type { Copying, CopyStart, ReadDocument } from '@mind-meld/core/collab/collection-channel'
import { OFFLINE } from '@mind-meld/core/collab/online'
import type { Base } from '@mind-meld/core/lib/types'
import { DEFAULT_ICONS, shownTitle } from '@mind-meld/core/collab/contents'
import { localCollection, type Beyond, type CollectionChange, type LocalCollection, type ReadTemplate } from '@mind-meld/core/collab/collection-channel'
import { COPY_TOO_LARGE, DOCUMENT_LIMIT, sizeOf } from '@mind-meld/core/collab/fullness'
import { applyTemplate, applyTemplateStructure, inferBase, readTemplateStructure, seedCopy, TEMPLATES, type Template, type TemplateStructure } from '@mind-meld/core/collab/templates'
import { Refused } from '../lib/saving'
import { acquireDoc, forgetDoc, listRoomFor, releaseDoc, roomFor, type DocHandle } from './docs'
import { onlineOf, serverOnline } from './online'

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
 * it on first connecting. A copy is made only online: the server gives it the
 * conflicts it carries, and answers what it starts as.
 */
async function register(room: string, collectionId: string, copying?: Copying): Promise<CopyStart | void> {
  let response: Response
  try {
    response = await fetch(`/api/rooms/${encodeURIComponent(room)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collectionId, ...(copying ? { copying } : {}) }),
    })
  } catch {
    if (copying) throw new Error(OFFLINE)
    return
  }
  if (response.ok) return copying ? ((await response.json()) as { start: CopyStart }).start : undefined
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
export function deviceBeyond(collectionId: string, copiedFrom = collectionId, copiedTitles: 'copy' | 'same' = 'copy'): Beyond {
  return {
    register: (id, copying) => register(roomFor('document', id), collectionId, copying && copying.title !== null ? { ...copying, title: copiedTitles } : copying),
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
  /** What a copy made here without a title is called: its source's title with the copy ending, or as it is, as where a folder is copied with what is under it. */
  copiedTitles?: 'copy' | 'same'
}

/** The channel onto a collection: its list this device holds, and its online side on the server. */
export function contentsOf(list: Y.Doc, changing: Changing): LocalCollection {
  return localCollection(list, {
    role: changing.role ?? 'editor',
    writer: changing.writer ?? '',
    beyond: { ...deviceBeyond(changing.id, changing.copiedFrom, changing.copiedTitles), ...changing.beyond },
    online: { reach: serverOnline, collection: changing.id },
  })
}

/**
 * Move a document to another collection, as one online change: the server
 * moves it, lists it there and unlists it here. Answers it as listed there.
 */
export async function moveDocument(listed: ReadDocument, fromCollectionId: string, targetCollectionId: string): Promise<ReadDocument> {
  const [done] = await onlineOf(fromCollectionId).change([{ op: 'move_document_to', document: listed.id, collection: targetCollectionId }])
  return done && 'documents' in done ? (done.documents[0] ?? listed) : listed
}

/**
 * Move or copy a folder to another collection with every folder and document
 * under it. Either is refused while it is unsettled whether something is
 * inside the folder. A move is one online change, made by the server. A copy makes
 * the folders there first and the documents follow one at a time, so a
 * failure part-way leaves what has not gone yet uncopied. Returns the
 * documents as they are listed in the target.
 */
export async function transferFolder(
  kind: 'move' | 'copy',
  folderId: string,
  fromList: Y.Doc,
  fromCollectionId: string,
  targetCollectionId: string,
  writerId: string,
): Promise<ReadDocument[]> {
  if (kind === 'move') {
    const [done] = await onlineOf(fromCollectionId).change([{ op: 'move_folder_to', folder: folderId, collection: targetCollectionId }])
    return done && 'documents' in done ? done.documents : []
  }
  // Asked of the server's list, so a copy of a folder in which this device has not yet seen a conflict is refused all the same.
  await onlineOf(fromCollectionId).read({ of: 'folder_copy', folder: folderId })
  const room = listRoomFor(targetCollectionId)
  const target = acquireDoc(room, targetCollectionId)
  try {
    await synced(target)
    return await copyFolder(folderId, fromList, fromCollectionId, target.doc, targetCollectionId, writerId)
  } finally {
    releaseDoc(room)
  }
}

/** Copy a folder with what is under it, each folder and document where it stands among the others there. */
async function copyFolder(folderId: string, fromList: Y.Doc, fromCollectionId: string, targetList: Y.Doc, targetCollectionId: string, writerId: string): Promise<ReadDocument[]> {
  const from = contentsOf(fromList, { id: fromCollectionId })
  const into = contentsOf(targetList, { id: targetCollectionId, writer: writerId, copiedFrom: fromCollectionId, copiedTitles: 'same' })
  const root = from.folders().find((folder) => folder.id === folderId)
  if (!root) return []
  // Each folder after the one it is in, each named for the folder it copies.
  const planting: CollectionChange[] = [{ op: 'add_folder', title: shownTitle(root), as: root.id }]
  const documents: { listed: ReadDocument; folder: string; index: number }[] = []
  for (let at = 0; at < planting.length; at += 1) {
    const parent = (planting[at] as { as: string }).as
    from.children(parent).forEach((child, index) => {
      if (child.kind === 'folder') planting.push({ op: 'add_folder', title: shownTitle(child.folder), in: `@${parent}`, as: child.id })
      else documents.push({ listed: child.listed, folder: parent, index })
    })
  }
  const planted = new Map((await into.change(planting)).map((made) => [made.as!, made.id]))
  const arrived: ReadDocument[] = []
  for (const { listed, folder, index } of documents) {
    try {
      arrived.push(await copyInto(into, listed, planted.get(folder)!, index))
    } catch (err) {
      // A copy refused before any of its documents arrived leaves no empty folders looking copied.
      if (err instanceof Refused && arrived.length === 0) await into.change([...planted.values()].reverse().map((id) => ({ op: 'delete_folder', folder: id })))
      throw err
    }
  }
  return arrived
}

/** List a new document through `into` that starts as a copy of what `listed` holds now, called and shown as where it is listed, with any conflict over either. */
async function copyInto(into: LocalCollection, listed: ReadDocument, folder: string | null = null, index?: number): Promise<ReadDocument> {
  const [created] = await into.change([{ op: 'add_document', ...(listed.base ? { base: listed.base } : {}), copy_of: listed.id, in: folder, ...(index === undefined ? {} : { index }) }])
  return into.document(created!.id)!
}

/** Make a separate document in `targetCollectionId` that starts as a copy of `listed`. */
export async function copyDocument(
  listed: ReadDocument,
  fromCollectionId: string,
  targetCollectionId: string,
  writerId: string,
): Promise<ReadDocument> {
  const listRoom = listRoomFor(targetCollectionId)
  const list = acquireDoc(listRoom, targetCollectionId)
  try {
    await synced(list)
    return await copyInto(contentsOf(list.doc, { id: targetCollectionId, writer: writerId, copiedFrom: fromCollectionId }), listed)
  } finally {
    releaseDoc(listRoom)
  }
}

/** What a new document starts from: one of the app's templates, or one saved in its collection, by its id. */
export type Starter = { title: string; icon: string; base: Base; from: { template: Template } | { custom: string } }

export function starterOf(template: Template): Starter {
  return { title: template.title, icon: template.icon, base: template.base, from: { template } }
}

export function starterOfCustom(template: ReadTemplate): Starter {
  return { title: shownTitle(template), icon: template.icon ?? DEFAULT_ICONS.document, base: template.base, from: { custom: template.id } }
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
): Promise<ReadDocument> {
  const contents = contentsOf(list, { id: collectionId, writer: writerId })
  // A custom template is named by its id, so the channel refuses one in conflict.
  const from = { template: 'template' in starter.from ? starter.from.template.key : starter.from.custom }
  const [created] = await contents.change([{ op: 'add_document', title: starter.title, icon: starter.icon, base: starter.base, in: folder, ...from }])
  return contents.document(created!.id)!
}

/** Offer a document's structure and blocks, without its data, as a template to everyone in its collection. */
export async function saveAsTemplate(listed: ReadDocument, collectionId: string, list: Y.Doc): Promise<ReadTemplate> {
  const contents = contentsOf(list, { id: collectionId })
  const [created] = await contents.change([{ op: 'save_custom_template', document: listed.id }])
  return contents.templates().find((template) => template.id === created!.id)!
}
