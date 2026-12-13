import type * as Y from 'yjs'
import type { ListedDocument } from '../lib/types'
import { LAST_EDITOR_LEAVING } from '../lib/delete-prompt'
import { makeId } from '../lib/id'
import { adoptListed, deleteFolder, deleteListed, folderContents, getListed, listFolders, PLACE_KEYS, plantFolders, type Folder } from './collection-list'
import { conflictsHeld, dropConflicts, type CarriedConflict } from './contents-conflicts'
import { readDocument, refuseUnsettledIn, type ContentsWhatIf, type ReadDocument } from './contents'
import type { CollectionHistoryPage } from './collection-history'
import { OperationError, type Accepting } from './operations'

/**
 * The online kind of operation on a collection: what changes who can reach
 * it and what it keeps, made only with a connection, as a request the server
 * answers at once. A collection's contents are the other kind, changed in its
 * list on the device (`contents.ts`); the channel takes both
 * (`collection-channel.ts`), one kind to a list. Who carries an online list
 * out, and how, is whoever builds the channel's (`Online`).
 */

export type Role = 'editor' | 'reader'

/**
 * A change made online to one collection. `member` is an account id;
 * `document` and `folder` are as the collection's list names them. A change
 * that replaces a value says, as `was`, the value it expects to replace: one
 * without it is refused, and so is one made against a value someone has since
 * changed, each saying what the value is now.
 */
export type OnlineChange =
  /** `was` is the name the collection is expected to have. */
  | { op: 'rename_collection'; name: string; was: string }
  /** How many days every document in the collection keeps its history, `was` the number it is expected to keep now. Keeping fewer discards what is older, so it is held until accepted. */
  | { op: 'keep_history'; days: number; was: number }
  /** Invite an address, which joins or declines. Inviting it again adds the sender to who invited it and leaves the role it offers as it is. Inviting a member changes nothing, and answers as any invite does. */
  | { op: 'invite'; email: string; role: Role }
  /** `invite` is the id the members read gives a waiting invite. */
  | { op: 'cancel_invite'; invite: string }
  /** `was` is the role the invite is expected to offer. */
  | { op: 'change_invite_role'; invite: string; role: Role; was: Role }
  /** `was` is the role the member is expected to have. */
  | { op: 'change_role'; member: string; role: Role; was: Role }
  /** Removing oneself is leaving, which deletes the collection when one is its last editor, and is held until accepted then. */
  | { op: 'remove_member'; member: string }
  /** Accept the invite this account has to the collection. */
  | { op: 'join' }
  | { op: 'decline' }
  | { op: 'delete_collection' }
  /** Move a document to another collection, keeping its id and everything in it. */
  | { op: 'move_document_to'; document: string; collection: string }
  /** Move a folder, with every folder and document under it, to another collection. */
  | { op: 'move_folder_to'; folder: string; collection: string }
  /** Discard a document's history made before an instant, in milliseconds since 1970 began in UTC. */
  | { op: 'discard_history'; document: string; before: number }

export type OnlineOp = OnlineChange['op']

export const ONLINE_OPS: readonly OnlineOp[] = [
  'rename_collection',
  'keep_history',
  'invite',
  'cancel_invite',
  'change_invite_role',
  'change_role',
  'remove_member',
  'join',
  'decline',
  'delete_collection',
  'move_document_to',
  'move_folder_to',
  'discard_history',
]

export const isOnlineOp = (op: unknown): op is OnlineOp => typeof op === 'string' && (ONLINE_OPS as readonly string[]).includes(op)

