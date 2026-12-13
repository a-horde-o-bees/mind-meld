import { DEFAULT_HISTORY_DAYS } from './history'
import { CAPS } from './limits'
import { entryFrom } from './online-record'
import { collectionOfListRoom } from './routing'

/**
 * Collections: who belongs to each, and which collection every document is in.
 *
 * Kept free of Worker-runtime imports beyond the D1 types, so the rules that
 * decide who can reach a document run against a real SQLite database in tests.
 */

export type Role = 'editor' | 'reader'

export interface CollectionSummary {
  id: string
  name: string
  role: Role
  personal: boolean
  /** This member's own sidebar position for the collection; null until they place it. */
  order: string | null
}

export class CollectionError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 429,
    message: string,
  ) {
    super(message)
  }
}

/**
 * A change to the database checked and ready to make: its statements, made
 * in one batch with those of the other changes of its list, so all of them
 * are made or none. A guard among them stands for a rule only the database
 * can hold at the moment it is made, such as how many editors are left; one
 * that fails stops the whole batch with the refusal it stands for.
 */
export interface Plan {
  statements: D1PreparedStatement[]
  refusals: Map<string, () => CollectionError | Promise<CollectionError>>
}

export const plan = (statements: D1PreparedStatement[], refusals: Plan['refusals'] = new Map()): Plan => ({ statements, refusals })

let guards = 0

/**
 * A statement that fails, naming itself, unless `condition` holds when it
 * runs, and the plan that carries it: SQLite has no statement that refuses
 * outside a trigger, but reading a JSON path that is not one fails with the
 * path in its error. D1 under `wrangler dev` passes that text on in the error
 * a failed batch throws, and takes the whole batch back, as `node:sqlite` in
 * the tests does; deployed D1 answers the statement with the same text.
 */
export function guarded(db: D1Database, condition: string, binds: unknown[], refusal: () => CollectionError | Promise<CollectionError>): Plan {
  const token = `refused-${(guards += 1)}-${Math.random().toString(36).slice(2, 8)}`
  return plan([db.prepare(`select json_extract('{}', case when (${condition}) then '$' else ? end) as "held"`).bind(...binds, token)], new Map([[token, refusal]]))
}

export const joined = (...plans: Plan[]): Plan => plan(plans.flatMap((each) => each.statements), new Map(plans.flatMap((each) => [...each.refusals])))

/** Which plan of a batch a refusal from `carryOut` was thrown for, by its position. */
export const refusedAt = new WeakMap<CollectionError, number>()

// Ends a trial: everything before it is taken back.
const TRIED = 'tried-only'

/**
 * Make what the plans hold, all in one batch, or none of it: a guard that
 * fails throws its refusal and leaves the database as it was. A `trial` is
 * taken back whole once it is through, answering only whether it would be.
 */
export async function carryOut(db: D1Database, plans: Plan[], { trial = false }: { trial?: boolean } = {}): Promise<void> {
  const statements = plans.flatMap((each) => each.statements)
  if (statements.length === 0) return
  try {
    await db.batch(trial ? [...statements, db.prepare(`select json_extract('{}', ?)`).bind(TRIED)] : statements)
  } catch (err) {
    const said = err instanceof Error ? err.message : String(err)
    const token = /refused-\d+-[a-z0-9]*/.exec(said)?.[0]
    const at = token === undefined ? -1 : plans.findIndex((each) => each.refusals.has(token))
    if (at !== -1) {
      const refusal = await plans[at]!.refusals.get(token!)!()
      refusedAt.set(refusal, at)
      throw refusal
    }
    if (trial && said.includes(TRIED)) return
    throw err
  }
}

const NAME_MAX = 80
const PERSONAL_NAME = 'Private'

/**
 * Whether the account bound in its place may edit one collection more: it
 * edits fewer than its limit, the Private one not counted. A guard goes inside
 * the statement that makes someone an editor, so two changes at once cannot
 * both pass it.
 */
export const MAY_EDIT_ONE_MORE = `(select count(*) from "collection_member" e join "collection" ec on ec."id" = e."collectionId"
  where e."userId" = ? and e."role" = 'editor' and ec."personalOf" is null) < ${CAPS.editedCollectionsPerAccount}`

export const EDIT_LIMIT_JOINING = `You can edit ${CAPS.editedCollectionsPerAccount} collections. Leave one, or ask to be invited as a reader.`
export const EDIT_LIMIT_CREATING = `You can edit ${CAPS.editedCollectionsPerAccount} collections, and you would edit a new one too. Leave one to make another.`

