import type { Connection, ConnectionContext, WSMessage } from 'partyserver'
import * as Y from 'yjs'
import { YServer } from 'y-partyserver'
import { answerRoomCall, NeedsAccepting, OperationError, readPast, versionsRead, writes, type PastRead, type RoomCall } from './agent'
import { History, HistoryError } from './history'
import { ContentsHistory } from './collection-history'
import { RoomWriters } from './room-writers'
import type { Loss } from './history-lost'
import { addConflicts } from './conflicts'
import { DOCUMENT_PLACES, type ConflictingPlaces } from '@mind-meld/core/collab/place-conflicts'
import { CONTENTS_PLACES } from '@mind-meld/core/collab/contents-conflicts'
import { ConflictGuard } from './conflict-guard'
import { CustomBlockSavers } from './custom-block-savers'
import { collectionOfListRoom } from './routing'
import { getAuth, sessionCookies, type SessionUser } from './auth'
import { canWrite, resolveRoomAccess, type Role } from './collections'
import { retentionOf } from './retention'
import type { Env } from './env'
import { collectionOverStorage, NOT_TAKING, recordDocumentBytes, type NotTaking } from './limits'
import { FOLD_ASKED_STAGES, FOLD_WAKE_STAGES, SavedDocument } from './saved-document'
import { DOCUMENT_BACKSTOP, DOCUMENT_LIMIT, removesOnly, sizeOf, type DocumentSize } from '@mind-meld/core/collab/fullness'
import { slim } from '@mind-meld/core/collab/slim'
import { readSeenMessage, type Seen } from '@mind-meld/core/lib/seen'
import { SYSTEM_WRITER } from '@mind-meld/core/lib/writers'
import { changedMessage, writersMessage, COLLECTIONS_MESSAGE, copiesMessage, LOOK_AGAIN_MESSAGE, recheckDue, savingMessage, type Ledger, LEDGER_KEY, NEW_LEDGER } from './room-ledger'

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

/** Set on a call to `AGENT_PATH` that a person made in the app, through the Worker, rather than their agent. */
export const AS_PERSON_HEADER = 'x-tp-as-person'

/** Where the Worker asks a room to discard its history before an instant, for one of the collection's editors. */
export const DISCARD_PATH = '/history/discard'

/** Where the Worker asks a room what it stores and what its history adds each day. */
export const SIZES_PATH = '/history/sizes'

/** Where the Worker asks a room for the bytes of its history's oldest state, or of one step too large for a page, sent as they are read. */
export const HISTORY_BYTES_PATH = '/history/bytes'

/** Where the Worker asks a room to tell its open copies that their account's collections changed. */
export const COLLECTIONS_PATH = '/collections'

/** What y-partyserver puts before a message of the app's own, as opposed to one of the sync protocol. */
const CUSTOM_PREFIX = '__YPS:'

/** The first byte of a message that carries document state, as opposed to presence. */
const SYNC_MESSAGE = 0
/** The kind of sync message that asks a copy for what the room lacks. */
const SYNC_STEP_1 = 0
/** The kinds of sync message that carry changes: a reply with what the room lacks, and a change as it is made. */
const SYNC_STEP_2 = 1
const SYNC_UPDATE = 2

const ROLES: readonly Role[] = ['editor', 'reader']

const REPORT_INTERVAL_MS = 60 * 1000
const REPORT_BYTES = 64 * 1024

/** What a room answers the Worker after discarding history. */
export interface DiscardAnswer {
  storedBefore: number
  storedAfter: number
  /** Set while part of the discard is still to be carried out: asking again carries out more. */
  underway?: true
  reopened: boolean
}

interface ConnState {
  user: SessionUser
  cookie: string
  role: Role
  /** What this copy last said it has on screen. Nothing until it says, so what it wrote while away is not taken as made there. */
  seen?: Seen | null
  /** Why this copy was last told the room takes none of its changes; absent while it takes them. */
  notTaking?: NotTaking
  /** Set once a change of this copy's is turned away for taking the document past its backstop, until the room takes the copy's answer to asking what it lacks. */
  overshot?: true
}

