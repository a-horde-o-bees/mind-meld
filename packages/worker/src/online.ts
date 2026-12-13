import type { Consequence } from '@mind-meld/core/collab/consequences'
import { changesOf, type ContentsWhatIf } from '@mind-meld/core/collab/contents'
import { NeedsAccepting, OperationError, type Accepting } from '@mind-meld/core/collab/operations'
import {
  DISCARD_BEFORE,
  isOnlineOp,
  kindOf,
  madeAlone,
  MIXED,
  type HistorySizes,
  type Moving,
  type Online,
  type OnlineDone,
  type OnlineOp,
  type OnlineRead,
} from '@mind-meld/core/collab/online'
import type { ListedDocument } from '@mind-meld/core/lib/types'
import type { ReadDocument } from '@mind-meld/core/collab/contents'
import type { RoomCall } from './agent'
import {
  canWrite,
  carryOut,
  CollectionError,
  createCollection,
  deleteCollection,
  joined,
  listCollections,
  locateDocument,
  membership,
  refusedAt,
  movingAll,
  nameOf,
  plan,
  renaming,
  resolveRoomAccess,
  roomsToDelete,
  storageOfDocuments,
  unregisterDocument,
  type Plan,
  type Role,
} from './collections'
import {
  cancelling,
  changingInviteRole,
  declineInvite,
  declining,
  hasAccount,
  inviting,
  joinCollection,
  joining,
  lastEditor,
  listMembers,
  listReceivedInvites,
  personalRoomOf,
  personalRoomOfAddress,
  personalRoomsOfMembers,
  removeMember,
  removing,
  roomsOf,
  settingRole,
} from './members'
import { collectionStoresTooMuch } from './limits'
import { entry, inviteCancelled, inviteSent, memberRemoved, pruned, type Writing } from './online-record'
import { readCollectionHistory } from './collection-history'
import { keeping, readCollectionRetention } from './retention'
import { collectionOfListRoom, isValidRoom, listRoomOf } from './routing'

/**
 * The online kind of operation on a collection, carried out in one place for
 * the app's requests and an agent's tools alike: a list of them for one
 * collection and one account, checked whole before any of it is made, built
 * on the rules `collections.ts`, `members.ts` and `retention.ts` hold.
 *
 * What it changes in the database is made in one batch, all or none. What it
 * reaches in rooms is reached after that, in the list's order: a move lists a
 * document in the collection it goes to before unlisting it from the one it
 * left, so a failure between the two leaves it listed twice, never unlisted.
 *
 * Kept free of Worker-runtime imports: what needs the runtime it is handed
 * (`Runtime`), so it runs against a real SQLite database in tests.
 */

/** What the online kind needs of the Worker's runtime. */
export interface Runtime {
  /** Who the changes are recorded as made by: the account's id, or its agent's writer id. */
  writer: string
  /** Make a call of a room, as the account; throws an `OperationError` where the room refuses it. */
  rooms(room: string, call: RoomCall): Promise<unknown>
  /** Have a document's room discard its history before an instant. `reopened` says it took the collection from full to not. */
  discard(room: string, before: number): Promise<{ storedBefore: number; storedAfter: number; underway?: true; reopened: boolean }>
  sizes(room: string): Promise<HistorySizes>
  /** Delete a room's storage, closing whoever has it open. */
  wipe(room: string): Promise<void>
  /** Have these rooms re-check who may have them open and what their collection stores. Best effort. */
  recheck(rooms: string[]): Promise<void>
  /** Tell the open apps behind these rooms that their account's collections changed. Best effort. */
  tell(rooms: Promise<string[]> | string[]): Promise<void>
  /** Send the invited address its notice, naming the collection. Best effort. */
  announce(collectionId: string, collectionName: string, added: { email: string; role: Role; hasAccount: boolean }): Promise<void>
  /** Carry on with work after the answer is sent. */
  later(work: Promise<unknown>): void
}

/**
 * Remove a deleted document, for a member allowed to delete it: its
 * registration, then its storage. Where that frees a collection that was
 * full, its other rooms look again.
 */
