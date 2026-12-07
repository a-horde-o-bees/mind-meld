import type { Connection, ConnectionContext, WSMessage } from 'partyserver'
import * as Y from 'yjs'
import { YServer } from 'y-partyserver'
import { answerRoomCall, OperationError, writes, type RoomCall } from './agent'
import { History, HistoryError } from './history'
import { getAuth, sessionCookies, type SessionUser } from './auth'
import { canWrite, resolveRoomAccess, type Role } from './collections'
import { retentionOf } from './retention'
import type { Env } from './env'
import { creatorOverStorage, documentFull, recordDocumentBytes } from './limits'
import { joinSnapshot, snapshotKey, SNAPSHOT_COUNT_KEY, splitSnapshot, staleKeys } from './snapshot'
import { agentAuthor, authorsMessage, COLLECTIONS_MESSAGE, copiesMessage, readClient, recheckDue, type Author, type Ledger, LEDGER_KEY, NEW_LEDGER } from './room-ledger'

export const USER_HEADERS = {
  id: 'x-tp-user-id',
  name: 'x-tp-user-name',
  email: 'x-tp-user-email',
  image: 'x-tp-user-image',
} as const

export const ACCESS_HEADERS = {
  role: 'x-tp-role',
} as const

/** Where the Worker sends a room what an agent asked for. Only the Worker can: outside requests never reach a room. */
export const AGENT_PATH = '/agent'

/** Where the Worker asks a room to tell its open copies that their account's collections changed. */
export const COLLECTIONS_PATH = '/collections'

/** The first byte of a message that carries document state, as opposed to presence. */
const SYNC_MESSAGE = 0
/** The kinds of sync message that carry changes: a reply with what the room lacks, and a change as it is made. */
const SYNC_STEP_2 = 1
const SYNC_UPDATE = 2

const ROLES: readonly Role[] = ['owner', 'editor', 'reader']

const REPORT_INTERVAL_MS = 60 * 1000
const REPORT_BYTES = 64 * 1024

interface ConnState {
  user: SessionUser
  cookie: string
  role: Role
  /** The number this copy writes its changes under, when it said. */
  client: number | null
}

/**
 * One Durable Object per document.
 *
 * `YServer` owns the Yjs sync and awareness protocol and
 * the debounced save trigger; this subclass supplies storage, the authorisation
 * gate, and session revocation for sockets that are already open.
 */
export class DocRoom extends YServer<Env> {
  // An open document is otherwise billed for as long as a tab shows it. The
  // room sleeps between messages and wakes with its sockets and their state
  // but none of its memory, so the document and the ledger are reloaded from
  // storage on every wake.
  static override options = { hibernate: true }

  // A pending timer keeps a room awake and billed, so a change is saved as it
  // arrives. The library offers no way to save without a wait, and treats zero
  // as unset.
  static override callbackOptions = {
    debounceWait: 1,
    debounceMaxWait: 1,
  }

  private savedBytes = 0
  private receivedSinceSave = 0
  private chunkCount = 0
  private unsaved = false
  private ledger: Ledger = { ...NEW_LEDGER }
  private history = new History(this.ctx.storage)
  /** The account whose agent is writing, while the room makes that agent's change. */
  private agentOf: string | null | undefined

  /** Rebuild the document after a cold start. */
  override async onLoad(): Promise<void> {
    this.ledger = { ...NEW_LEDGER, ...(await this.ctx.storage.get<Ledger>(LEDGER_KEY)) }
    const stored = await this.readSnapshot()
    if (stored) {
      this.savedBytes = stored.byteLength
      Y.applyUpdate(this.document, stored)
    }
    // A document opens whether or not its history can be kept.
    try {
      await this.history.open(stored, Date.now())
      this.history.watch(this.document, (origin) => this.authorOf(origin))
    } catch (err) {
      console.error(`[room ${this.name}] history not opened:`, err)
    }
    this.document.on('update', () => {
      this.unsaved = true
    })
  }

  /** Who sent a change: the person behind the socket it came over, or the agent the room is writing for. */
  private authorOf(origin: unknown): string {
    const user = (origin as Connection<ConnState> | null)?.state?.user
    if (user) return user.id
    return this.agentOf ? `agent:${this.agentOf}` : 'agent'
  }

