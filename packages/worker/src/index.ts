import { requireMcpAuth } from '@better-auth/mcp'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { routePartykitRequest } from 'partyserver'
import { accountFootprint, agentApproved, deleteAccount, listAgentApps, revokeAgentApp } from './account'
import type { RoomCall } from './agent'
import { getAuth, getSessionUser, mcpResource, serverConfig, type SessionUser } from './auth'
import {
  canWrite,
  CollectionError,
  createCollection,
  deleteCollection,
  listCollections,
  orderCollections,
  registerDocument,
  renameCollection,
  resolveRoomAccess,
  roomsToDelete,
  storageOfDocuments,
  locateDocument,
  moveDocument,
  unregisterDocument,
} from './collections'
import { listVar, type Env } from './env'
import { readAccountRetention, readCollectionRetention, setAccountRetention, setCollectionRetention } from './retention'
import { CAPS, collectionStoresTooMuch, storageOfCollections } from './limits'
import { readAppearance, setAppearance } from './appearance'
import { namesOf } from './history-names'
import { accountOf } from '@mind-meld/document/lib/writers'
import { inviteEmail, sendMail } from './mailer'
import {
  addPerson,
  cancelInvite,
  declineInvite,
  joinCollection,
  listReceivedInvites,
  listMembers,
  personalRoomOf,
  personalRoomOfAddress,
  personalRoomsOfMembers,
  removeMember,
  roomsOf,
  setRole,
} from './members'
import { agentServer, ToolError } from './mcp'
import { ACCESS_HEADERS, AGENT_PATH, COLLECTIONS_PATH, DISCARD_PATH, HISTORY_BYTES_PATH, SIZES_PATH, USER_HEADERS, type DiscardAnswer } from './room'
import { readMark, type StepsPage } from './history'
import { collectionOfListRoom, listRoomOf, isValidRoom } from './routing'

export { Room } from './room'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/.well-known/assetlinks.json') {
      return assetLinks(env)
    }

    // The second pattern is what an agent app fetches to learn where and how
    // to sign in; the sign-in plugins answer it from the same handler.
    if (url.pathname.startsWith('/api/auth/') || OAUTH_DISCOVERY.test(url.pathname)) {
      return getAuth(env).handler(request)
    }

    if (url.pathname === '/mcp') {
      return serveAgents(request, env)
    }

    // Which optional sign-in methods are live, so the client only renders
    // buttons the server will honour, plus an identity a cached client checks
    // at boot. Public by design: it holds booleans, never credentials.
    if (url.pathname === '/api/config') {
      return json(serverConfig(env))
    }

    if (url.pathname === '/api/me') {
      const user = await getSessionUser(env, request)
      return user ? json({ user }) : json({ user: null }, 401)
    }

    if (url.pathname === '/api/usage') {
      const user = await getSessionUser(env, request)
      if (!user) return json({ error: 'sign in required' }, 401)
      const [collections, used] = await Promise.all([listCollections(env.DB, user.id), storageOfCollections(env.DB, user.id)])
      return json({
        collections: collections.map((collection) => ({
          id: collection.id,
          name: collection.name,
          used: used.get(collection.id) ?? 0,
          limit: CAPS.storageBytesPerCollection,
        })),
      })
    }

    if (url.pathname === '/api/account' || url.pathname === '/api/account/agents' || url.pathname === '/api/account/history' || url.pathname === '/api/account/appearance') {
      return answering(() => handleAccountRequest(request, env, url, ctx))
    }

    if (url.pathname.startsWith('/api/rooms/')) {
      return answering(() => handleRoomRequest(request, env, url, ctx))
    }

    if (url.pathname === '/api/collections' || url.pathname.startsWith('/api/collections/')) {
      return answering(() => handleCollectionRequest(request, env, url, ctx))
    }

    const synced = await routePartykitRequest(request, env, {
      // A room takes plain requests only from this Worker, which asks it to
      // wipe itself or re-check its sockets. Passed through from outside, the
      // same request would let anyone who knows a room's name do that.
      onBeforeRequest: () => new Response('not found', { status: 404 }),
      onBeforeConnect: async (req, lobby) => {
        if (!isValidRoom(lobby.name)) {
          return new Response('unknown room', { status: 404 })
        }
        const user = await getSessionUser(env, req)
        if (!user) {
          return new Response('sign in required', { status: 401 })
        }
        const claimed = new URL(req.url).searchParams.get('collection')
        const access = await resolveRoomAccess(env.DB, user.id, lobby.name, claimed)
        if (!access) {
          return new Response('no access to this room', { status: 403 })
        }
        // Hand the resolved identity to the room. The room never trusts the
        // client for this, and never has to re-derive it on every message.
        const headers = new Headers(req.headers)
        headers.set(USER_HEADERS.id, user.id)
        headers.set(USER_HEADERS.name, user.name)
        headers.set(USER_HEADERS.email, user.email)
        if (user.image) headers.set(USER_HEADERS.image, user.image)
        headers.set(ACCESS_HEADERS.role, access.role)
        return new Request(req.url, {
          method: req.method,
          headers,
          body: req.body,
        })
      },
    })
    if (synced) return synced

    return env.ASSETS.fetch(request)
  },
} satisfies ExportedHandler<Env>

