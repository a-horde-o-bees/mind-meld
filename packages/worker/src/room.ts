import type { Connection, ConnectionContext, WSMessage } from 'partyserver'
import * as Y from 'yjs'
import { YServer } from 'y-partyserver'
import { answerRoomCall, OperationError, writes, type RoomCall } from './agent'
import { getAuth, sessionCookies, type SessionUser } from './auth'
import { canWrite, resolveRoomAccess, type Role } from './collections'
import type { Env } from './env'
import { creatorOverStorage, documentFull, recordDocumentBytes } from './limits'
import { joinSnapshot, snapshotKey, SNAPSHOT_COUNT_KEY, splitSnapshot, staleKeys } from './snapshot'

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

const ROLES: readonly Role[] = ['owner', 'editor', 'reader']

const DEFAULT_REVOCATION_INTERVAL_MS = 5 * 60 * 1000

const REPORT_INTERVAL_MS = 60 * 1000
const REPORT_BYTES = 64 * 1024

function revocationIntervalMs(env: Env): number {
  const configured = Number.parseInt(env.MIND_MELD_SESSION_RECHECK_MS ?? '', 10)
  // Anything under a second would spend more time checking than syncing.
  return Number.isFinite(configured) && configured >= 1000 ? configured : DEFAULT_REVOCATION_INTERVAL_MS
}

interface ConnState {
  user: SessionUser
  cookie: string
  role: Role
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
  // but none of its memory, so the document is reloaded from storage and the
  // clients keep the list of who is present correct themselves.
  static override options = { hibernate: true }

  static override callbackOptions = {
    debounceWait: 2000,
    debounceMaxWait: 15000,
  }

  private savedBytes = 0
  private receivedSinceSave = 0
  private reportedBytes: number | null = null
  private reportedAt = 0
  private overStorage = false

  /** Rebuild the document after a cold start. */
  override async onLoad(): Promise<Y.Doc | void> {
    const stored = await this.readSnapshot()
    if (!stored) return
    this.savedBytes = stored.byteLength
    const doc = new Y.Doc()
    Y.applyUpdate(doc, stored)
    return doc
  }

  override async onSave(): Promise<void> {
    const update = Y.encodeStateAsUpdate(this.document)
    this.savedBytes = update.byteLength
    this.receivedSinceSave = 0
    await this.writeSnapshot(update)
    // A save follows every pause in typing; the database hears of a size at
    // most once a minute unless it moved a lot, and the alarm settles the rest.
    const moved = Math.abs(this.savedBytes - (this.reportedBytes ?? 0))
    if (this.reportedBytes === null || moved >= REPORT_BYTES || Date.now() - this.reportedAt >= REPORT_INTERVAL_MS) {
      await this.accountForStorage()
    }
  }

  /**
   * Tell the database this document's size, and learn whether its creator has
   * stored more than an account may. A failure leaves the last answer standing:
   * the document itself is already saved.
   */
  private async accountForStorage(): Promise<void> {
    try {
      if (this.reportedBytes !== this.savedBytes) {
        await recordDocumentBytes(this.env.DB, this.name, this.savedBytes)
        this.reportedBytes = this.savedBytes
        this.reportedAt = Date.now()
      }
      this.overStorage = await creatorOverStorage(this.env.DB, this.name)
    } catch (err) {
      console.error(`[room ${this.name}] storage accounting failed:`, err)
    }
  }

  override onMessage(connection: Connection<ConnState>, message: WSMessage): void {
    // Sync messages only (type 0): presence arrives every 30 seconds whether or
    // not anything is saved, and would otherwise count towards a full document.
    if (typeof message !== 'string' && firstByte(message) === 0) {
      this.receivedSinceSave += message.byteLength
    }
    super.onMessage(connection, message)
  }