  /** Everything this document takes in storage: itself and its history. */
  private get storedBytes(): number {
    return this.savedBytes + this.history.bytes
  }

  override async onSave(): Promise<void> {
    // An agent's write saves before it answers, and the save the library then
    // triggers for the same change has nothing left to write.
    if (!this.unsaved) return
    this.unsaved = false
    const update = Y.encodeStateAsUpdate(this.document)
    this.savedBytes = update.byteLength
    this.receivedSinceSave = 0
    await this.writeSnapshot(update)
    await this.keepHistory()
    // A save follows every change that arrives; the database hears of a size
    // at most once a minute unless it moved a lot, and the next person to
    // open the document settles the rest.
    const moved = Math.abs(this.storedBytes - (this.ledger.reportedBytes ?? 0))
    if (
      this.ledger.reportedBytes === null ||
      moved >= REPORT_BYTES ||
      Date.now() - this.ledger.reportedAt >= REPORT_INTERVAL_MS
    ) {
      await this.accountForStorage()
    }
  }

  /**
   * Store the changes since the last save as history, and now and then thin
   * out what has aged. A failure costs history only: the document itself is
   * already saved.
   */
  private async keepHistory(): Promise<void> {
    try {
      await this.history.flush()
      // Done while the room is awake for a change anyway: a timer would wake it for nothing.
      if (this.history.compactDue(Date.now())) await this.history.compact(Date.now(), await retentionOf(this.env.DB, this.name))
    } catch (err) {
      console.error(`[room ${this.name}] history not kept:`, err)
    }
  }

  /**
   * Tell the database this document's size, and learn whether its creator has
   * stored more than an account may. A failure leaves the last answer standing:
   * the document itself is already saved.
   */
  private async accountForStorage(): Promise<void> {
    try {
      if (this.ledger.reportedBytes !== this.storedBytes) {
        await recordDocumentBytes(this.env.DB, this.name, this.storedBytes)
        this.ledger.reportedBytes = this.storedBytes
        this.ledger.reportedAt = Date.now()
      }
      this.ledger.overStorage = await creatorOverStorage(this.env.DB, this.name)
      await this.ctx.storage.put(LEDGER_KEY, this.ledger)
    } catch (err) {
      console.error(`[room ${this.name}] storage accounting failed:`, err)
    }
  }

  override async onMessage(connection: Connection<ConnState>, message: WSMessage): Promise<void> {
    if (typeof message !== 'string' && firstByte(message) === SYNC_MESSAGE) {
      this.receivedSinceSave += message.byteLength
      // Sessions are re-validated when the room is awake for a change anyway,
      // rather than on a timer that would wake it while nobody is editing.
      if (recheckDue(this.ledger, Date.now(), this.env)) {
        const closed = await this.recheckConnections()
        if (closed.has(connection.id)) return
      }
      // A removed record's contents are forgotten here, so a value written
      // into one is discarded as it is applied: the history reads it first.
      const update = this.isReadOnly(connection) ? null : syncUpdate(message)
      if (update) this.history.arriving(this.document, update)
    }
    super.onMessage(connection, message)
  }

  override async onRequest(request: Request): Promise<Response> {
    if (request.method === 'POST' && new URL(request.url).pathname === AGENT_PATH) {
      return this.answerAgent((await request.json()) as RoomCall, request.headers.get(USER_HEADERS.id))
    }
    if (request.method === 'POST' && new URL(request.url).pathname === COLLECTIONS_PATH) {
      this.broadcastCustomMessage(COLLECTIONS_MESSAGE)
      return new Response(null, { status: 204 })
    }
    if (request.method === 'POST') {
      await this.recheckConnections()
      return new Response(null, { status: 204 })
    }
    if (request.method !== 'DELETE') {
      return new Response('method not allowed', { status: 405 })
    }
    for (const connection of this.getConnections()) {
      connection.close(4404, 'document deleted')
    }
    await this.ctx.storage.deleteAll()
    return new Response(null, { status: 204 })
  }