/**
 * One Durable Object per room: a document, or a collection's list of its documents.
 *
 * `YServer` owns the Yjs sync and awareness protocol and
 * the debounced save trigger; this subclass supplies storage, the authorisation
 * gate, and session revocation for sockets that are already open.
 */
export class Room extends YServer<Env> {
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

  private unsaved = false
  private ledger: Ledger = { ...NEW_LEDGER }
  private history = new History(this.ctx.storage)
  private saved = new SavedDocument(this.ctx.storage, this.history, () => this.name)
  /**
   * Asked for once the document is loaded, and bounded by what it was loaded
   * from: it listens for changes, and while anything listens Yjs encodes
   * every change it applies, which would encode the whole snapshot again.
   */
  private size!: DocumentSize
  private writers = new RoomWriters(this.document, (client) => this.history.used(client))
  private conflictGuard = new ConflictGuard(this.ctx.storage)
  /** On a collection's list alone, which keeps its custom blocks. */
  private savers: CustomBlockSavers | null = null
  /** On a collection's list alone, once its history is read: what each step of it changed (`ContentsHistory`). */
  private contents: ContentsHistory | null = null
  /** What combining has chosen between since the room last added any as conflicts. */
  private conflictsFound: Loss[] = []
  /**
   * Who the room is writing for, set only for the length of a synchronous
   * write: a slot held across an await would let another call's change take
   * this writer's name.
   */
  private writer: string | null = null
  /**
   * Whether a change has been turned away since the room last asked its copies
   * for what it lacks. Forgotten in sleep: a room asks every copy as it wakes.
   */
  private heldBack = false
  /** Whether the room takes the changes of the message being read. */
  private takingThis = false
  /**
   * The writer each open copy was last told writes under each number, by
   * socket. Forgotten in sleep, after which a copy is told each again once.
   */
  private told = new Map<string, Map<number, string>>()
  /** Handlers under way, which a reload waits for: each may hold the document it began with. */
  private busy = 0
  private idle: (() => void) | null = null
  /** Settles once a reload under way ends. No handler begins while one is. */
  private reloading: Promise<void> | null = null
  /** Stages of a fold left to it the next load carries out: one as the room wakes, more as it loads again for a request. */
  private stages = FOLD_WAKE_STAGES
  /** Set once the room has loaded its document since it woke. */
  private loaded = false
  /** An agent's call that wakes the room, seen before the room loads its document. */
  private waking: { request: Request; call: RoomCall } | null = null
  /** What the call that woke the room read of the past, read before the document was loaded, until the call is answered. */
  private woken: { request: Request; read: PastRead } | { request: Request; failed: unknown } | null = null

  /**
   * An agent's call that wakes the room to read the document at past
   * versions is seen before the document is loaded, so a document too large
   * to hold twice is not loaded only to be let go: the past is read first
   * (`onLoad`).
   */
  override async fetch(request: Request): Promise<Response> {
    if (!this.loaded && this.waking === null && request.method === 'POST' && new URL(request.url).pathname === AGENT_PATH) {
      try {
        this.waking = { request, call: (await request.clone().json()) as RoomCall }
      } catch {
        // Answered as any call that cannot be read.
      }
    }
    return super.fetch(request)
  }

  /** Rebuild the document after a cold start. */
  override async onLoad(): Promise<void> {
    this.ledger = { ...NEW_LEDGER, ...(await this.ctx.storage.get<Ledger>(LEDGER_KEY)) }
    const waking = this.waking
    this.waking = null
    const loaded = await this.saved.load(this.document, Date.now, this.stages, waking && versionsRead(waking.call).length > 0 ? (fitsTwice) => this.readBeforeLoading(waking, fitsTwice) : undefined)
    this.loaded = true
    this.size = sizeOf(this.document)
    if (loaded.exact) this.size.learn(loaded.bytes)
    else this.size.loadedFrom(loaded.bytes)
    slim(this.document)
    this.history.watch(
      this.document,
      (origin) => this.writerFor(origin),
      Date.now,
      (found) => this.conflictsFound.push(...found),
      (origin) => (origin as Connection<ConnState> | null)?.state?.seen ?? null,
    )
    this.writers.watch((origin) => this.writerFor(origin))
    // Before the change goes out to the copies.
    this.document.on('afterTransaction', (tr: Y.Transaction) => this.announceWriters(tr))
    await this.conflictGuard.load()
    this.conflictGuard.watch(
      this.document,
      (origin) => this.writerFor(origin),
      (at) => this.history.writerOf(at),
      (origin) => this.writerFor(origin) === SYSTEM_WRITER,
    )
    if (collectionOfListRoom(this.name) !== null) {
      this.savers = new CustomBlockSavers()
      this.savers.watch(this.document, (origin) => this.writerFor(origin) === SYSTEM_WRITER)
    }
    this.document.on('update', () => {
      this.unsaved = true
    })
  }