export const MOVE_REFUSED_STORAGE = `That collection has no room for this document: it would store more than ${CAPS.storageBytesPerCollection / (1024 * 1024)} MB. Free some of its storage, or move the document somewhere else.`
export const MOVE_REFUSED_DOCUMENTS = `That collection holds ${CAPS.documentsPerCollection.toLocaleString('en')} documents, the most a collection can. Delete one there, or move the document somewhere else.`
export const CREATE_REFUSED_STORAGE = `This collection has no room for another document: it has used the ${CAPS.storageBytesPerCollection / (1024 * 1024)} MB a collection can store. Free some of its storage to make one.`
export const CREATE_REFUSED_DOCUMENTS = `This collection has no room for another document: it holds ${CAPS.documentsPerCollection.toLocaleString('en')} documents, the most a collection can. Delete one to make another.`

export function canWrite(role: Role): boolean {
  return role !== 'reader'
}

function cleanName(name: unknown): string {
  const cleaned = typeof name === 'string' ? name.trim() : ''
  if (cleaned === '' || cleaned.length > NAME_MAX) {
    throw new CollectionError(400, `A collection name is 1 to ${NAME_MAX} characters.`)
  }
  return cleaned
}

async function readCollections(db: D1Database, userId: string): Promise<CollectionSummary[]> {
  const { results } = await db
    .prepare(
      `select c."id", c."name", m."role", m."order", c."personalOf" from "collection_member" m
       join "collection" c on c."id" = m."collectionId"
       where m."userId" = ?
       order by c."personalOf" is null, m."order" is null, m."order", c."createdAt", c."id"`,
    )
    .bind(userId)
    .all<{ id: string; name: string; role: Role; order: string | null; personalOf: string | null }>()
  return results.map((row) => ({
    id: row.id,
    name: row.name,
    role: row.role,
    personal: row.personalOf !== null,
    order: row.order,
  }))
}

/**
 * The days of history a collection starts with: its creator's default as it
 * stands, bound as the creator's id then the app's default. Copied, so a later
 * change to the default changes no collection.
 */
const STARTING_DAYS = `coalesce((select "days" from "history_default" where "userId" = ?), ?)`

/**
 * Every collection the user belongs to, personal one first.
 *
 * The personal collection is created here rather than at signup, so accounts
 * that predate collections get one too.
 */
export async function listCollections(db: D1Database, userId: string): Promise<CollectionSummary[]> {
  const existing = await readCollections(db, userId)
  if (existing.some((collection) => collection.personal)) return existing

  // Two devices can list at once; the unique `personalOf` makes the second
  // insert a no-op, and the member row is derived from whichever one won.
  const id = crypto.randomUUID()
  const at = Date.now()
  await db.batch([
    db
      .prepare(
        `insert into "collection" ("id", "name", "personalOf", "createdAt", "historyDays") values (?, ?, ?, ?, ${STARTING_DAYS})
         on conflict ("personalOf") do nothing`,
      )
      .bind(id, PERSONAL_NAME, userId, at, userId, DEFAULT_HISTORY_DAYS),
    entryFrom(db, id, { writer: userId, at }, 'make_collection', `null, null, '{}'`, `where exists (select 1 from "collection" where "id" = ?)`, [id]),
    db
      .prepare(
        `insert or ignore into "collection_member" ("collectionId", "userId", "role")
         select "id", ?, 'editor' from "collection" where "personalOf" = ?`,
      )
      .bind(userId, userId),
  ])
  return readCollections(db, userId)
}

/** Make a collection, with `userId` its first editor. The collection's record says `writer` made it: the account, or its agent. */
export async function createCollection(
  db: D1Database,
  userId: string,
  name: unknown,
  writer = userId,
): Promise<CollectionSummary> {
  const cleaned = cleanName(name)
  const id = crypto.randomUUID()
  const at = Date.now()
  await db.batch([
    db
      .prepare(
        `insert into "collection" ("id", "name", "personalOf", "createdAt", "historyDays")
         select ?, ?, null, ?, ${STARTING_DAYS} where ${MAY_EDIT_ONE_MORE}`,
      )
      .bind(id, cleaned, at, userId, DEFAULT_HISTORY_DAYS, userId),
    entryFrom(db, id, { writer, at }, 'make_collection', `null, null, '{}'`, `where exists (select 1 from "collection" where "id" = ?)`, [id]),
    db
      .prepare(
        `insert into "collection_member" ("collectionId", "userId", "role")
         select "id", ?, 'editor' from "collection" where "id" = ?`,
      )
      .bind(userId, id),
  ])
  if (!(await membership(db, userId, id))) throw new CollectionError(403, EDIT_LIMIT_CREATING)
  return { id, name: cleaned, role: 'editor', personal: false, order: null }
}