  private async answerAgent(call: RoomCall, userId: string | null): Promise<Response> {
    if (writes(call)) {
      // A room woken by this call has not yet asked whether its creator is
      // over their storage; an agent's write is held to that like anyone's.
      await this.accountForStorage()
      if (this.ledger.overStorage || documentFull(this.savedBytes, this.receivedSinceSave)) {
        return Response.json({ error: 'This document cannot take changes: it is full, or the account that created it is out of storage.' }, { status: 400 })
      }
    }
    try {
      // An agent's change is written by the room itself, under the room's own
      // number, whichever person the agent acts for, so the room says whose
      // agent it is before each one.
      if (writes(call)) {
        this.broadcastCustomMessage(authorsMessage([agentAuthor(this.document.clientID, await this.nameOf(userId))]))
      }
      this.agentOf = userId
      const result = await answerRoomCall(this.document, call, this.history)
      // Saved before answering, so an agent is never told a change was made
      // that the room could still lose by being put to sleep.
      if (writes(call)) await this.onSave()
      return Response.json({ result })
    } catch (err) {
      if (err instanceof OperationError || err instanceof HistoryError) return Response.json({ error: err.message }, { status: 400 })
      throw err
    } finally {
      this.agentOf = undefined
    }
  }

  private async nameOf(userId: string | null): Promise<{ id: string; name: string } | null> {
    if (!userId) return null
    try {
      const found = await this.env.DB.prepare('select "name", "email" from "user" where "id" = ?').bind(userId).first<{ name: string | null; email: string }>()
      return found ? { id: userId, name: found.name || found.email } : null
    } catch (err) {
      console.error(`[room ${this.name}] could not name an agent's account:`, err)
      return null
    }
  }

  override async onConnect(connection: Connection<ConnState>, ctx: ConnectionContext): Promise<void> {
    const user = readUser(ctx.request)
    const role = ctx.request.headers.get(ACCESS_HEADERS.role) as Role | null
    if (!user || !role || !ROLES.includes(role)) {
      // The Worker gates upgrades before they reach here, so this is defence in
      // depth: a socket that arrives without an identity never joins the room.
      connection.close(4401, 'unauthorized')
      return
    }

    connection.setState({
      user,
      cookie: sessionCookies(ctx.request.headers.get('cookie') ?? ''),
      role,
      client: readClient(ctx.request.url),
    })
    // Nothing is saved while a room is closed for storage, so a save cannot be
    // what reopens it after its creator deletes something elsewhere.
    await this.accountForStorage()
    await super.onConnect(connection, ctx)
    this.announceCopies()
    this.announceAuthors()
  }

  override onClose(connection: Connection<ConnState>, code: number, reason: string, wasClean: boolean): void {
    super.onClose(connection, code, reason, wasClean)
    this.announceCopies(connection)
  }

  /**
   * Tell every open copy how many there are. A copy that is alone holds its
   * changes back for longer than one that someone else is watching.
   */
  private announceCopies(leaving?: Connection<ConnState>): void {
    const open = [...this.getConnections<ConnState>()].filter((connection) => connection.id !== leaving?.id)
    this.broadcastCustomMessage(copiesMessage(open.length), leaving)
  }

  /**
   * Tell every open copy who is behind each editor here. Sent only as someone
   * arrives: a copy keeps the names it has heard, so a change that lands just
   * as its author leaves still shows whose it was.
   */
  private announceAuthors(): void {
    const authors: Author[] = []
    for (const connection of this.getConnections<ConnState>()) {
      const state = connection.state
      if (state && state.client !== null) authors.push({ client: state.client, id: state.user.id, name: state.user.name })
    }
    this.broadcastCustomMessage(authorsMessage(authors))
  }

  /**
   * A CRDT client can write anything to its own copy, so a reader's updates are
   * dropped here; nothing stored inside the document could stop them.
   * Everyone's are dropped while the document is larger than a room holds or
   * its creator's account is over its storage.
   */
  override isReadOnly(connection: Connection<ConnState>): boolean {
    const role = connection.state?.role
    return !role || !canWrite(role) || this.ledger.overStorage || documentFull(this.savedBytes, this.receivedSinceSave)
  }