  /**
   * Hold the conflict entries to the room's record before anyone is served: after the
   * library starts sending each change to open copies and saving it, so a
   * conflict entry put right here reaches every copy and is kept.
   */
  override async onStart(): Promise<void> {
    await super.onStart()
    // A document still opens when its conflict entries cannot be reviewed; the next wake reviews them again.
    try {
      this.writeAs(SYSTEM_WRITER, () => this.conflictGuard.review(this.document, (at) => this.history.writerOf(at)))
      await this.conflictGuard.flush()
    } catch (err) {
      console.error(`[room ${this.name}] flags not reviewed:`, err)
    }
    try {
      if (this.savers) this.writeAs(SYSTEM_WRITER, () => this.savers!.review(this.document, (at) => this.history.writerOf(at)))
    } catch (err) {
      console.error(`[room ${this.name}] savers not reviewed:`, err)
    }
  }

  /** Who sent a change: whoever the room is writing for, or the person behind the socket it came over. */
  private writerFor(origin: unknown): string {
    if (this.writer !== null) return this.writer
    return (origin as Connection<ConnState> | null)?.state?.user?.id ?? 'agent'
  }

  /** Make the room's own change for `writer`. */
  private writeAs<T>(writer: string, write: () => T): T {
    this.writer = writer
    try {
      return write()
    } finally {
      this.writer = null
    }
  }

  /**
   * Save what changed as a row of history. The document itself is not
   * rewritten: a room loads it from its last snapshot and the rows since.
   */
  override async onSave(): Promise<void> {
    return this.within(() => this.save())
  }

  private async save(): Promise<void> {
    // An agent's write saves before it answers, and the save the library then
    // triggers for the same change has nothing left to write.
    if (!this.unsaved) return
    this.unsaved = false
    await this.saved.save(this.document)
    await this.thinHistory()
    // A save follows every change that arrives; the database hears of a size
    // at most once a minute unless it moved a lot, and the next person to
    // open the document settles the rest.
    const moved = Math.abs(this.saved.bytes - (this.ledger.reportedBytes ?? 0))
    if (
      this.ledger.reportedBytes === null ||
      moved >= REPORT_BYTES ||
      Date.now() - this.ledger.reportedAt >= REPORT_INTERVAL_MS
    ) {
      await this.accountForStorage()
    }
    this.askAgainIfTaking()
  }

  /**
   * Now and then, thin out the history that has aged. A failure costs old
   * history its tidying only.
   */
  private async thinHistory(): Promise<void> {
    // Done while the room is awake for a change anyway: a timer would wake it for nothing.
    if (this.history.compactDue(Date.now())) {
      try {
        await this.saved.thinHistory(Date.now(), await retentionOf(this.env.DB, this.name), this.document)
      } catch (err) {
        console.error(`[room ${this.name}] history not thinned:`, err)
      }
    }
    // A fold the thinning left to the next load comes as the room sleeps; one changed without a pause for that long loads again here.
    if (!this.saved.foldOverdue(Date.now())) return
    await this.alone(() => this.reload(FOLD_ASKED_STAGES))
    // What is left waits another day for the room to sleep, so one never left alone is held back at most once a day.
    await this.saved.waitAgain(Date.now())
  }