/** What one change of an online list did, where its caller needs to know. */
export type OnlineDone =
  | { change: number; op: 'keep_history'; days: number }
  /** `deleted` when it was the last editor leaving, and the collection went with them. */
  | { change: number; op: 'remove_member'; deleted?: true }
  /** The documents as they are now listed in the collection they went to. */
  | { change: number; op: 'move_document_to' | 'move_folder_to'; documents: ReadDocument[] }
  /** `underway` while part of the discard is still to be carried out: the same change made again carries out more. */
  | { change: number; op: 'discard_history'; storedBefore: number; storedAfter: number; underway?: true }
  | { change: number; op: Exclude<OnlineOp, 'keep_history' | 'remove_member' | 'move_document_to' | 'move_folder_to' | 'discard_history'> }

/** Something read online about one collection. */
export type OnlineRead =
  | { of: 'members' }
  | { of: 'history_days' }
  /** What each document stores and the collection's total and limit. */
  | { of: 'storage' }
  /** What a document stores and what its history adds each day. */
  | { of: 'history_sizes'; document: string }
  /** The collection's history, every change to its contents and every change made online, newest first, a page at a time: `cursor` is the `next` the page before answered. */
  | { of: 'history'; cursor?: string; limit?: number }
  /** What a copy of a folder takes, as the collection's list on the server holds it, by id: refused while it is unsettled whether something is inside the folder. */
  | { of: 'folder_copy'; folder: string }

export interface Member {
  userId: string
  name: string
  /** Only on the member who reads it: nobody is shown another's address. */
  email?: string
  image: string | null
  role: Role
}

/** An invite as the collection's members see it. */
export interface Invite {
  id: string
  /** Only for a member who invited the address: nobody else is shown it. */
  email?: string
  role: Role
  /** The names of the members who invited the address, first inviter first. */
  invitedBy: string[]
}

/** What a document's room answers for its history. */
export interface HistorySizes {
  stored: number
  contents: number
  /** Each UTC day, oldest first: what a discard before `start` frees, and what the day's history adds. Null until measured. */
  days: { day: string; start: number; frees: number | null; bytes: number | null }[]
  /** True once nothing more will be measured: a day still null then never will be, as for a document too large to measure it. */
  complete: boolean
}

export interface CollectionStorage {
  used: number
  limit: number
  documents: { room: string; bytes: number }[]
}

/**
 * Who an invite was for, as the record answers it: the member who joined by
 * it, once one has; until then only its id, with its address only for a
 * member who invited it while it still waits.
 */
export type OnlineChangeRecordInvite = { member: string } | { invite: string; email?: string }

/** A collection a move names, with its name only for a member of it. */
export interface OnlineChangeRecordCollection {
  id: string
  name?: string
}

/**
 * One online change as the collection's record answers it: when it was made,
 * the writer who made it, as a document's history names writers, and what it
 * changed, `was` beside what replaced it. `member` is an account id, and
 * `documents` and `folders` are as the collection's lists name them.
 */
export type OnlineChangeRecord = { id: number; at: number; writer: string } & (
  | { op: 'make_collection' }
  | { op: 'rename_collection'; was: string; name: string }
  | { op: 'keep_history'; was: number; days: number }
  /** `again` where the address was already invited, and the writer invited it too. */
  | { op: 'invite'; invited: OnlineChangeRecordInvite; role: Role; again?: true }
  | { op: 'change_invite_role'; invited: OnlineChangeRecordInvite; was: Role; role: Role }
  | { op: 'cancel_invite'; invited: OnlineChangeRecordInvite; role: Role }
  | { op: 'join'; invited: OnlineChangeRecordInvite; role: Role }
  | { op: 'decline'; invited: OnlineChangeRecordInvite }
  | { op: 'change_role'; member: string; was: Role; role: Role }
  /** The member removing themselves is their leaving. */
  | { op: 'remove_member'; member: string; role: Role }
  /** Recorded in both collections: `to` in the one they left, `from` in the one they came to. */
  | ({ op: 'move_document_to' | 'move_folder_to'; documents: string[]; folders: string[] } & ({ to: OnlineChangeRecordCollection } | { from: OnlineChangeRecordCollection }))
)