  /**
   * Re-validate every open socket's session and its place in the collection.
   *
   * Checking only at upgrade time would make "sign out everywhere" and a
   * removal from a collection cosmetic: new connections would be blocked while
   * already-connected clients kept syncing for as long as they stayed
   * connected. Returns the ids of the sockets it closed.
   */
  private async recheckConnections(): Promise<Set<string>> {
    const closed = new Set<string>()
    // Set before the first await, so changes arriving meanwhile do not each
    // start a check of their own.
    this.ledger.recheckedAt = Date.now()
    await this.ctx.storage.put(LEDGER_KEY, this.ledger)
    const connections = [...this.getConnections<ConnState>()]
    if (connections.length === 0) return closed

    const auth = getAuth(this.env)
    await Promise.all(
      connections.map(async (connection) => {
        const state = connection.state
        if (!state) return
        try {
          const session = await auth.api.getSession({
            headers: new Headers({ cookie: state.cookie }),
          })
          if (!session?.user || session.user.id !== state.user.id) {
            connection.close(4401, 'session ended')
            closed.add(connection.id)
            return
          }
          const access = await resolveRoomAccess(this.env.DB, state.user.id, this.name, null)
          if (!access) {
            connection.close(4403, 'access removed')
            closed.add(connection.id)
          } else if (access.role !== state.role) {
            connection.setState({ ...state, role: access.role })
          }
        } catch (err) {
          console.error('[room] session re-check failed:', err)
        }
      }),
    )
    return closed
  }

  private async readSnapshot(): Promise<Uint8Array | null> {
    const count = (await this.ctx.storage.get<number>(SNAPSHOT_COUNT_KEY)) ?? 0
    this.chunkCount = count
    if (count === 0) return null

    const keys = Array.from({ length: count }, (_, index) => snapshotKey(index))
    const stored = await this.ctx.storage.get<ArrayBuffer>(keys)
    const parts: Uint8Array[] = []
    for (const key of keys) {
      const chunk = stored.get(key)
      if (!chunk) {
        // A partially written snapshot is not safe to apply — treat the
        // document as empty rather than as silently truncated history.
        console.error(`[room ${this.name}] snapshot chunk ${key} missing; ignoring snapshot`)
        return null
      }
      parts.push(new Uint8Array(chunk))
    }
    return joinSnapshot(parts)
  }

  private async writeSnapshot(update: Uint8Array): Promise<void> {
    const parts = splitSnapshot(update)
    const chunks: Record<string, ArrayBuffer> = {}
    parts.forEach((part, index) => {
      chunks[snapshotKey(index)] = part.buffer as ArrayBuffer
    })

    const previous = this.chunkCount
    // Write chunks before the count so a crash mid-write leaves the old, still
    // complete snapshot addressable rather than a half-updated one.
    if (parts.length > 0) await this.ctx.storage.put(chunks)
    if (parts.length !== previous) await this.ctx.storage.put(SNAPSHOT_COUNT_KEY, parts.length)
    this.chunkCount = parts.length
    const stale = staleKeys(previous, parts.length)
    if (stale.length > 0) await this.ctx.storage.delete(stale)
  }
}

function firstByte(message: ArrayBuffer | ArrayBufferView): number | undefined {
  return message instanceof ArrayBuffer
    ? new Uint8Array(message, 0, Math.min(1, message.byteLength))[0]
    : new Uint8Array(message.buffer, message.byteOffset, Math.min(1, message.byteLength))[0]
}

/** The document changes a sync message carries, if it carries any. */
export function syncUpdate(message: ArrayBuffer | ArrayBufferView): Uint8Array | null {
  const bytes = message instanceof ArrayBuffer ? new Uint8Array(message) : new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
  let at = 0
  const number = (): number => {
    let value = 0
    for (let shift = 0; at < bytes.length; shift += 7) {
      const byte = bytes[at++]!
      value += (byte & 0x7f) * 2 ** shift
      if (byte < 0x80) return value
    }
    return Number.NaN
  }
  if (number() !== SYNC_MESSAGE) return null
  const kind = number()
  if (kind !== SYNC_STEP_2 && kind !== SYNC_UPDATE) return null
  const length = number()
  return Number.isSafeInteger(length) && at + length <= bytes.length ? bytes.subarray(at, at + length) : null
}

function readUser(request: Request): SessionUser | null {
  const id = request.headers.get(USER_HEADERS.id)
  const email = request.headers.get(USER_HEADERS.email)
  if (!id || !email) return null
  return {
    id,
    email,
    name: request.headers.get(USER_HEADERS.name) || email,
    image: request.headers.get(USER_HEADERS.image) || null,
  }
}