  override async onRequest(request: Request): Promise<Response> {
    if (request.method === 'POST' && new URL(request.url).pathname === AGENT_PATH) {
      return this.answerAgent((await request.json()) as RoomCall)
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

  private async answerAgent(call: RoomCall): Promise<Response> {
    if (writes(call)) {
      // A room woken by this call has not yet asked whether its creator is
      // over their storage; an agent's write is held to that like anyone's.
      await this.accountForStorage()
      if (this.overStorage || documentFull(this.savedBytes, this.receivedSinceSave)) {
        return Response.json({ error: 'This document cannot take changes: it is full, or the account that created it is out of storage.' }, { status: 400 })
      }
    }
    try {
      const result = answerRoomCall(this.document, call)
      // Saved before answering, so an agent is never told a change was made
      // that the room could still lose by being put to sleep.
      if (writes(call)) await this.onSave()
      return Response.json({ result })
    } catch (err) {
      if (err instanceof OperationError) return Response.json({ error: err.message }, { status: 400 })
      throw err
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

    connection.setState({ user, cookie: sessionCookies(ctx.request.headers.get('cookie') ?? ''), role })
    // Nothing is saved while a room is closed for storage, so a save cannot be
    // what reopens it after its creator deletes something elsewhere.
    await this.accountForStorage()
    await this.scheduleRevocationCheck()
    await super.onConnect(connection, ctx)
  }

  /**
   * A CRDT client can write anything to its own copy, so a reader's updates are
   * dropped here; nothing stored inside the document could stop them.
   * Everyone's are dropped while the document is larger than a room holds or
   * its creator's account is over its storage.
   */
  override isReadOnly(connection: Connection<ConnState>): boolean {
    const role = connection.state?.role
    return !role || !canWrite(role) || this.overStorage || documentFull(this.savedBytes, this.receivedSinceSave)
  }

  /**
   * Re-validate every open socket's session and its place in the collection.
   *
   * Checking only at upgrade time would make "sign out everywhere" and a
   * removal from a collection cosmetic: new connections would be blocked while
   * already-connected clients kept syncing for as long as they stayed
   * connected.
   */
  override async onAlarm(): Promise<void> {
    if ((await this.recheckConnections()) === 0) return
    await this.accountForStorage()
    await this.scheduleRevocationCheck()
  }

  private async recheckConnections(): Promise<number> {
    const connections = [...this.getConnections<ConnState>()]
    if (connections.length === 0) return 0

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
            return
          }
          const access = await resolveRoomAccess(this.env.DB, state.user.id, this.name, null)
          if (!access) {
            connection.close(4403, 'access removed')
          } else if (access.role !== state.role) {
            connection.setState({ ...state, role: access.role })
          }
        } catch (err) {
          console.error('[room] session re-check failed:', err)
        }
      }),
    )
    return connections.length
  }

  private async scheduleRevocationCheck(): Promise<void> {
    const existing = await this.ctx.storage.getAlarm()
    if (existing === null) {
      await this.ctx.storage.setAlarm(Date.now() + revocationIntervalMs(this.env))
    }
  }

  private async readSnapshot(): Promise<Uint8Array | null> {
    const count = (await this.ctx.storage.get<number>(SNAPSHOT_COUNT_KEY)) ?? 0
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

    const previous = (await this.ctx.storage.get<number>(SNAPSHOT_COUNT_KEY)) ?? 0
    // Write chunks before the count so a crash mid-write leaves the old, still
    // complete snapshot addressable rather than a half-updated one.
    if (parts.length > 0) await this.ctx.storage.put(chunks)
    await this.ctx.storage.put(SNAPSHOT_COUNT_KEY, parts.length)
    const stale = staleKeys(previous, parts.length)
    if (stale.length > 0) await this.ctx.storage.delete(stale)
  }
}

function firstByte(message: ArrayBuffer | ArrayBufferView): number | undefined {
  return message instanceof ArrayBuffer
    ? new Uint8Array(message, 0, Math.min(1, message.byteLength))[0]
    : new Uint8Array(message.buffer, message.byteOffset, Math.min(1, message.byteLength))[0]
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