  /**
   * Tell the database this document's size, and learn whether its collection
   * stores more than a collection may. A failure leaves the last answer standing:
   * the document itself is already saved.
   */
  private async accountForStorage(): Promise<void> {
    try {
      if (this.ledger.reportedBytes !== this.saved.bytes) {
        await recordDocumentBytes(this.env.DB, this.name, this.saved.bytes)
        this.ledger.reportedBytes = this.saved.bytes
        this.ledger.reportedAt = Date.now()
      }
      this.ledger.overStorage = await collectionOverStorage(this.env.DB, this.name)
      await this.ctx.storage.put(LEDGER_KEY, this.ledger)
    } catch (err) {
      console.error(`[room ${this.name}] storage accounting failed:`, err)
    }
  }

  override async onMessage(connection: Connection<ConnState>, message: WSMessage): Promise<void> {
    return this.within(() => this.receive(connection, message))
  }

  private async receive(connection: Connection<ConnState>, message: WSMessage): Promise<void> {
    if (message === CUSTOM_PREFIX + LOOK_AGAIN_MESSAGE) return this.lookAgain(connection)
    let removal = false
    if (typeof message !== 'string' && byteAt(message, 0) === SYNC_MESSAGE) {
      // Sessions are re-validated when the room is awake for a change anyway,
      // rather than on a timer that would wake it while nobody is editing.
      if (recheckDue(this.ledger, Date.now(), this.env)) {
        const closed = await this.recheckConnections()
        if (closed.has(connection.id)) return
      }
      const update = syncUpdate(message)
      this.takingThis = update !== null && this.takes(connection, update, byteAt(message, 1) === SYNC_STEP_2)
      removal = this.takingThis && removesOnly(update!)
      // A removed record's contents are forgotten here, so a value written
      // into one is discarded as it is applied: the history reads it first.
      if (this.takingThis) this.history.arriving(this.document, update!)
    }
    super.onMessage(connection, message)
    this.takingThis = false
    // What it lacks of a copy that overshot may since have been removed there, and be small enough to take.
    if (removal && connection.state?.overshot) connection.send(syncStep1(this.document))
    // The change just read may be the one that filled the document, or a removal that brought it back under.
    this.askAgainIfTaking()
    await this.addFoundConflicts()
  }

  /**
   * An editor's copy came back into view while the room took none of its
   * changes: something elsewhere may have freed the collection meanwhile. A
   * room that takes changes has nothing to look at, so it answers nothing.
   */
  private async lookAgain(connection: Connection<ConnState>): Promise<void> {
    const role = connection.state?.role
    if (!role || !canWrite(role)) return
    if (connection.state?.overshot) connection.send(syncStep1(this.document))
    if (this.notTaking() === null) return
    await this.accountForStorage()
    this.askAgainIfTaking()
  }

  /**
   * Add, in the document, the values combining just chose between, each under
   * the writer the history recorded sending it. Combining forgets the one it
   * dropped, so this is the only moment both are known. Then hold every conflict entry
   * to what the room wrote. A failure costs the conflict in the document; the
   * history has its own.
   */
  private async addFoundConflicts(): Promise<void> {
    const found = this.conflictsFound
    this.conflictsFound = []
    try {
      if (found.length > 0) this.writeAs(SYSTEM_WRITER, () => addConflicts(this.document, found, (at) => this.history.writerOf(at), this.places()))
    } catch (err) {
      console.error(`[room ${this.name}] conflict not flagged:`, err)
    }
    await this.checkConflicts()
  }

  /** What can be in conflict here: a collection's list keeps the conflicts of its contents, a document those of its own. */
  private places(): ConflictingPlaces {
    return collectionOfListRoom(this.name) === null ? DOCUMENT_PLACES : CONTENTS_PLACES
  }

  /** Undo what anyone but the room wrote to a conflict entry, and keep a record of what the room wrote. Record who saved what a change saved. */
  private async checkConflicts(): Promise<void> {
    try {
      this.writeAs(SYSTEM_WRITER, () => this.conflictGuard.check(this.document, this.places()))
      await this.conflictGuard.flush()
    } catch (err) {
      console.error(`[room ${this.name}] flags not checked:`, err)
    }
    try {
      if (this.savers) this.writeAs(SYSTEM_WRITER, () => this.savers!.check(this.document, (at) => this.history.writerOf(at)))
    } catch (err) {
      console.error(`[room ${this.name}] savers not recorded:`, err)
    }
  }

