import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NAME_MAX, NAME_RULE, NEEDS_NAME } from '../src/account'
import { getAuth } from '../src/auth'
import { createCollection } from '../src/collections'
import type { Env } from '../src/env'
import worker from '../src/index'
import { listRoomOf } from '../src/routing'
import { addUser, migratedDatabase } from './d1'

// One database for the file: the sign-in plugin sets up its tables' fixed rows
// once per process, as it does in a Worker, and would not for a second one.
const DB = migratedDatabase()
const SECRET = 'a-test-secret-that-is-long-enough-to-sign'
const ORIGIN = 'https://planner.example.com'

const reached: string[] = []
const env = () =>
  ({
    APP_URL: ORIGIN,
    BETTER_AUTH_SECRET: SECRET,
    MAIL_FROM: 'Mind Meld <planner@example.com>',
    TURNSTILE_SITE_KEY: 'site',
    TURNSTILE_SECRET_KEY: 'secret',
    DB,
    Room: {
      idFromName: (room: string) => room,
      get: (room: string) => ({
        fetch: async () => {
          reached.push(room)
          return new Response(null, { status: 204 })
        },
      }),
    },
  }) as unknown as Env

const send = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), env(), { waitUntil: () => {} } as unknown as ExecutionContext)

let counter = 0
const fresh = () => `p${++counter}`
const nameOf = async (where: string, value: string) => (await DB.prepare(`select "name" from "user" where "${where}" = ?`).bind(value).first<{ name: string }>())?.name
const unname = (id: string) => DB.prepare(`update "user" set "name" = '' where "id" = ?`).bind(id).run()

/** A session as a browser holds one: the token in a cookie signed with the server's secret. */
async function signIn(userId: string): Promise<string> {
  const context = await getAuth(env()).$context
  const { token } = await context.internalAdapter.createSession(userId)
  const signature = createHmac('sha256', SECRET).update(token).digest('base64')
  return `${context.authCookies.sessionToken.name}=${encodeURIComponent(`${token}.${signature}`)}`
}

afterEach(() => {
  reached.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('joining with a password', () => {
  const signUp = (body: Record<string, unknown>) => {
    // Turnstile passes every check here; the mail is only logged.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true }))))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    return send('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-turnstile-token': 'token', 'cf-connecting-ip': `198.51.100.${++counter % 250}` },
      body: JSON.stringify(body),
    })
  }

  it.each([
    ['no name', {}],
    ['an empty name', { name: '' }],
    ['a name of only spaces', { name: '   ' }],
    ['a name that is too long', { name: 'a'.repeat(NAME_MAX + 1) }],
  ])('is refused with %s, saying why, and makes no account', async (_, given) => {
    const email = `${fresh()}@example.com`
    const response = await signUp({ email, password: 'a-long-password', ...given })
    expect(response.status).toBe(400)
    expect(((await response.json()) as { message: string }).message).toBe(NAME_RULE)
    expect(await nameOf('email', email)).toBeUndefined()
  })

  it('keeps the name typed, tidied, and never takes the address for it', async () => {
    const email = `${fresh()}@example.com`
    expect((await signUp({ email, password: 'a-long-password', name: '  Ana   Lee ' })).status).toBe(200)
    expect(await nameOf('email', email)).toBe('Ana Lee')
  })

  it('takes an address typed as the name on purpose, as any other name', async () => {
    const email = `${fresh()}@example.com`
    expect((await signUp({ email, password: 'a-long-password', name: email })).status).toBe(200)
    expect(await nameOf('email', email)).toBe(email)
  })
})

describe('an account Google makes', () => {
  it.each([
    ['the name Google gives', ' Ana  Lee ', 'Ana Lee'],
    ['an empty name when Google gives none', undefined, ''],
    ['an empty name when Google gives a blank one', '  ', ''],
  ])('has %s, never the address', async (_, name, stored) => {
    const email = `${fresh()}@example.com`
    const context = await getAuth(env()).$context
    await context.internalAdapter.createOAuthUser({ email, name: name as string, emailVerified: true }, { providerId: 'google', accountId: email })
    expect(await nameOf('email', email)).toBe(stored)
  })
})

