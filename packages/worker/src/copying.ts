import type { Copying, CopyStart } from '@mind-meld/core/collab/contents'
import type { CarriedConflict } from '@mind-meld/core/collab/contents-conflicts'
import type { RoomCall } from './agent'
import { canWrite, CollectionError, locateDocument, type RoomAccess } from './collections'
import { listRoomOf } from './routing'

/** Whether a request's body names what a copy takes from the document it copies, as `Copying`. */
export function isCopying(value: unknown): value is Copying {
  if (typeof value !== 'object' || value === null) return false
  const { source, title, icon } = value as Record<string, unknown>
  return typeof source === 'string' && (title === 'copy' || title === 'same' || title === null) && typeof icon === 'boolean'
}

/**
 * Give a copy just registered, as `access` answered registering it, what it
 * takes from where the document it copies is listed: the conflicts over its
 * title and icon, kept in the list of the collection the copy is made in
 * before the copy is listed there, and what it starts as, which this answers.
 * The account must be able to read the document it copies.
 */
export async function carryCopy(
  db: D1Database,
  userId: string,
  rooms: (room: string, call: RoomCall) => Promise<unknown>,
  copy: string,
  access: RoomAccess,
  copying: Copying,
): Promise<CopyStart> {
  if (!canWrite(access.role)) throw new CollectionError(403, 'You can only read that collection.')
  const from = await locateDocument(db, userId, `document_${copying.source}`)
  if (!from) throw new CollectionError(404, 'No such document.')
  const { start, conflicts } = (await rooms(listRoomOf(from), { call: 'read_copied', copy, ...copying })) as { start: CopyStart; conflicts: CarriedConflict[] }
  if (conflicts.length > 0) await rooms(listRoomOf(access.collectionId), { call: 'carry', copy, conflicts })
  return start
}