export type OnlineAnswer<R extends OnlineRead> = R extends { of: 'members' }
  ? { members: Member[]; invites: Invite[] }
  : R extends { of: 'history_days' }
    ? { days: number }
    : R extends { of: 'storage' }
      ? CollectionStorage
      : R extends { of: 'history' }
        ? CollectionHistoryPage
        : R extends { of: 'folder_copy' }
          ? { folders: string[]; documents: string[] }
          : HistorySizes

export interface CollectionSummary {
  id: string
  name: string
  role: Role
  personal: boolean
  /** This account's own sidebar position for the collection; null until placed. */
  order: string | null
}

/** A collection this account is invited to and has neither joined nor declined. */
export interface ReceivedInvite {
  collectionId: string
  name: string
  role: Role
  /** Who invited the account, first inviter first; empty where every one of them has deleted their account. */
  invitedBy: string[]
}

/**
 * Where online operations are carried out, as whoever builds the channel
 * reaches it: the server from a device, the database and the rooms in the
 * Worker. Making a collection, and what collections an account has, belong to
 * no one collection, and are offered here beside the channel.
 */
export interface Online {
  /** Make a list of online changes to one collection, all checked before any is made; a refusal throws an `OperationError`, a list held until accepted a `NeedsAccepting`. */
  change(collection: string, changes: unknown[], accepting: Accepting): Promise<OnlineDone[]>
  whatIf(collection: string, changes: unknown[]): Promise<ContentsWhatIf>
  read<R extends OnlineRead>(collection: string, read: R): Promise<OnlineAnswer<R>>
  /** The collections the account belongs to, personal one first, and the invites waiting for it. */
  collections(): Promise<{ collections: CollectionSummary[]; invites: ReceivedInvite[] }>
  make(name: string): Promise<CollectionSummary>
}

export const OFFLINE = 'The server could not be reached. Try again when you are online.'
export const MIXED = 'A list cannot mix changes to the collection’s contents with changes made online: send them as two lists.'
export const DISCARD_BEFORE = 'Say before when to discard history, as milliseconds since 1970 began in UTC.'
export { LAST_EDITOR_LEAVING }

const ALONE: Partial<Record<OnlineOp, string>> = {
  delete_collection: 'Deleting a collection',
  join: 'Joining a collection',
  decline: 'Declining an invite',
}

/**
 * Why an online change has to be sent in a list of its own, or null where it
 * can share one: what follows it would act on a collection it has just
 * deleted, left or not yet joined. `self` is the account making the list.
 */
export function madeAlone(change: Record<string, unknown>, self: string): string | null {
  const what = change.op === 'remove_member' && change.member === self ? 'Leaving a collection' : ALONE[change.op as OnlineOp]
  return what === undefined ? null : `${what} is sent on its own, in a list with nothing else.`
}

/** Which kind a list's changes are, or `mixed` where it holds both. A change that names no known operation is taken as a contents one, which says so when made. */
export function kindOf(changes: unknown[]): 'contents' | 'online' | 'mixed' {
  const online = changes.map((change) => isOnlineOp(typeof change === 'object' && change !== null ? (change as { op?: unknown }).op : undefined))
  if (online.every(Boolean)) return 'online'
  return online.some(Boolean) ? 'mixed' : 'contents'
}

/**
 * What a move to another collection takes from the list it leaves: a
 * document, or a folder with every folder and document under it, each folder
 * after the one it is in, and what is kept in conflict over each, as it is
 * stored. Where the document or folder moved sits is not among it: the move
 * gives it a place, which settles that.
 */
export interface Moving {
  folders: Folder[]
  documents: ListedDocument[]
  conflicts?: CarriedConflict[]
}

/** The parts of a thing a move carries the conflicts of: everything but where the thing moved itself sits. */
const carriedParts = (moved: string) => ({ map, id, key }: { map: string; id: string; key: string }) =>
  map === 'documents' ? ['title', 'icon', ...(id === moved ? [] : PLACE_KEYS.documents)].includes(key) : map === 'folders' && ['title', ...(id === moved ? [] : PLACE_KEYS.folders)].includes(key)