const OAUTH_DISCOVERY = /^\/\.well-known\/(?:oauth-authorization-server|oauth-protected-resource|openid-configuration)(?:\/|$)/

/**
 * The MCP endpoint. A request gets in only with an access token this Worker
 * issued for this address, after a person signed in and approved the agent;
 * without one it is told where to send the person to do that.
 */
function serveAgents(request: Request, env: Env): Promise<Response> {
  const protect = requireMcpAuth(
    getAuth(env),
    async (authorised, claims) => {
      const userId = claims.sub
      if (!userId) return json({ error: 'the token names no account' }, 401)
      if (typeof claims.azp !== 'string' || !(await agentApproved(env.DB, userId, claims.azp))) {
        return json({ error: 'this app is no longer approved for the account' }, 401)
      }
      const access = { db: env.DB, userId, origin: env.APP_URL, rooms: (room: string, call: RoomCall) => askRoom(env, room, call, userId) }
      // Nothing is kept between requests, so there is nothing to stream:
      // every answer is one JSON body.
      return createMcpHandler(() => agentServer(access), { responseMode: 'json' }).fetch(authorised)
    },
    { resource: mcpResource(env) },
  )
  return protect(request)
}

/** JSON a request carried, or null when it is not JSON. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function askRoom(env: Env, room: string, call: RoomCall, userId: string): Promise<unknown> {
  const response = await env.Room.get(env.Room.idFromName(room)).fetch(
    new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify(call), headers: { [USER_HEADERS.id]: userId } }),
  )
  if (response.status === 400) {
    const { error, consequences } = (await response.json()) as { error: string; consequences?: unknown[] }
    throw new ToolError(error, consequences)
  }
  if (!response.ok) throw new Error(`room ${room} answered ${response.status}`)
  return ((await response.json()) as { result: unknown }).result
}

async function answering(handle: () => Promise<Response>): Promise<Response> {
  try {
    return await handle()
  } catch (err) {
    if (err instanceof CollectionError) return json({ error: err.message }, err.status)
    throw err
  }
}

async function wipeRoom(env: Env, name: string): Promise<void> {
  const stub = env.Room.get(env.Room.idFromName(name))
  await stub.fetch(new Request('https://room.internal/', { method: 'DELETE' }))
}

/**
 * The signed-in person's own account: the agent apps they approved, and the
 * account itself.
 */