const ORDER_KEY = /^[0-9A-Za-z]{1,64}$/
const ORDERS_MAX = 500

/**
 * Record where the caller keeps collections in their own sidebar. The order
 * belongs to the member, not the collection, so nobody else's list moves.
 * A collection the caller is not in is skipped without saying so.
 */
export async function orderCollections(db: D1Database, userId: string, orders: unknown): Promise<void> {
  const entries = orders !== null && typeof orders === 'object' && !Array.isArray(orders) ? Object.entries(orders) : []
  if (
    entries.length === 0 ||
    entries.length > ORDERS_MAX ||
    !entries.every(([, key]) => typeof key === 'string' && ORDER_KEY.test(key))
  ) {
    throw new CollectionError(400, 'An order is a map of collection ids to order keys.')
  }
  await db.batch(
    entries.map(([collectionId, key]) =>
      db
        .prepare(`update "collection_member" set "order" = ? where "collectionId" = ? and "userId" = ?`)
        .bind(key, collectionId, userId),
    ),
  )
}

export async function membership(
  db: D1Database,
  userId: string,
  collectionId: string,
): Promise<{ role: Role; personal: boolean } | null> {
  const row = await db
    .prepare(
      `select m."role", c."personalOf" from "collection_member" m
       join "collection" c on c."id" = m."collectionId"
       where m."collectionId" = ? and m."userId" = ?`,
    )
    .bind(collectionId, userId)
    .first<{ role: Role; personalOf: string | null }>()
  return row ? { role: row.role, personal: row.personalOf !== null } : null
}

/**
 * What each document in a collection stores, largest first, for one of its
 * editors: what freeing the collection's storage starts from.
 */
export async function storageOfDocuments(
  db: D1Database,
  userId: string,
  collectionId: string,
): Promise<{ used: number; limit: number; documents: { room: string; bytes: number }[] }> {
  const member = await membership(db, userId, collectionId)
  if (!member) throw new CollectionError(404, 'No such collection.')
  if (!canWrite(member.role)) throw new CollectionError(403, 'Only an editor can free a collection’s storage.')
  const { results } = await db
    .prepare(`select "room", "bytes" from "document" where "collectionId" = ? order by "bytes" desc, "room"`)
    .bind(collectionId)
    .all<{ room: string; bytes: number }>()
  return { used: results.reduce((sum, row) => sum + row.bytes, 0), limit: CAPS.storageBytesPerCollection, documents: results }
}

/**
 * The caller's standing in a collection they mean to manage. A collection the
 * caller is not in answers exactly like one that does not exist.
 */
async function editedShared(db: D1Database, userId: string, collectionId: string): Promise<void> {
  const member = await membership(db, userId, collectionId)
  if (!member) throw new CollectionError(404, 'No such collection.')
  if (!canWrite(member.role)) throw new CollectionError(403, 'Only an editor can do that.')
  if (member.personal) throw new CollectionError(403, 'The Private collection cannot be renamed or deleted.')
}

export async function renameCollection(
  db: D1Database,
  userId: string,
  collectionId: string,
  name: unknown,
  was: unknown,
): Promise<void> {
  await carryOut(db, [await renaming(db, userId, collectionId, name, was)])
}

async function calledNow(db: D1Database, collectionId: string): Promise<CollectionError> {
  const name = await nameOf(db, collectionId)
  return name === '' ? new CollectionError(404, 'No such collection.') : new CollectionError(409, `This collection is now called “${name}”. Rename it from that.`)
}

/** A rename checked and ready to make, refused when it is made unless the collection is still called `was`, cleaned as a name is. */
export async function renaming(db: D1Database, userId: string, collectionId: string, name: unknown, was: unknown): Promise<Plan> {
  const cleaned = cleanName(name)
  await editedShared(db, userId, collectionId)
  if (typeof was !== 'string') throw new CollectionError(400, `Say as was the name this replaces: the collection is called “${await nameOf(db, collectionId)}”.`)
  return joined(
    guarded(db, `(select "name" from "collection" where "id" = ?) = ?`, [collectionId, was.trim()], () => calledNow(db, collectionId)),
    plan([db.prepare(`update "collection" set "name" = ? where "id" = ?`).bind(cleaned, collectionId)]),
  )
}

