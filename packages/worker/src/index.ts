import { routePartykitRequest } from 'partyserver'
import { getAuth, getSessionUser, serverConfig } from './auth'
import {
  CollectionError,
  createCollection,
  deleteCollection,
  listCollections,
  renameCollection,
  resolveRoomAccess,
  roomsToDelete,
  unregisterDocument,
} from './collections'
import { listVar, type Env } from './env'
import { ACCESS_HEADERS, USER_HEADERS } from './room'
import { indexRoomOf, isValidRoom } from './routing'

export { DocRoom } from './room'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/.well-known/assetlinks.json') {
      return assetLinks(env)
    }

    if (url.pathname.startsWith('/api/auth/')) {
      return getAuth(env).handler(request)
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

    if (url.pathname.startsWith('/api/rooms/')) {
      return answering(() => handleRoomRequest(request, env, url))
    }

    if (url.pathname === '/api/collections' || url.pathname.startsWith('/api/collections/')) {
      return answering(() => handleCollectionRequest(request, env, url))
    }

    const synced = await routePartykitRequest(request, env, {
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

async function answering(handle: () => Promise<Response>): Promise<Response> {
  try {
    return await handle()
  } catch (err) {
    if (err instanceof CollectionError) return json({ error: err.message }, err.status)
    throw err
  }
}

async function wipeRoom(env: Env, name: string): Promise<void> {
  const stub = env.DocRoom.get(env.DocRoom.idFromName(name))
  await stub.fetch(new Request('https://room.internal/', { method: 'DELETE' }))
}

async function handleRoomRequest(request: Request, env: Env, url: URL): Promise<Response> {
  const name = decodeURIComponent(url.pathname.slice('/api/rooms/'.length))
  if (!isValidRoom(name)) {
    return json({ error: 'unknown room' }, 404)
  }
  if (request.method !== 'DELETE') {
    return json({ error: 'method not allowed' }, 405)
  }
  const user = await getSessionUser(env, request)
  if (!user) return json({ error: 'sign in required' }, 401)

  await unregisterDocument(env.DB, user.id, name)
  await wipeRoom(env, name)
  return json({ ok: true })
}

async function handleCollectionRequest(request: Request, env: Env, url: URL): Promise<Response> {
  const user = await getSessionUser(env, request)
  if (!user) return json({ error: 'sign in required' }, 401)

  const id = decodeURIComponent(url.pathname.slice('/api/collections'.length).replace(/^\//, ''))
  const body = async () => ((await request.json().catch(() => null)) ?? {}) as { name?: unknown }

  if (id === '') {
    if (request.method === 'GET') {
      return json({ collections: await listCollections(env.DB, user.id) })
    }
    if (request.method === 'POST') {
      return json({ collection: await createCollection(env.DB, user.id, (await body()).name) }, 201)
    }
    return json({ error: 'method not allowed' }, 405)
  }

  if (request.method === 'PATCH') {
    await renameCollection(env.DB, user.id, id, (await body()).name)
    return json({ ok: true })
  }
  if (request.method === 'DELETE') {
    // Storage goes before the rows that name it: a failure part-way leaves a
    // collection the owner can delete again, not rooms nothing points to.
    const rooms = await roomsToDelete(env.DB, user.id, id)
    await Promise.all([...rooms, indexRoomOf(id)].map((room) => wipeRoom(env, room)))
    await deleteCollection(env.DB, user.id, id)
    return json({ ok: true })
  }
  return json({ error: 'method not allowed' }, 405)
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