async function handleAccountRequest(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const user = await getSessionUser(env, request)
  if (!user) return json({ error: 'sign in required' }, 401)
  const body = async () => ((await request.json().catch(() => null)) ?? {}) as { clientId?: unknown; email?: unknown; days?: unknown; diffMark?: unknown }

  if (url.pathname === '/api/account/agents') {
    if (request.method === 'GET') return json({ apps: await listAgentApps(env.DB, user.id) })
    if (request.method === 'DELETE') {
      await revokeAgentApp(env.DB, user.id, (await body()).clientId)
      return json({ ok: true })
    }
    return json({ error: 'method not allowed' }, 405)
  }

  if (url.pathname === '/api/account/history') {
    if (request.method === 'GET') return json(await readAccountRetention(env.DB, user.id))
    if (request.method === 'PUT') return json(await setAccountRetention(env.DB, user.id, await body()))
    if (request.method === 'DELETE') return json(await setAccountRetention(env.DB, user.id, null))
    return json({ error: 'method not allowed' }, 405)
  }

  if (url.pathname === '/api/account/appearance') {
    if (request.method === 'GET') return json(await readAppearance(env.DB, user.id))
    if (request.method === 'PUT') return json(await setAppearance(env.DB, user.id, await body()))
    return json({ error: 'method not allowed' }, 405)
  }

  if (request.method !== 'DELETE') return json({ error: 'method not allowed' }, 405)
  const { email } = await body()
  // Checked here as well as in the delete, so a wrong address wipes nothing.
  if (typeof email !== 'string' || email.trim().toLowerCase() !== user.email.toLowerCase()) {
    return json({ error: 'Type the email address of this account to delete it.' }, 400)
  }
  const footprint = await accountFootprint(env.DB, user.id)
  // Storage goes before the rows that name it, as when a collection is deleted.
  await Promise.all(footprint.rooms.map((room) => wipeRoom(env, room)))
  await deleteAccount(env.DB, user, email)
  // The session went with the account; this is for the cookies that clear it from the browser.
  const signedOut = await getAuth(env)
    .api.signOut({ headers: request.headers, returnHeaders: true })
    .catch(() => null)
  ctx.waitUntil(
    Promise.allSettled([
      ...footprint.staying.map((collectionId) => recheckRooms(env, collectionId)),
      tellCollectionsChanged(env, footprint.told),
      ...footprint.googleTokens.map(forgetGoogleGrant),
    ]),
  )
  const response = json({ ok: true })
  for (const cookie of signedOut?.headers.getSetCookie() ?? []) response.headers.append('set-cookie', cookie)
  return response
}

/**
 * Have Google drop what it granted this app for an account, so signing in with
 * Google again starts from nothing. Best effort: the person can do the same
 * from their Google account.
 */
async function forgetGoogleGrant(token: string): Promise<void> {
  await fetch('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }),
  })
}

const HISTORY = '/history'
const DISCARD = '/history/discard'
const SIZES = '/history/sizes'
const STEPS = '/history/steps'
const BYTES = '/history/bytes'
const WRITERS = '/writers'