/** A collection's name as it is stored, for one of its members. */
export async function nameOf(db: D1Database, collectionId: string): Promise<string> {
  return (await db.prepare(`select "name" from "collection" where "id" = ?`).bind(collectionId).first<{ name: string }>())?.name ?? ''
}

/** The document rooms a collection holds, for an editor about to delete it. */
export async function roomsToDelete(db: D1Database, userId: string, collectionId: string): Promise<string[]> {
  await editedShared(db, userId, collectionId)
  const { results } = await db
    .prepare(`select "room" from "document" where "collectionId" = ?`)
    .bind(collectionId)
    .all<{ room: string }>()
  return results.map((row) => row.room)
}

export async function deleteCollection(db: D1Database, userId: string, collectionId: string): Promise<void> {
  await editedShared(db, userId, collectionId)
  await db.prepare(`delete from "collection" where "id" = ?`).bind(collectionId).run()
}

export interface RoomAccess {
  collectionId: string
  role: Role
}

async function documentAccess(
  db: D1Database,
  userId: string,
  room: string,
): Promise<{ collectionId: string; role: Role | null } | null> {
  return db
    .prepare(
      `select d."collectionId", m."role" from "document" d
       left join "collection_member" m on m."collectionId" = d."collectionId" and m."userId" = ?
       where d."room" = ?`,
    )
    .bind(userId, room)
    .first<{ collectionId: string; role: Role | null }>()
}

/**
 * What a user may do in a room, or null when they may not enter it.
 *
 * A document room nobody has registered belongs to no collection yet. The first
 * person to open it names the collection it was created in, and needs write
 * access there; that is how a document created offline reaches the server. Once
 * registered, the stored collection decides and the claim is ignored.
 */
export async function resolveRoomAccess(
  db: D1Database,
  userId: string,
  room: string,
  claimedCollectionId: string | null,
): Promise<RoomAccess | null> {
  const listCollection = collectionOfListRoom(room)
  if (listCollection !== null) {
    const member = await membership(db, userId, listCollection)
    return member ? { collectionId: listCollection, role: member.role } : null
  }

  let document = await documentAccess(db, userId, room)
  if (!document) {
    if (!claimedCollectionId) return null
    const member = await membership(db, userId, claimedCollectionId)
    if (!member || !canWrite(member.role)) return null
    await db
      .prepare(
        `insert or ignore into "document" ("room", "collectionId", "createdBy")
         select ?, ?, ? where (
           select count(*) < ? and coalesce(sum("bytes"), 0) < ? from "document" where "collectionId" = ?
         )`,
      )
      .bind(
        room,
        claimedCollectionId,
        userId,
        CAPS.documentsPerCollection,
        CAPS.storageBytesPerCollection,
        claimedCollectionId,
      )
      .run()
    // Read back rather than trust the insert: another collection's member may
    // have registered the same room a moment earlier, or the collection may
    // hold all the documents it may or have no storage left, which leaves the
    // room unregistered and closed.
    document = await documentAccess(db, userId, room)
  }
  return document?.role ? { collectionId: document.collectionId, role: document.role } : null
}

/**
 * Register a new document in a collection before anything lists it, so a
 * refusal leaves nothing behind, and say why when the collection refuses it.
 */
export async function registerDocument(db: D1Database, userId: string, room: string, collectionId: string): Promise<RoomAccess> {
  if (collectionOfListRoom(room) !== null) throw new CollectionError(404, 'No such document.')
  const access = await resolveRoomAccess(db, userId, room, collectionId)
  if (access) return access
  const member = await membership(db, userId, collectionId)
  if (!member) throw new CollectionError(404, 'No such collection.')
  if (!canWrite(member.role)) throw new CollectionError(403, 'You can only read that collection.')
  if (await documentAccess(db, userId, room)) throw new CollectionError(404, 'No such document.')
  const held = await db
    .prepare(`select count(*) as "documents" from "document" where "collectionId" = ?`)
    .bind(collectionId)
    .first<{ documents: number }>()
  if ((held?.documents ?? 0) >= CAPS.documentsPerCollection) throw new CollectionError(409, CREATE_REFUSED_DOCUMENTS)
  throw new CollectionError(409, CREATE_REFUSED_STORAGE)
}

/**
 * The collection a document is in, for someone who may open it. Everyone else
 * gets null whether the document is private or does not exist, so a link to a
 * document never reveals that it is there.
 */