export async function removeDocument(db: D1Database, userId: string, room: string, runtime: Runtime): Promise<void> {
  const collectionId = await locateDocument(db, userId, room)
  const full = collectionId !== null && (await collectionStoresTooMuch(db, collectionId))
  await unregisterDocument(db, userId, room)
  await runtime.wipe(room)
  if (full && !(await collectionStoresTooMuch(db, collectionId))) runtime.later(roomsOf(db, collectionId).then((rooms) => runtime.recheck(rooms)))
}

/** A refusal, with the status a request is answered with. */
export class Refusal extends OperationError {
  constructor(
    message: string,
    reason: string,
    readonly status: number = 400,
  ) {
    super(message, reason)
  }
}

/**
 * The most changes one online list holds. On the free plan a Worker
 * invocation makes at most 50 database queries, a batch counting as one.
 * The costliest change, an invite, makes 6 of its own, counting what follows
 * it after the answer, besides the batch and two reads the whole list shares;
 * a move makes the same 3 however many documents it carries. A request with
 * six invites makes 43, its sign-in lookup included.
 */
export const MOST_ONLINE = 6
export const TOO_MANY_ONLINE = `A list of online changes holds at most ${MOST_ONLINE} changes.`

type Args = Record<string, unknown>
type Done = Omit<OnlineDone, 'change'>
type Foreseen = Omit<Consequence, 'change' | 'op'>

/** One change of a list, checked: what it makes in the database, what it does beyond what it names, and what follows once it is made. */
interface Step {
  plan?: Plan
  /** Its entries in the record of each collection it changes, made in the same batch, just before `plan`. */
  recorded?: { collection: string; statement: D1PreparedStatement }[]
  /** Leaves everything as it is. */
  unchanged?: boolean
  foresee?: () => Promise<Foreseen | null>
  /** Just before the list is made, once it is to be. */
  counted?: () => Promise<void>
  /** Once the database is changed: what reaches rooms and tells others, answering what it did. */
  made: (accepting: Accepting) => Promise<Done>
}

const documentRoom = (id: unknown): string => (typeof id === 'string' ? `document_${id}` : '')

function refusalOf(err: unknown, at: number, op: string): unknown {
  if (err instanceof CollectionError) return new Refusal(`change ${at} (${op}): ${err.message}`, err.message, err.status)
  if (err instanceof NeedsAccepting) return err
  if (err instanceof Refusal) return new Refusal(`change ${at} (${op}): ${err.reason}`, err.reason, err.status)
  if (err instanceof OperationError) return new Refusal(`change ${at} (${op}): ${err.reason}`, err.reason, 404)
  return err
}