async function handleRoomRequest(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const path = decodeURIComponent(url.pathname.slice('/api/rooms/'.length))
  const suffix = [DISCARD, SIZES, STEPS, BYTES, HISTORY, WRITERS].find((each) => path.endsWith(each)) ?? ''
  const name = path.slice(0, path.length - suffix.length)
  if (!isValidRoom(name)) {
    return json({ error: 'unknown room' }, 404)
  }
  const methods = suffix === DISCARD ? ['POST'] : suffix === '' ? ['DELETE', 'GET', 'PATCH', 'PUT'] : ['GET']
  if (!methods.includes(request.method)) {
    return json({ error: 'method not allowed' }, 405)
  }
  const user = await getSessionUser(env, request)
  if (!user) return json({ error: 'sign in required' }, 401)

  if (suffix === DISCARD) return discardHistory(request, env, ctx, user.id, name)

  if (suffix === SIZES) {
    if (!(await locateDocument(env.DB, user.id, name))) return json({ error: 'unknown room' }, 404)
    return roomAt(env, name).fetch(new Request(`https://room.internal${SIZES_PATH}`))
  }

  if (suffix === HISTORY) {
    // Only a copy of the app that asks for the whole history in one answer comes here, and it shows the error as it is.
    return json({ error: 'This copy of the app is out of date. Reload the page to open the history.' }, 410)
  }

  if (suffix === STEPS) {
    if (!(await locateDocument(env.DB, user.id, name))) return json({ error: 'unknown room' }, 404)
    const after = url.searchParams.get('after')
    const marked = url.searchParams.get('mark')
    const mark = marked === null ? null : readMark(parsed(marked))
    if (marked !== null && (mark === null || after === null || !Number.isSafeInteger(Number(after)))) return json({ error: 'not a page of history' }, 400)
    const call: RoomCall = mark === null ? { call: 'history_steps' } : { call: 'history_steps', mark, after: Number(after) }
    const page = (await askRoom(env, name, call, user.id)) as Omit<StepsPage, 'steps'> & { steps: { by: string[] }[] } | { changed: true }
    if ('changed' in page) return json({ error: 'The history changed while it was opened.', changed: true }, 409)
    // History is still worth reading with nobody named; the client words them as unknown, not gone.
    try {
      return json({ ...page, names: await namesOf(env.DB, page.steps.flatMap((step) => step.by)) })
    } catch (err) {
      console.error(`[history ${name}] could not name who made it:`, err)
      return json({ ...page, names: {}, unnamed: true })
    }
  }

  if (suffix === BYTES) {
    if (!(await locateDocument(env.DB, user.id, name))) return json({ error: 'unknown room' }, 404)
    // Passed on as the room sends it, so the Worker holds no more of it than is in flight.
    return roomAt(env, name).fetch(new Request(`https://room.internal${HISTORY_BYTES_PATH}${url.search}`))
  }

  if (suffix === WRITERS) {
    // A collection's list records who saved each of its saved blocks, which its members name.
    const open = collectionOfListRoom(name) === null ? await locateDocument(env.DB, user.id, name) : await resolveRoomAccess(env.DB, user.id, name, null)
    if (!open) return json({ error: 'unknown room' }, 404)
    // Only the accounts the document records writing it, so a reader learns no name the document does not already point at.
    const writers = (await askRoom(env, name, { call: 'writers' }, user.id)) as string[]
    const accounts = [...new Set(writers.map(accountOf).filter((account) => account !== null))]
    try {
      return json({ accounts, names: await namesOf(env.DB, accounts) })
    } catch (err) {
      console.error(`[writers ${name}] could not name them:`, err)
      return json({ accounts, names: {}, unnamed: true })
    }
  }

  if (request.method === 'GET') {
    const collectionId = await locateDocument(env.DB, user.id, name)
    return collectionId ? json({ collectionId }) : json({ error: 'unknown room' }, 404)
  }

  if (request.method === 'PATCH') {
    const body = (await request.json().catch(() => ({}))) as { collectionId?: unknown }
    await moveDocument(env.DB, user.id, name, body.collectionId)
    // Whoever has the document open is checked against the new collection now.
    await recheck(env, [name])
    return json({ ok: true })
  }

  if (request.method === 'PUT') {
    const body = (await request.json().catch(() => ({}))) as { collectionId?: unknown }
    if (typeof body.collectionId !== 'string') return json({ error: 'Say which collection the document is made in.' }, 400)
    const { collectionId } = await registerDocument(env.DB, user.id, name, body.collectionId)
    return json({ collectionId })
  }

  const collectionId = await locateDocument(env.DB, user.id, name)
  const full = collectionId !== null && (await collectionStoresTooMuch(env.DB, collectionId))
  await unregisterDocument(env.DB, user.id, name)
  await wipeRoom(env, name)
  // As after a discard: the rooms of a collection that was full are told to look again once it is not.
  if (full && !(await collectionStoresTooMuch(env.DB, collectionId))) ctx.waitUntil(roomsOf(env.DB, collectionId).then((rooms) => recheck(env, rooms)))
  return json({ ok: true })
}

/**
 * Have a collection's rooms re-check their open sockets now, so a removal or a
 * change of role does not wait for each room's next alarm. Best effort: a room
 * this misses still catches up on its alarm.
 */
async function recheckRooms(env: Env, collectionId: string): Promise<void> {
  await recheck(env, [...(await roomsOf(env.DB, collectionId)), listRoomOf(collectionId)])
}

/** Have these rooms re-check their open sockets and their collection's storage. Best effort. */
async function recheck(env: Env, rooms: string[]): Promise<void> {
  await Promise.allSettled(rooms.map((room) => roomAt(env, room).fetch(new Request('https://room.internal/', { method: 'POST' }))))
}

function roomAt(env: Env, room: string): DurableObjectStub {
  return env.Room.get(env.Room.idFromName(room))
}

/**
 * Discard a document's history made before an instant, for an editor of its
 * collection. Freeing one document frees its collection, so when the discard
 * takes the collection from full to not, its other documents' rooms are told
 * to look again; while it was not full, none of them was turned away for it,
 * so none is woken.
 */