export async function locateDocument(db: D1Database, userId: string, room: string): Promise<string | null> {
  if (collectionOfListRoom(room) !== null) return null
  const document = await documentAccess(db, userId, room)
  return document?.role ? document.collectionId : null
}

/** Remove a document's registration, for a member allowed to delete it. */
export async function unregisterDocument(db: D1Database, userId: string, room: string): Promise<void> {
  if (collectionOfListRoom(room) !== null) throw new CollectionError(404, 'No such document.')
  const document = await documentAccess(db, userId, room)
  if (!document?.role) throw new CollectionError(404, 'No such document.')
  if (!canWrite(document.role)) throw new CollectionError(403, 'Readers cannot delete documents.')
  await db.prepare(`delete from "document" where "room" = ?`).bind(room).run()
}

/**
 * Put a document in another collection, for someone who can write in both.
 * Only the registration changes: the room, its id and its content stay, so
 * links to the document keep working and offline edits still combine.
 */
export async function moveDocument(db: D1Database, userId: string, room: string, targetCollectionId: unknown): Promise<void> {
  await carryOut(db, [await moving(db, userId, room, targetCollectionId)])
}

/** A document's move to another collection, checked and ready to make. */
export async function moving(db: D1Database, userId: string, room: string, targetCollectionId: unknown): Promise<Plan> {
  if (collectionOfListRoom(room) !== null) throw new CollectionError(404, 'No such document.')
  if (typeof targetCollectionId !== 'string') throw new CollectionError(400, 'Name the collection to move it to.')
  const document = await documentAccess(db, userId, room)
  if (!document?.role) throw new CollectionError(404, 'No such document.')
  if (!canWrite(document.role)) throw new CollectionError(403, 'Readers cannot move documents.')
  const target = await membership(db, userId, targetCollectionId)
  if (!target) throw new CollectionError(404, 'No such collection.')
  if (!canWrite(target.role)) throw new CollectionError(403, 'You can only read that collection.')
  // The guards are made with the move, so two documents moved in at once cannot both take the target's last room.
  const there = `(select "collectionId" from "document" where "room" = ?) = ?`
  return joined(
    guarded(db, `${there} or (select count(*) from "document" where "collectionId" = ?) < ?`, [room, targetCollectionId, targetCollectionId, CAPS.documentsPerCollection], () => new CollectionError(409, MOVE_REFUSED_DOCUMENTS)),
    guarded(
      db,
      `${there} or (select coalesce(sum("bytes"), 0) from "document" where "collectionId" = ?) + (select "bytes" from "document" where "room" = ?) <= ?`,
      [room, targetCollectionId, targetCollectionId, room, CAPS.storageBytesPerCollection],
      () => new CollectionError(409, MOVE_REFUSED_STORAGE),
    ),
    plan([db.prepare(`update "document" set "collectionId" = ? where "room" = ?`).bind(targetCollectionId, room)]),
  )
}

/**
 * Documents moved together from one collection to another, ready to make with
 * no read of its own, whatever their number: the account's standing in both
 * collections is checked before. The guards hold for the documents as a whole
 * when the move is made: every one still registered where it is moved from,
 * and the target's room for documents and for storage taking all of them.
 */
export function movingAll(db: D1Database, rooms: string[], sourceCollectionId: string, targetCollectionId: string): Plan {
  if (rooms.length === 0) return plan([])
  const moved = JSON.stringify(rooms)
  const among = `"room" in (select "value" from json_each(?))`
  return joined(
    guarded(db, `(select count(*) from "document" where "collectionId" = ? and ${among}) = json_array_length(?)`, [sourceCollectionId, moved, moved], () => new CollectionError(404, 'No such document.')),
    guarded(db, `(select count(*) from "document" where "collectionId" = ?) + json_array_length(?) <= ?`, [targetCollectionId, moved, CAPS.documentsPerCollection], () => new CollectionError(409, MOVE_REFUSED_DOCUMENTS)),
    guarded(
      db,
      `(select coalesce(sum("bytes"), 0) from "document" where "collectionId" = ?) + (select coalesce(sum("bytes"), 0) from "document" where ${among}) <= ?`,
      [targetCollectionId, moved, CAPS.storageBytesPerCollection],
      () => new CollectionError(409, MOVE_REFUSED_STORAGE),
    ),
    plan([db.prepare(`update "document" set "collectionId" = ? where "collectionId" = ? and ${among}`).bind(targetCollectionId, sourceCollectionId, moved)]),
  )
}