/** Read what a move takes from the list it leaves, refusing one the list does not hold, and a folder while it is unsettled whether something is inside it. */
export function movingOut(list: Y.Doc, which: { document: string } | { folder: string }): Moving {
  let moving: Moving
  if ('document' in which) {
    const listed = getListed(list, which.document)
    if (!listed) throw new OperationError(`There is no document ${which.document} in this collection.`)
    moving = { folders: [], documents: [listed] }
  } else {
    if (!listFolders(list).some((folder) => folder.id === which.folder)) throw new OperationError(`There is no folder ${which.folder} in this collection.`)
    refuseUnsettledIn(list, which.folder, 'move')
    moving = folderContents(list, which.folder)
  }
  const ids = { documents: moving.documents.map((listed) => listed.id), folders: moving.folders.map((folder) => folder.id) }
  return { ...moving, conflicts: conflictsHeld(list, ids, carriedParts('document' in which ? which.document : which.folder)) }
}

/**
 * What a copy of a folder takes from the list it is copied from: the folder
 * and every folder and document under it, by id. Refused, as a move is, while
 * it is unsettled whether something is inside it.
 */
export function copyingOut(list: Y.Doc, folder: string): { folders: string[]; documents: string[] } {
  if (!listFolders(list).some((each) => each.id === folder)) throw new OperationError(`There is no folder ${folder} in this collection.`)
  refuseUnsettledIn(list, folder, 'copy')
  const taken = folderContents(list, folder)
  return { folders: taken.folders.map((each) => each.id), documents: taken.documents.map((listed) => listed.id) }
}

/**
 * Where what a move brings sits in the collection it goes to: the id each of
 * its folders is made again under, by the id it had, and its conflicts kept
 * there. A document keeps its id. A value in conflict over where a thing sits
 * names a folder that came with it, by the id that folder has here.
 */
export function arriving(moving: Moving): { folders: Map<string, string>; conflicts: CarriedConflict[] } {
  const folders = new Map(moving.folders.map((folder) => [folder.id, makeId()]))
  const conflicts = (moving.conflicts ?? []).map((each) => {
    const id = each.map === 'folders' ? (folders.get(each.id) ?? each.id) : each.id
    const value = (each.key === 'folder' || each.key === 'parent') && typeof each.value === 'string' ? (folders.get(each.value) ?? each.value) : each.value
    return { ...each, id, value }
  })
  return { folders, conflicts }
}

/**
 * List what a move brings into the collection it goes to: its folders made
 * again, the first last at the top, each under the id `folders` gives it, and
 * each document where it stood among them, or last at the top when it moves
 * alone. Answers the documents as they read here.
 */
export function takeIn(list: Y.Doc, moving: Moving, folders: ReadonlyMap<string, string> = new Map()): ReadDocument[] {
  let arrived: string[] = []
  list.transact(() => {
    const ids = plantFolders(list, moving.folders, folders)
    arrived = moving.documents.map((listed) => {
      const folder = listed.folder === null ? undefined : ids.get(listed.folder)
      const place = folder === undefined ? undefined : { folder, order: listed.order }
      adoptListed(list, listed, place)
      return listed.id
    })
  })
  return arrived.map((id) => readDocument(list, id)!)
}

/** Unlist what a move took from the collection it left, with what was kept in conflict over it, the deepest folder first, so none is lifted out of one about to go. */
export function letGo(list: Y.Doc, moving: { folders: string[]; documents: string[] }): void {
  list.transact(() => {
    for (const id of moving.documents) deleteListed(list, id)
    for (const id of [...moving.folders].reverse()) deleteFolder(list, id)
    dropConflicts(list, { documents: moving.documents, folders: moving.folders })
  })
}