  override async onRequest(request: Request): Promise<Response> {
    return this.within(() => this.answer(request))
  }

  private async answer(request: Request): Promise<Response> {
    if (request.method === 'POST' && new URL(request.url).pathname === DISCARD_PATH) {
      return Response.json(await this.discardHistory(((await request.json()) as { before: number }).before))
    }
    if (request.method === 'GET' && new URL(request.url).pathname === SIZES_PATH) {
      // A cut at a day the waiting fold reaches would free what that fold does: carried out first, every figure is exact.
      if (this.saved.foldPending) await this.alone(() => this.reload(FOLD_ASKED_STAGES))
      else if (this.saved.underway) await this.saved.tidyStep()
      const sizes = await this.saved.historySizes(this.document, Date.now())
      // The figures are read against what the collection stores, so the database is brought up to what they say.
      await this.accountForStorage()
      return Response.json(sizes)
    }
    if (request.method === 'GET' && new URL(request.url).pathname === HISTORY_BYTES_PATH) {
      return this.historyBytes(new URL(request.url).searchParams)
    }
    if (request.method === 'POST' && new URL(request.url).pathname === AGENT_PATH) {
      return this.answerAgent((await request.json()) as RoomCall, request.headers.get(USER_HEADERS.id), request)
    }
    if (request.method === 'POST' && new URL(request.url).pathname === COLLECTIONS_PATH) {
      this.broadcastCustomMessage(COLLECTIONS_MESSAGE)
      return new Response(null, { status: 204 })
    }
    if (request.method === 'POST') {
      await this.recheckConnections()
      // Sent after a move too, which may have taken the document out of a full collection.
      await this.accountForStorage()
      this.askAgainIfTaking()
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

  /**
   * Discard the history made before `before`. Not a change to the document,
   * so it is made while the room takes no changes: it is how a full
   * collection is freed. Answers what the document stored before and after,
   * and whether this took the collection from full to not, which the Worker
   * then tells the collection's other rooms.
   */
  private async discardHistory(before: number): Promise<DiscardAnswer> {
    await this.accountForStorage()
    const full = this.ledger.overStorage
    let storedBefore = 0
    // Answered once the discard is carried out, so what it says is freed is.
    await this.alone(async () => {
      storedBefore = this.saved.bytes
      if ((await this.saved.discardHistory(this.document, before)) || this.saved.foldPending) await this.reload(FOLD_ASKED_STAGES)
      else if (this.saved.underway) await this.saved.tidyStep()
    })
    await this.accountForStorage()
    this.askAgainIfTaking()
    return { storedBefore, storedAfter: this.saved.bytes, reopened: full && !this.ledger.overStorage, ...(this.saved.underway ? { underway: true as const } : {}) }
  }

  private async historyBytes(query: URLSearchParams): Promise<Response> {
    const of = query.get('of') === 'oldest' ? 'oldest' : Number(query.get('of'))
    const generation = Number(query.get('generation'))
    if ((of !== 'oldest' && !Number.isSafeInteger(of)) || !Number.isSafeInteger(generation)) return Response.json({ error: 'not a part of history' }, { status: 400 })
    const parts = await this.history.bytesOf(of, generation)
    if (!parts) return Response.json({ error: 'The history changed while it was opened.', changed: true }, { status: 409 })
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await parts.next()
        if (next.done) controller.close()
        else controller.enqueue(next.value)
      },
      async cancel() {
        await parts.return(undefined)
      },
    })
    return new Response(body, { headers: { 'content-type': 'application/octet-stream' } })
  }

  /** Run `handle`, one of the room's handlers, once no reload is under way, counted while it runs. */
  private async within<T>(handle: () => Promise<T>): Promise<T> {
    while (this.reloading) await this.reloading
    this.busy++
    try {
      return await handle()
    } finally {
      this.busy--
      if (this.busy === 0) this.idle?.()
    }
  }

  /**
   * Run `work` from inside a handler once every other handler has ended,
   * letting none begin until it ends: those that arrive meanwhile wait, and
   * run in turn once it has.
   */
  private async alone(work: () => Promise<void>): Promise<void> {
    this.busy--
    try {
      while (this.reloading) await this.reloading
      let release!: () => void
      this.reloading = new Promise<void>((resolve) => (release = resolve))
      try {
        while (this.busy > 0) await new Promise<void>((resolve) => (this.idle = resolve))
        this.idle = null
        await work()
      } finally {
        this.reloading = null
        release()
      }
    } finally {
      this.busy++
    }
  }

  /**
   * Load the document again in place of the one the room holds, which goes
   * first, so the two are never held at once: a large document fits an
   * isolate once, not twice. Carries out up to `stages` stages of a fold
   * left to the load (`History.foldInStages`). Everything
   * the room holds unsaved is saved first, and the load ends as a wake does,
   * asking every open copy for what the room lacks; the copies stay
   * connected. `meanwhile` runs between the two, with no document held, and
   * the document is loaded again whether or not it succeeds. Run alone. A
   * load that fails resets the room, whose next wake loads it from what is
   * stored.
   */
  private async reload(stages: number, meanwhile?: () => Promise<void>): Promise<void> {
    await this.saved.save(this.document)
    this.unsaved = false
    await this.conflictGuard.flush()
    this.letDocumentGo()
    this.stages = stages
    try {
      await meanwhile?.()
    } finally {
      try {
        await this.onStart()
      } catch (err) {
        console.error(`[room ${this.name}] document not loaded again:`, err)
        this.ctx.abort('document not loaded again')
        throw err
      } finally {
        this.stages = FOLD_WAKE_STAGES
      }
    }
  }

  /** Read what the call that woke the room reads of the past, where the document does not fit twice, before the document is loaded. */
  private async readBeforeLoading({ request, call }: { request: Request; call: RoomCall }, fitsTwice: boolean): Promise<void> {
    if (fitsTwice) return
    try {
      this.woken = { request, read: await readPast(call, this.history) }
    } catch (failed) {
      this.woken = { request, failed }
    }
  }

  /**
   * What a call reads of the document's past, read with the room's document
   * let go where the two would not fit an isolate together: the room loads
   * its document again once the past is read, as `reload` does, and every
   * version built is let go before the document is loaded, so the room never
   * holds a version beside its document. Undefined where the call reads no
   * past, or both fit; the call then reads the past as it is answered.
   */
  private async readApart(call: RoomCall, request: Request): Promise<PastRead | undefined> {
    const woken = this.woken
    if (woken?.request === request) {
      this.woken = null
      if ('failed' in woken) throw woken.failed
      return woken.read
    }
    if (versionsRead(call).length === 0 || this.saved.fitsTwice) return undefined
    let read!: PastRead
    await this.alone(() =>
      this.reload(FOLD_WAKE_STAGES, async () => {
        read = await readPast(call, this.history)
      }),
    )
    return read
  }

  /** Put a fresh, empty document in place of the room's, with everything watching it made anew; nothing keeps the old one. */
  private letDocumentGo(): void {
    // y-partyserver makes its document once and offers no way to load another; its class is not exported, so it is made from the one held.
    const fresh = new (this.document.constructor as new () => typeof this.document)()
    ;(this as unknown as { document: typeof fresh }).document = fresh
    this.size = sizeOf(fresh)
    this.writers = new RoomWriters(fresh, (client) => this.history.used(client))
    this.conflictGuard = new ConflictGuard(this.ctx.storage)
    this.savers = null
  }

  private async answerAgent(call: RoomCall, userId: string | null, request: Request): Promise<Response> {
    if (writes(call) || call.call === 'what_if') {
      // A room woken by this call has not yet asked whether its collection is
      // full; an agent's write is held to that like anyone's,
      // and a what-if answers as the write would.
      await this.accountForStorage()
      this.askAgainIfTaking()
    }
    const writer = userId ? (request.headers.get(AS_PERSON_HEADER) === '1' ? userId : `agent:${userId}`) : 'agent'
    try {
      if (call.call === 'writers') return Response.json({ result: [...new Set([...this.history.writers(), ...this.conflictGuard.writers(this.document)])] })
      if (call.call === 'contents_history' && collectionOfListRoom(this.name) !== null) this.contents ??= new ContentsHistory(this.name, this.history)
      const read = await this.readApart(call, request)
      const collectionFull = this.ledger.overStorage ? NOT_TAKING.collection : undefined
      const result = await answerRoomCall(this.document, call, this.history, (write, as) => this.writeAs(as ?? writer, write), collectionFull, read, this.contents)
      if (writes(call)) await this.checkConflicts()
      // Saved before answering, so an agent is never told a change was made
      // that the room could still lose by being put to sleep.
      if (writes(call)) await this.save()
      return Response.json({ result })
    } catch (err) {
      // A refusal for what the changes would do carries each consequence as data, for the agent to weigh.
      if (err instanceof NeedsAccepting) return Response.json({ error: err.message, consequences: err.consequences }, { status: 400 })
      if (err instanceof OperationError || err instanceof HistoryError) return Response.json({ error: err.message }, { status: 400 })
      throw err
    }
  }

  override async onConnect(connection: Connection<ConnState>, ctx: ConnectionContext): Promise<void> {
    return this.within(() => this.join(connection, ctx))
  }

  private async join(connection: Connection<ConnState>, ctx: ConnectionContext): Promise<void> {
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
    })
    // Nothing is saved while a room is closed for storage, so a save cannot be
    // what reopens it after something elsewhere in its collection is deleted.
    await this.accountForStorage()
    // The library asks the joining copy itself. An editor's copy is told here if the room takes none of its changes.
    this.askAgainIfTaking(connection)
    await super.onConnect(connection, ctx)
    this.announceCopies()
    await this.tellChanged(connection)
  }

  /** Tell a copy of a document as it joins when the document last changed, which its copy, offline or never opened here, cannot know. */
  private async tellChanged(connection: Connection<ConnState>): Promise<void> {
    if (collectionOfListRoom(this.name) !== null) return
    try {
      this.sendCustomMessage(connection, changedMessage(await this.history.changedAt()))
    } catch (err) {
      // A copy that is not told shows no time until it sees a change.
      console.error(`[room ${this.name}] not told when it last changed:`, err)
    }
  }

  /** A copy says what it has on screen, for the history to keep with the changes it makes there. */
  override onCustomMessage(connection: Connection<ConnState>, message: string): void {
    const seen = readSeenMessage(message)
    const state = connection.state
    if (seen === undefined || !state) return
    connection.setState({ ...state, seen })
  }

  override onClose(connection: Connection<ConnState>, code: number, reason: string, wasClean: boolean): void {
    super.onClose(connection, code, reason, wasClean)
    this.told.delete(connection.id)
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
   * Tell each open copy, ahead of a change it is about to be sent, who sent
   * it: the socket it came over, or who the room wrote it for, as the history
   * credits it. Never what a copy says of itself, nor who first wrote under
   * its numbers, since any copy can write under any number. A copy keeps
   * what it is told, so each is told again only when a number's writer
   * differs from what it last heard.
   */
  private announceWriters(tr: Y.Transaction): void {
    const moved = [...tr.afterState].filter(([client, clock]) => clock > (tr.beforeState.get(client) ?? 0)).map(([client]) => client)
    if (moved.length === 0) return
    const writer = this.writerFor(tr.origin)
    // The copy a change came from has it already.
    const from = (tr.origin as Connection<ConnState> | null)?.id
    for (const connection of this.getConnections<ConnState>()) {
      if (connection.id === from) continue
      const told = this.told.get(connection.id) ?? new Map<number, string>()
      this.told.set(connection.id, told)
      const fresh = moved.filter((client) => told.get(client) !== writer)
      if (fresh.length === 0) continue
      for (const client of fresh) told.set(client, writer)
      this.sendCustomMessage(connection, writersMessage(fresh.map((client) => ({ client, writer }))))
    }
  }

  /** Whether the room takes the changes of the message it is reading, as `takes` judged them. */
  override isReadOnly(connection: Connection<ConnState>): boolean {
    const role = connection.state?.role
    return !role || !canWrite(role) || !this.takingThis
  }

  /**
   * Whether the room takes an update a copy sent. A CRDT client can write
   * anything to its own copy, so a reader's are dropped here; nothing stored
   * inside the document could stop them. Short of its backstop a document
   * takes every editor's, past its limit too, so changes made apart are all
   * kept; the channel on each device stops additions at the limit. Past the
   * backstop, or while its collection is over its storage, it takes only
   * removals. An update that would itself take the document past the
   * backstop, or start a new one past its limit, is turned away from that
   * copy alone.
   */
  private takes(connection: Connection<ConnState>, update: Uint8Array, whole: boolean): boolean {
    const state = connection.state
    if (!state || !canWrite(state.role)) return false
    if (removesOnly(update)) return true
    if (this.notTaking() !== null) {
      this.heldBack = true
      return false
    }
    const starting = this.document.store.clients.size === 0
    if (starting ? update.byteLength > DOCUMENT_LIMIT : this.size.wouldPass(update.byteLength, DOCUMENT_BACKSTOP)) {
      if (!state.overshot) connection.setState({ ...state, overshot: true })
      return false
    }
    // A copy's answer to the room asking for what it lacks carries everything the copy holds that the room does not.
    if (whole && state.overshot) connection.setState({ ...state, overshot: undefined })
    return true
  }

  /** Why the room takes no changes but removals, or null while it takes them. A document past its backstop stays so whatever its collection frees. */
  private notTaking(): NotTaking | null {
    if (this.size.reaches(DOCUMENT_BACKSTOP)) return 'document'
    return this.ledger.overStorage ? 'collection' : null
  }

  /** Why the room takes none of a copy's changes but removals, or null while it takes them. */
  private notTakingFrom(state: ConnState): NotTaking | null {
    if (!canWrite(state.role)) return null
    return this.notTaking() ?? (state.overshot ? 'change' : null)
  }

  /**
   * Tell each editor's open copy when whether the room takes its changes, or
   * why not, differs from what it was last told. A copy starts out taken to
   * be saving, and a reader's changes are never kept, so a reader is told
   * nothing. What each copy was told is kept with its socket, which outlasts
   * the room's sleep.
   */
  private tellSaving(): void {
    for (const connection of this.getConnections<ConnState>()) {
      const state = connection.state
      if (!state) continue
      const due = this.notTakingFrom(state)
      if ((state.notTaking ?? null) === due) continue
      connection.setState({ ...state, notTaking: due ?? undefined })
      this.sendCustomMessage(connection, savingMessage(due))
    }
  }

  /**
   * Once the room takes changes again, ask every open copy for what the room
   * lacks. A copy sends each change once, so one turned away would otherwise
   * wait for that copy to reconnect, and every later change from it with it.
   */
  private askAgainIfTaking(except?: Connection<ConnState>): void {
    this.tellSaving()
    if (!this.heldBack || this.notTaking() !== null) return
    this.heldBack = false
    const ask = syncStep1(this.document)
    for (const connection of this.getConnections()) {
      if (connection.id !== except?.id) connection.send(ask)
    }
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
}

function byteAt(message: ArrayBuffer | ArrayBufferView, index: number): number | undefined {
  return message instanceof ArrayBuffer ? new Uint8Array(message)[index] : new Uint8Array(message.buffer, message.byteOffset, message.byteLength)[index]
}

/** A sync message asking a copy for what `doc` lacks: everything it holds past `doc`'s state vector. */
function syncStep1(doc: Y.Doc): Uint8Array {
  const vector = Y.encodeStateVector(doc)
  const head: number[] = [SYNC_MESSAGE, SYNC_STEP_1]
  for (let length = vector.byteLength; ; length = Math.floor(length / 128)) {
    if (length < 0x80) {
      head.push(length)
      break
    }
    head.push((length & 0x7f) | 0x80)
  }
  const message = new Uint8Array(head.length + vector.byteLength)
  message.set(head)
  message.set(vector, head.length)
  return message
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
    name: request.headers.get(USER_HEADERS.name) ?? '',
    image: request.headers.get(USER_HEADERS.image) || null,
  }
}