/** The online kind of a collection's channel, as one account reaches it in the Worker. */
export function online(db: D1Database, userId: string, runtime: Runtime): Online {
  // Read once for a whole list, however many of its changes need it, so a list's queries grow only by what each change must read itself.
  let once = new Map<string, Promise<unknown>>()
  // Every change of a list is recorded at the instant the list is checked.
  let writing: Writing = { writer: runtime.writer, at: 0 }
  const recorded = (collection: string, statement: D1PreparedStatement) => ({ collection, statement })
  const memo = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    if (!once.has(key)) once.set(key, read())
    return once.get(key) as Promise<T>
  }
  const membersRooms = (collection: string) => memo(`members:${collection}`, () => personalRoomsOfMembers(db, collection))
  const nameHere = (collection: string) => memo(`name:${collection}`, () => nameOf(db, collection))
  const tellMembers = (collection: string) => runtime.later(runtime.tell(membersRooms(collection)))
  const tellInvited = (collection: string, email: string) =>
    runtime.later(runtime.tell(Promise.all([personalRoomOfAddress(db, email), membersRooms(collection)]).then((rooms) => rooms.flat())))
  // A removal or a change of role does not wait for each room's next alarm.
  const recheckAll = (collection: string) => runtime.later(roomsOf(db, collection).then((rooms) => runtime.recheck([...rooms, listRoomOf(collection)])))

  /** Delete a collection with every room it holds, for one of its editors. */
  async function deleteWhole(collection: string): Promise<void> {
    // Storage goes before the rows that name it: a failure part-way leaves a
    // collection an editor can delete again, not rooms nothing points to.
    const rooms = await roomsToDelete(db, userId, collection)
    // Read before the delete takes the memberships with it.
    const members = await personalRoomsOfMembers(db, collection)
    await Promise.all([...rooms, listRoomOf(collection)].map((room) => runtime.wipe(room)))
    await deleteCollection(db, userId, collection)
    runtime.later(runtime.tell(members))
  }

  /** A move of what `which` names to the collection `to`: every document in it moved in the database, then listed there, then unlisted here. */
  async function move(collection: string, op: OnlineOp, which: { document: string } | { folder: string }, to: unknown): Promise<Step> {
    if (typeof to !== 'string') throw new CollectionError(400, 'Name the collection to move it to.')
    const id = 'document' in which ? which.document : which.folder
    // Read once whatever the move carries: a request has a bounded number of database reads.
    const source = await membership(db, userId, collection)
    // A document the account cannot reach answers as one that does not exist, whichever collection it is in.
    if (!source) throw new CollectionError(404, 'document' in which ? 'No such document.' : 'No such collection.')
    if (!canWrite(source.role)) throw new CollectionError(403, 'Readers cannot move documents.')
    if (typeof id !== 'string') throw new CollectionError(400, 'document' in which ? 'No such document.' : 'Name the folder to move.')
    const target = await membership(db, userId, to)
    if (!target) throw new CollectionError(404, 'No such collection.')
    if (!canWrite(target.role)) throw new CollectionError(403, 'You can only read that collection.')
    if (to === collection) throw new CollectionError(400, 'It is already in that collection.')
    const taken = (await runtime.rooms(listRoomOf(collection), { call: 'read_moving', ...which })) as Moving
    const went = { documents: taken.documents.map((listed) => listed.id), folders: taken.folders.map((folder) => folder.id) }
    return {
      plan: movingAll(db, taken.documents.map((listed) => documentRoom(listed.id)), collection, to),
      recorded: [recorded(collection, entry(db, collection, writing, op, { held: { ...went, to } })), recorded(to, entry(db, to, writing, op, { held: { ...went, from: collection } }))],
      made: async () => {
        const documents = (await runtime.rooms(listRoomOf(to), { call: 'take_moved', ...taken })) as ReadDocument[]
        await runtime.rooms(listRoomOf(collection), { call: 'let_go', folders: taken.folders.map((folder) => folder.id), documents: taken.documents.map((listed) => listed.id) })
        // Whoever has a document open is checked against the collection it is in now.
        await runtime.recheck(taken.documents.map((listed) => documentRoom(listed.id)))
        return { op, documents } as Done
      },
    }
  }

  /** Check one change of a list, refusing it with today's words where a rule does. */
  async function step(collection: string, args: Args): Promise<Step> {
    const op = args.op as OnlineOp
    switch (op) {
      case 'rename_collection': {
        const renamed = await renaming(db, userId, collection, args.name, args.was)
        // Made only where the collection is called `was`, which the plan's guard holds.
        const [name, was] = [String(args.name).trim(), String(args.was).trim()]
        return {
          plan: renamed,
          recorded: name === was ? [] : [recorded(collection, entry(db, collection, writing, op, { held: { was, name } }))],
          unchanged: typeof args.name === 'string' && args.name.trim() === (await nameHere(collection)),
          made: async () => {
            // Whatever names the collection after this, such as an invite of the same list, names it as it is now called.
            once.delete(`name:${collection}`)
            tellMembers(collection)
            return { op }
          },
        }
      }
      case 'keep_history': {
        const keep = await keeping(db, userId, collection, { days: args.days, was: args.was })
        return {
          plan: keep,
          recorded: keep.days === args.was ? [] : [recorded(collection, entry(db, collection, writing, op, { held: { was: args.was, days: keep.days } }))],
          unchanged: keep.days === keep.was,
          foresee: async () => (keep.days < keep.was ? { of: { kind: 'collection', id: collection, name: await nameHere(collection) }, keeps: { days: keep.days, was: keep.was } } : null),
          made: async () => ({ op, days: keep.days }) as Done,
        }
      }
      case 'invite': {
        // Answered the same whoever has the address: what differs by it is done after the answer, or not at all for a member.
        const invite = await inviting(db, userId, collection, args.email, args.role)
        return {
          plan: invite,
          recorded: invite.member ? [] : [recorded(collection, inviteSent(db, collection, writing, invite.address, invite.id, invite.role, userId))],
          counted: invite.counted,
          made: async () => {
            if (!invite.member) {
              const { address: email, role } = invite
              runtime.later(
                Promise.all([nameHere(collection), hasAccount(db, email)]).then(([name, has]) => runtime.announce(collection, name, { email, role, hasAccount: has })),
              )
              tellInvited(collection, email)
            }
            return { op }
          },
        }
      }
      case 'cancel_invite': {
        const cancel = await cancelling(db, userId, collection, args.invite)
        return {
          plan: cancel,
          recorded: [recorded(collection, inviteCancelled(db, collection, writing, args.invite as string))],
          made: async () => {
            tellInvited(collection, cancel.address)
            return { op }
          },
        }
      }
      case 'change_invite_role': {
        const change = await changingInviteRole(db, userId, collection, args.invite, args.role, args.was)
        return {
          plan: change,
          recorded: change.role === args.was ? [] : [recorded(collection, entry(db, collection, writing, op, { invite: args.invite as string, held: { was: args.was, role: change.role } }))],
          unchanged: change.was === change.role,
          made: async () => {
            tellInvited(collection, change.address)
            return { op }
          },
        }
      }
      case 'change_role': {
        const setting = await settingRole(db, userId, collection, args.member, args.role, args.was)
        const now = await membership(db, args.member as string, collection)
        return {
          plan: setting,
          recorded: args.role === args.was ? [] : [recorded(collection, entry(db, collection, writing, op, { member: args.member as string, held: { was: args.was, role: args.role } }))],
          unchanged: now?.role === args.role,
          made: async () => {
            recheckAll(collection)
            runtime.later(runtime.tell(personalRoomOf(db, args.member as string)))
            return { op }
          },
        }
      }
      case 'remove_member': {
        const removal = await removing(db, userId, collection, args.member)
        if (args.member !== userId) {
          return {
            plan: removal,
            recorded: [recorded(collection, memberRemoved(db, collection, writing, args.member as string))],
            made: async () => {
              recheckAll(collection)
              runtime.later(runtime.tell(personalRoomOf(db, args.member as string)))
              return { op }
            },
          }
        }
        // Leaving: the last editor's deletes the collection, which is made here rather than in the batch.
        const documents = async () => (await roomsOf(db, collection)).length
        return {
          foresee: async () => ((await lastEditor(db, userId, collection)) ? { of: { kind: 'collection', id: collection, name: await nameHere(collection) }, documents: await documents() } : null),
          made: async (accepting) => {
            if ((await removeMember(db, userId, collection, userId, writing)) === 'last editor') {
              // Asked for by name, so a person who was not shown that the collection goes, because another editor left after they looked, is told first.
              if (accepting.confirm !== true) throw new NeedsAccepting([{ change: 0, op, of: { kind: 'collection', id: collection, name: await nameHere(collection) }, documents: await documents() }])
              await deleteWhole(collection)
              return { op, deleted: true } as Done
            }
            recheckAll(collection)
            runtime.later(runtime.tell(personalRoomOf(db, userId)))
            return { op }
          },
        }
      }
      case 'join':
      case 'decline': {
        await (op === 'join' ? joining : declining)(db, userId, collection)
        return {
          made: async () => {
            await (op === 'join' ? joinCollection : declineInvite)(db, userId, collection, writing)
            // The members' open people tables, and every open copy of this account's app.
            const told = Promise.all([personalRoomsOfMembers(db, collection), personalRoomOf(db, userId)])
            runtime.later(runtime.tell(told.then((rooms) => [...new Set(rooms.flat())])))
            return { op }
          },
        }
      }
      case 'delete_collection': {
        const rooms = await roomsToDelete(db, userId, collection)
        return {
          foresee: async () => ({ of: { kind: 'collection', id: collection, name: await nameHere(collection) }, documents: rooms.length }),
          made: async () => {
            await deleteWhole(collection)
            return { op }
          },
        }
      }
      case 'move_document_to':
        return move(collection, op, { document: args.document as string }, args.collection)
      case 'move_folder_to':
        return move(collection, op, { folder: args.folder as string }, args.collection)
      case 'discard_history': {
        const room = documentRoom(args.document)
        const access = isValidRoom(room) && collectionOfListRoom(room) === null ? await resolveRoomAccess(db, userId, room, null) : null
        if (!access || access.collectionId !== collection) throw new CollectionError(404, 'unknown room')
        if (!canWrite(access.role)) throw new CollectionError(403, 'Readers cannot discard a document’s history.')
        const before = args.before
        if (typeof before !== 'number' || !Number.isFinite(before)) throw new CollectionError(400, DISCARD_BEFORE)
        return {
          foresee: async () => {
            const listed = (await runtime.rooms(listRoomOf(collection), { call: 'read_contents', of: 'documents', id: args.document as string }).catch(() => null)) as ListedDocument | null
            return { of: { kind: 'history', id: args.document as string, name: listed?.title || 'Untitled' }, before }
          },
          made: async () => {
            const { storedBefore, storedAfter, underway, reopened } = await runtime.discard(room, before)
            // Freeing one document frees its collection: when it was full and is not now, its other documents' rooms look again.
            if (reopened) runtime.later(roomsOf(db, collection).then((rooms) => runtime.recheck(rooms.filter((each) => each !== room))))
            return { op, storedBefore, storedAfter, ...(underway ? { underway } : {}) } as Done
          },
        }
      }
    }
  }

  /** The list checked whole: every change refused before any is made, and what each does beyond what it names. */
  async function checked(collection: string, changes: unknown): Promise<{ ops: OnlineOp[]; steps: Step[] }> {
    once = new Map()
    writing = { writer: runtime.writer, at: Date.now() }
    const all = changesOf(changes)
    if (kindOf(all) === 'mixed') throw new Refusal(MIXED, MIXED)
    if (all.length > MOST_ONLINE) throw new Refusal(TOO_MANY_ONLINE, TOO_MANY_ONLINE)
    const listed = all.map((raw) => (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Args) : {}))
    // The shape of the whole list is settled before any change of it is checked.
    for (const [at, args] of listed.entries()) {
      const op = String(args.op)
      if (!isOnlineOp(args.op)) throw new Refusal(`change ${at} (${op}): there is no operation ${op} on a collection`, `There is no operation ${op} on a collection.`)
      const alone = madeAlone(args, userId)
      if (alone !== null && all.length > 1) throw new Refusal(`change ${at} (${op}): ${alone}`, alone)
    }
    const steps: Step[] = []
    const ops = listed.map((args) => args.op as OnlineOp)
    for (const [at, args] of listed.entries()) {
      try {
        steps.push(await step(collection, args))
      } catch (err) {
        throw refusalOf(err, at, ops[at]!)
      }
    }
    return { ops, steps }
  }

  async function foreseen(ops: OnlineOp[], steps: Step[]): Promise<Consequence[]> {
    const found: Consequence[] = []
    for (const [change, each] of steps.entries()) {
      const consequence = await each.foresee?.()
      if (consequence) found.push({ change, op: ops[change]!, ...consequence })
    }
    return found
  }

  /** Make the list's batch, or with `trial` try it and take it back, refusing for the change whose guard refuses it. */
  async function batch(ops: OnlineOp[], steps: Step[], trial: boolean): Promise<void> {
    // One plan for each change, so a refusal's plan is its change. What the
    // collections' records keep no longer goes once every change is made, so
    // a collection that now keeps less discards more.
    const entries = steps.flatMap((each) => each.recorded ?? [])
    const plans = steps.map((each) => joined(plan((each.recorded ?? []).map((made) => made.statement)), each.plan ?? joined()))
    try {
      await carryOut(db, [...plans, plan([...new Set(entries.map((made) => made.collection))].map((collection) => pruned(db, collection, writing.at)))], { trial })
    } catch (err) {
      const at = err instanceof CollectionError ? (refusedAt.get(err) ?? 0) : 0
      throw refusalOf(err, at, ops[at]!)
    }
  }

  return {
    whatIf: async (collection, changes): Promise<ContentsWhatIf> => {
      try {
        const { ops, steps } = await checked(collection, changes)
        await batch(ops, steps, true)
        const consequences = await foreseen(ops, steps)
        if (consequences.length > 0) {
          const held = new NeedsAccepting(consequences)
          return { would: 'need_accepting', message: held.message, reason: held.reason, consequences }
        }
        return steps.every((each) => each.unchanged) ? { would: 'change_nothing' } : { would: 'go_through', created: [] }
      } catch (err) {
        if (err instanceof OperationError) return { would: 'refuse', message: err.message, reason: err.reason }
        throw err
      }
    },

    change: async (collection, changes, accepting) => {
      const { ops, steps } = await checked(collection, changes)
      if (accepting.confirm !== true) {
        const consequences = await foreseen(ops, steps)
        if (consequences.length > 0) {
          // What a guard would refuse is said before what is to be accepted.
          await batch(ops, steps, true)
          throw new NeedsAccepting(consequences)
        }
      }
      for (const [at, each] of steps.entries()) {
        try {
          await each.counted?.()
        } catch (err) {
          throw refusalOf(err, at, ops[at]!)
        }
      }
      await batch(ops, steps, false)
      const done: OnlineDone[] = []
      for (const [at, each] of steps.entries()) {
        try {
          done.push({ change: at, ...(await each.made(accepting)) } as OnlineDone)
        } catch (err) {
          throw refusalOf(err, at, ops[at]!)
        }
      }
      return done
    },

    read: async (collection, read: OnlineRead) => {
      try {
        switch (read?.of) {
          case 'members':
            return (await listMembers(db, userId, collection)) as never
          case 'history_days':
            return { days: await readCollectionRetention(db, userId, collection) } as never
          case 'storage':
            return (await storageOfDocuments(db, userId, collection)) as never
          case 'history':
            return (await readCollectionHistory(db, userId, collection, read, runtime.rooms)) as never
          case 'folder_copy': {
            if (!(await membership(db, userId, collection))) throw new CollectionError(404, 'No such collection.')
            if (typeof read.folder !== 'string') throw new CollectionError(400, 'Name the folder to copy.')
            return (await runtime.rooms(listRoomOf(collection), { call: 'read_copying', folder: read.folder })) as never
          }
          case 'history_sizes': {
            const room = documentRoom(read.document)
            if (!isValidRoom(room) || (await locateDocument(db, userId, room)) !== collection) throw new CollectionError(404, 'unknown room')
            return (await runtime.sizes(room)) as never
          }
          default:
            throw new Refusal(`there is no read ${String((read as { of?: unknown })?.of)} of a collection`, 'There is no such read of a collection.')
        }
      } catch (err) {
        if (err instanceof CollectionError) throw new Refusal(err.message, err.message, err.status)
        throw err
      }
    },

    collections: async () => {
      const [collections, invites] = await Promise.all([listCollections(db, userId), listReceivedInvites(db, userId)])
      return { collections, invites }
    },

    make: async (name) => {
      try {
        return await createCollection(db, userId, name, runtime.writer)
      } catch (err) {
        if (err instanceof CollectionError) throw new Refusal(err.message, err.message, err.status)
        throw err
      }
    },
  }
}