describe('an account with no name', () => {
  it('is told so by the server while it holds a session, with an empty name and not its address', async () => {
    const id = await addUser(DB, fresh())
    const cookie = await signIn(id)
    await unname(id)
    const response = await send('/api/auth/get-session', { headers: { cookie } })
    expect(((await response.json()) as { user: { name: string; email: string } }).user).toMatchObject({ name: '', email: `${id}@example.com` })
  })

  describe('using the web API', () => {
    const invites = async (collectionId: string) =>
      (await DB.prepare(`select count(*) as "n" from "collection_invite" where "collectionId" = ?`).bind(collectionId).first<{ n: number }>())!.n
    const list = (cookie: string) => send('/api/collections', { headers: { cookie } })
    const invite = (cookie: string, collectionId: string) =>
      send(`/api/collections/${collectionId}/changes`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ changes: [{ op: 'invite', email: 'someone@example.com', role: 'reader' }] }),
      })

    it('is refused for reading and for changing, saying why, and nothing is changed', async () => {
      const id = await addUser(DB, fresh())
      const collection = (await createCollection(DB, id, 'Work')).id
      const cookie = await signIn(id)
      await unname(id)
      for (const response of [await list(cookie), await invite(cookie, collection), await send('/api/me', { headers: { cookie } }), await send('/api/account/agents', { headers: { cookie } })]) {
        expect(response.status).toBe(403)
        expect(await response.json()).toEqual({ error: NEEDS_NAME })
      }
      expect(await invites(collection)).toBe(0)
      expect(reached).toEqual([])
    })

    it('works once the account has a name', async () => {
      const id = await addUser(DB, fresh())
      const collection = (await createCollection(DB, id, 'Work')).id
      const cookie = await signIn(id)
      expect((await list(cookie)).status).toBe(200)
      expect((await invite(cookie, collection)).status).toBe(200)
      expect(await invites(collection)).toBe(1)
    })

    it('still lets the account choose a name, and sign out', async () => {
      const id = await addUser(DB, fresh())
      const cookie = await signIn(id)
      await unname(id)
      const auth = (path: string, body: unknown) =>
        send(`/api/auth${path}`, { method: 'POST', headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      expect((await auth('/update-user', { name: 'Ana Lee' })).status).toBe(200)
      expect(await nameOf('id', id)).toBe('Ana Lee')
      expect((await list(cookie)).status).toBe(200)
      await unname(id)
      expect((await auth('/sign-out', {})).status).toBe(200)
      expect(await (await send('/api/auth/get-session', { headers: { cookie } })).json()).toBeNull()
    })
  })

  it('cannot be renamed to nothing', async () => {
    const id = await addUser(DB, fresh())
    const cookie = await signIn(id)
    await unname(id)
    for (const name of ['', '   ']) {
      const response = await send('/api/auth/update-user', {
        method: 'POST',
        headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      expect(response.status).toBe(400)
      expect(((await response.json()) as { message: string }).message).toBe(NAME_RULE)
    }
    expect(await nameOf('id', id)).toBe('')
  })

  describe('opening a document or a collection’s list', () => {
    const connect = (room: string, cookie: string) => send(`/parties/room/${room}`, { headers: { cookie, upgrade: 'websocket' } })

    it('is refused, saying why, and never reaches the room', async () => {
      const id = await addUser(DB, fresh())
      const room = listRoomOf((await createCollection(DB, id, 'Work')).id)
      const cookie = await signIn(id)
      await unname(id)
      const response = await connect(room, cookie)
      expect(response.status).toBe(403)
      expect(await response.text()).toBe(NEEDS_NAME)
      expect(reached).toEqual([])
    })

    it('reaches the room once the account has a name', async () => {
      const id = await addUser(DB, fresh())
      const room = listRoomOf((await createCollection(DB, id, 'Work')).id)
      const cookie = await signIn(id)
      await connect(room, cookie)
      expect(reached).toEqual([room])
    })
  })

  describe('through an agent', () => {
    async function agentCall(userId: string): Promise<Response> {
      const clientId = `app-${userId}`
      await DB.prepare(`insert into "oauthClient" ("id", "clientId", "name", "redirectUris") values (?, ?, 'Desk Agent', '[]')`).bind(clientId, clientId).run()
      await DB.prepare(`insert into "oauthConsent" ("id", "clientId", "userId", "scopes", "createdAt", "updatedAt") values (?, ?, ?, '', 1, 1)`).bind(clientId, clientId, userId).run()
      const api = getAuth(env()).api as unknown as { signJWT: (input: { body: { payload: Record<string, unknown> } }) => Promise<{ token: string }> }
      const { token } = await api.signJWT({
        body: { payload: { sub: userId, azp: clientId, iss: `${ORIGIN}/api/auth`, aud: `${ORIGIN}/mcp`, exp: Math.floor(Date.now() / 1000) + 600 } },
      })
      return send('/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_collections', arguments: {} } }),
      })
    }

    it('is refused on every call, saying the person chooses a name by opening the app', async () => {
      const id = await addUser(DB, fresh())
      await unname(id)
      const response = await agentCall(id)
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: NEEDS_NAME })
    })

    it('works once the account has a name', async () => {
      const id = await addUser(DB, fresh())
      const response = await agentCall(id)
      expect(response.status).toBe(200)
      expect(await response.text()).toContain('Private')
    })
  })
})