async function discardHistory(request: Request, env: Env, ctx: ExecutionContext, userId: string, name: string): Promise<Response> {
  const access = collectionOfListRoom(name) === null ? await resolveRoomAccess(env.DB, userId, name, null) : null
  if (!access) return json({ error: 'unknown room' }, 404)
  if (!canWrite(access.role)) return json({ error: 'Readers cannot discard a document’s history.' }, 403)
  const { before } = ((await request.json().catch(() => null)) ?? {}) as { before?: unknown }
  if (typeof before !== 'number' || !Number.isFinite(before)) {
    return json({ error: 'Say before when to discard history, as milliseconds since 1970 began in UTC.' }, 400)
  }
  const response = await roomAt(env, name).fetch(new Request(`https://room.internal${DISCARD_PATH}`, { method: 'POST', body: JSON.stringify({ before }) }))
  const { storedBefore, storedAfter, reopened } = (await response.json()) as DiscardAnswer
  if (reopened) ctx.waitUntil(roomsOf(env.DB, access.collectionId).then((rooms) => recheck(env, rooms.filter((room) => room !== name))))
  return json({ storedBefore, storedAfter })
}

/**
 * Tell the open apps behind these rooms to fetch their collections again, so a
 * share, a removal, a new role or a new name shows without a reload. Sent only
 * when one of those happens; nothing asks on a timer. Best effort: an app this
 * misses still asks when it is next brought to the front.
 */
async function tellCollectionsChanged(env: Env, rooms: Promise<string[]> | string[]): Promise<void> {
  try {
    await Promise.allSettled(
      (await rooms).map((room) =>
        env.Room.get(env.Room.idFromName(room)).fetch(
          new Request(`https://room.internal${COLLECTIONS_PATH}`, { method: 'POST' }),
        ),
      ),
    )
  } catch (err) {
    console.error('[collections] change not announced:', err)
  }
}

async function handleCollectionRequest(
  request: Request,
  env: Env,
  url: URL,
  ctx: ExecutionContext,
): Promise<Response> {
  const user = await getSessionUser(env, request)
  if (!user) return json({ error: 'sign in required' }, 401)

  const [id = '', resource, target, ...rest] = url.pathname
    .slice('/api/collections'.length)
    .split('/')
    .filter(Boolean)
    .map(decodeURIComponent)
  const body = async () =>
    ((await request.json().catch(() => null)) ?? {}) as { name?: unknown; email?: unknown; role?: unknown; order?: unknown; days?: unknown; deleteIfLast?: unknown }
  const notAllowed = () => json({ error: 'method not allowed' }, 405)

  if (rest.length > 0) return json({ error: 'not found' }, 404)

  if (id === '') {
    if (request.method === 'GET') {
      const [collections, invites] = await Promise.all([
        listCollections(env.DB, user.id),
        listReceivedInvites(env.DB, user.id),
      ])
      return json({ collections, invites })
    }
    if (request.method === 'POST') {
      return json({ collection: await createCollection(env.DB, user.id, (await body()).name) }, 201)
    }
    if (request.method === 'PATCH') {
      await orderCollections(env.DB, user.id, (await body()).order)
      return json({ ok: true })
    }
    return notAllowed()
  }

  if (resource === undefined) {
    if (request.method === 'PATCH') {
      await renameCollection(env.DB, user.id, id, (await body()).name)
      ctx.waitUntil(tellCollectionsChanged(env, personalRoomsOfMembers(env.DB, id)))
      return json({ ok: true })
    }
    if (request.method === 'DELETE') {
      await deleteWholeCollection(env, user.id, id, ctx)
      return json({ ok: true })
    }
    return notAllowed()
  }

  if (resource === 'members' && target === undefined) {
    if (request.method === 'GET') return json(await listMembers(env.DB, user.id, id))
    if (request.method === 'POST') {
      const { email, role } = await body()
      const added = await addPerson(env.DB, user.id, id, email, role)
      ctx.waitUntil(announce(env, user, id, added))
      ctx.waitUntil(tellInviteChanged(env, id, added.email))
      return json(added, 201)
    }
    return notAllowed()
  }

  if (resource === 'members' && target !== undefined) {
    if (request.method === 'PATCH') {
      await setRole(env.DB, user.id, id, target, (await body()).role)
    } else if (request.method === 'DELETE') {
      if ((await removeMember(env.DB, user.id, id, target)) === 'last editor') {
        // Asked for by name, so a person who was not shown that the collection
        // goes, because another editor left after they looked, is told first.
        if ((await body()).deleteIfLast !== true) throw new CollectionError(409, LAST_EDITOR_LEAVING)
        await deleteWholeCollection(env, user.id, id, ctx)
        return json({ ok: true, deleted: true })
      }
    } else {
      return notAllowed()
    }
    ctx.waitUntil(recheckRooms(env, id))
    ctx.waitUntil(tellCollectionsChanged(env, personalRoomOf(env.DB, target)))
    return json({ ok: true })
  }

  if (resource === 'storage' && target === undefined) {
    if (request.method !== 'GET') return notAllowed()
    return json(await storageOfDocuments(env.DB, user.id, id))
  }

  if (resource === 'history' && target === undefined) {
    if (request.method === 'GET') return json({ days: await readCollectionRetention(env.DB, user.id, id) })
    if (request.method === 'PUT') return json({ days: await setCollectionRetention(env.DB, user.id, id, await body()) })
    if (request.method === 'DELETE') return json({ days: await setCollectionRetention(env.DB, user.id, id, null) })
    return notAllowed()
  }

  if (resource === 'invites' && target !== undefined) {
    if (request.method !== 'DELETE') return notAllowed()
    ctx.waitUntil(tellInviteChanged(env, id, await cancelInvite(env.DB, user.id, id, target)))
    return json({ ok: true })
  }

  if ((resource === 'join' || resource === 'decline') && target === undefined) {
    if (request.method !== 'POST') return notAllowed()
    if (resource === 'join') await joinCollection(env.DB, user.id, id)
    else await declineInvite(env.DB, user.id, id)
    // The members' open people tables, and every open copy of this account's app.
    const told = Promise.all([personalRoomsOfMembers(env.DB, id), personalRoomOf(env.DB, user.id)])
    ctx.waitUntil(tellCollectionsChanged(env, told.then((rooms) => [...new Set(rooms.flat())])))
    return json({ ok: true })
  }

  return json({ error: 'not found' }, 404)
}

/** An invite was made, changed or withdrawn: tell the invited person's open apps and the members' open lists of members. */
function tellInviteChanged(env: Env, collectionId: string, email: string): Promise<void> {
  const rooms = Promise.all([personalRoomOfAddress(env.DB, email), personalRoomsOfMembers(env.DB, collectionId)])
  return tellCollectionsChanged(env, rooms.then((each) => each.flat()))
}

const LAST_EDITOR_LEAVING =
  'You are the last editor. Leaving deletes this collection and its documents for all its members. Make another member an editor first, or leave and delete it.'

/** Delete a collection with every room it holds, for one of its editors. */
async function deleteWholeCollection(env: Env, userId: string, id: string, ctx: ExecutionContext): Promise<void> {
  // Storage goes before the rows that name it: a failure part-way leaves a
  // collection an editor can delete again, not rooms nothing points to.
  const rooms = await roomsToDelete(env.DB, userId, id)
  // Read before the delete takes the memberships with it.
  const members = await personalRoomsOfMembers(env.DB, id)
  await Promise.all([...rooms, listRoomOf(id)].map((room) => wipeRoom(env, room)))
  await deleteCollection(env.DB, userId, id)
  ctx.waitUntil(tellCollectionsChanged(env, members))
}

async function announce(
  env: Env,
  inviter: SessionUser,
  collectionId: string,
  added: { email: string; role: 'editor' | 'reader'; hasAccount: boolean },
): Promise<void> {
  try {
    const collection = (await listCollections(env.DB, inviter.id)).find((each) => each.id === collectionId)
    if (!collection) return
    await sendMail(env, {
      to: added.email,
      ...inviteEmail(inviter.name, collection.name, added.role, env.APP_URL, added.hasAccount),
    })
  } catch (err) {
    // The person is already invited; a failed notice must not undo or hide that.
    console.error('[invite] notice not sent:', err)
  }
}

/**
 * Digital Asset Links, which is how an Android TWA proves it owns this origin
 * and earns a chrome-less window. Empty configuration disables the route rather
 * than publishing a file that claims nothing.
 */
function assetLinks(env: Env): Response {
  const fingerprints = listVar(env.ANDROID_FINGERPRINTS).map((f) => f.toUpperCase())
  if (!env.ANDROID_PACKAGE || fingerprints.length === 0) {
    return json({ error: 'no android app configured' }, 404)
  }
  return json([
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: env.ANDROID_PACKAGE,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ])
}
