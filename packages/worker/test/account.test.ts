import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  accountFootprint,
  agentApproved,
  cleanAccountName,
  deleteAccount,
  listAgentApps,
  NAME_MAX,
  revokeAgentApp,
} from '../src/account'
import { getAuth } from '../src/auth'
import { createCollection, listCollections, orderCollections, resolveRoomAccess } from '../src/collections'
import type { Env } from '../src/env'
import worker from '../src/index'
import { CAPS } from '../src/limits'
import { listMembers } from '../src/members'
import { listRoomOf } from '../src/routing'
import { addMember, addUser, migratedDatabase } from './d1'

let db: D1Database

const count = async (table: string, where = '1 = 1') =>
  ((await db.prepare(`select count(*) as "n" from "${table}" where ${where}`).first<{ n: number }>())!).n

const user = (id: string) => ({ id, email: `${id}@example.com` })
const roleOf = async (collectionId: string, userId: string) =>
  (await listMembers(db, userId, collectionId)).members.find((member) => member.userId === userId)!.role

async function approve(userId: string, clientId: string, name = clientId): Promise<void> {
  await db
    .prepare(`insert or ignore into "oauthClient" ("id", "clientId", "name", "redirectUris") values (?, ?, ?, '[]')`)
    .bind(clientId, clientId, name)
    .run()
  const key = `${userId}:${clientId}`
  await db.batch([
    db
      .prepare(`insert into "oauthConsent" ("id", "clientId", "userId", "scopes", "createdAt", "updatedAt") values (?, ?, ?, '', 1, 1)`)
      .bind(key, clientId, userId),
    db
      .prepare(`insert into "oauthRefreshToken" ("id", "token", "clientId", "userId", "expiresAt", "createdAt", "scopes") values (?, ?, ?, ?, 9, 1, '')`)
      .bind(key, `refresh:${key}`, clientId, userId),
    db
      .prepare(`insert into "oauthAccessToken" ("id", "token", "clientId", "userId", "refreshId", "expiresAt", "createdAt", "scopes") values (?, ?, ?, ?, ?, 9, 1, '')`)
      .bind(key, `access:${key}`, clientId, userId, key),
  ])
}

beforeEach(async () => {
  db = migratedDatabase()
  for (const id of ['ana', 'ben', 'cy']) await addUser(db, id)
})

describe('the agent apps an account approved', () => {
  beforeEach(async () => {
    await approve('ana', 'desk', 'Desk Agent')
    await approve('ana', 'phone', 'Phone Agent')
    await approve('ben', 'desk')
  })

  it('are listed to that account only', async () => {
    expect((await listAgentApps(db, 'ana')).map((app) => app.name).sort()).toEqual(['Desk Agent', 'Phone Agent'])
    expect(await listAgentApps(db, 'cy')).toEqual([])
  })

  it('lose the approval and every token when revoked, and nobody else is touched', async () => {
    await revokeAgentApp(db, 'ana', 'desk')
    expect((await listAgentApps(db, 'ana')).map((app) => app.clientId)).toEqual(['phone'])
    expect(await count('oauthRefreshToken', `"userId" = 'ana' and "clientId" = 'desk'`)).toBe(0)
    expect(await count('oauthAccessToken', `"userId" = 'ana' and "clientId" = 'desk'`)).toBe(0)
    expect(await count('oauthRefreshToken')).toBe(2)
    expect(await count('oauthAccessToken')).toBe(2)
    expect(await agentApproved(db, 'ben', 'desk')).toBe(true)
  })

  // An access token is good by its signature until it expires, so `/mcp` asks this on every call.
  it('stop being let in the moment they are revoked', async () => {
    expect(await agentApproved(db, 'ana', 'desk')).toBe(true)
    await revokeAgentApp(db, 'ana', 'desk')
    expect(await agentApproved(db, 'ana', 'desk')).toBe(false)
  })

  it('cannot be revoked by an account that never approved them', async () => {
    await expect(revokeAgentApp(db, 'cy', 'desk')).rejects.toMatchObject({ status: 404 })
    await expect(revokeAgentApp(db, 'ana', undefined)).rejects.toMatchObject({ status: 400 })
  })
})

describe('deleting an account', () => {
  let personal: string
  let solo: string
  let shared: string

  beforeEach(async () => {
    personal = (await listCollections(db, 'ana')).find((each) => each.personal)!.id
    solo = (await createCollection(db, 'ana', 'Drafts')).id
    shared = (await createCollection(db, 'ana', 'Household')).id
    await addMember(db, shared, 'ben', 'reader')
    await addMember(db, shared, 'cy', 'editor')
    for (const [room, collection] of [['document_p', personal], ['document_s', solo], ['document_h', shared]] as const) {
      expect(await resolveRoomAccess(db, 'ana', room, collection)).not.toBeNull()
    }
    await db
      .prepare(`insert into "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") values ('s', 9, 't', 1, 1, 'ana')`)
      .run()
    await db
      .prepare(
        `insert into "account" ("id", "accountId", "providerId", "userId", "accessToken", "refreshToken", "createdAt", "updatedAt")
         values ('g', 'google-sub', 'google', 'ana', 'access', 'refresh', 1, 1), ('p', 'ana', 'credential', 'ana', null, null, 1, 1)`,
      )
      .run()
    await approve('ana', 'desk')
  })

  it('names the storage that goes with it: only collections where no other editor remains', async () => {
    const footprint = await accountFootprint(db, 'ana')
    expect(footprint.rooms.sort()).toEqual(['document_p', 'document_s', listRoomOf(personal), listRoomOf(solo)].sort())
    expect(footprint.staying).toEqual([shared])
    expect(footprint.told).toEqual([])
    expect(footprint.googleTokens).toEqual(['refresh'])
  })

  it('needs the address of the account typed out', async () => {
    await expect(deleteAccount(db, user('ana'), 'ben@example.com')).rejects.toMatchObject({ status: 400 })
    await expect(deleteAccount(db, user('ana'), undefined)).rejects.toMatchObject({ status: 400 })
    expect(await count('user')).toBe(3)
  })

  it('removes the user, sessions, sign-in identities and agent approvals, so the address can sign up afresh', async () => {
    await deleteAccount(db, user('ana'), ' Ana@Example.com ')
    expect(await count('user', `"id" = 'ana'`)).toBe(0)
    for (const table of ['session', 'account', 'oauthConsent', 'oauthRefreshToken', 'oauthAccessToken']) {
      expect(await count(table), table).toBe(0)
    }
    expect(await agentApproved(db, 'ana', 'desk')).toBe(false)
    await addUser(db, 'ana')
    expect((await listCollections(db, 'ana')).map((each) => each.name)).toEqual(['Private'])
  })

  it('takes the collections nobody else is in, and their documents, with it', async () => {
    await deleteAccount(db, user('ana'), 'ana@example.com')
    expect(await count('collection', `"id" in ('${personal}', '${solo}')`)).toBe(0)
    expect(await count('document', `"room" in ('document_p', 'document_s')`)).toBe(0)
  })

  it('leaves a shared collection and its documents to the people still in it', async () => {
    await deleteAccount(db, user('ana'), 'ana@example.com')
    expect(await resolveRoomAccess(db, 'ben', 'document_h', null)).toEqual({ collectionId: shared, role: 'reader' })
    expect((await listMembers(db, 'ben', shared)).members.map((member) => member.userId)).toEqual(['ben', 'cy'])
  })

  it('changes nobody’s role where another editor remains', async () => {
    await deleteAccount(db, user('ana'), 'ana@example.com')
    expect(await roleOf(shared, 'cy')).toBe('editor')
    expect(await roleOf(shared, 'ben')).toBe('reader')
  })

  it('deletes a collection it was the last editor of, with its documents, though readers remain', async () => {
    await db.prepare(`update "collection_member" set "role" = 'reader' where "userId" = 'cy'`).run()
    const told = [listRoomOf((await listCollections(db, 'ben')).find((each) => each.personal)!.id), listRoomOf((await listCollections(db, 'cy')).find((each) => each.personal)!.id)]
    const footprint = await accountFootprint(db, 'ana')
    expect(footprint.rooms).toContain('document_h')
    expect(footprint.rooms).toContain(listRoomOf(shared))
    expect(footprint.staying).toEqual([])
    expect(footprint.told.sort()).toEqual(told.sort())

    await deleteAccount(db, user('ana'), 'ana@example.com')
    expect(await count('collection', `"id" = '${shared}'`)).toBe(0)
    expect(await count('document', `"room" = 'document_h'`)).toBe(0)
    expect((await listCollections(db, 'ben')).map((each) => each.id)).not.toContain(shared)
  })

  it('leaves other accounts as they were', async () => {
    const before = await listCollections(db, 'ben')
    await approve('ben', 'desk')
    await deleteAccount(db, user('ana'), 'ana@example.com')
    expect(await listCollections(db, 'ben')).toEqual(before)
    expect(await agentApproved(db, 'ben', 'desk')).toBe(true)
  })
})

describe('the account routes', () => {
  const SECRET = 'a-test-secret-that-is-long-enough-to-sign'
  const asked: { room: string; method: string }[] = []
  const env = () =>
    ({
      APP_URL: 'https://planner.example.com',
      BETTER_AUTH_SECRET: SECRET,
      DB: db,
      Room: {
        idFromName: (room: string) => room,
        get: (room: string) => ({
          fetch: async (request: Request) => {
            asked.push({ room, method: request.method })
            return new Response(null, { status: 204 })
          },
        }),
      },
    }) as unknown as Env

  const background: Promise<unknown>[] = []
  const send = (given: Env, method: string, path: string, cookie?: string, body?: unknown) =>
    worker.fetch(
      new Request(`https://planner.example.com${path}`, {
        method,
        headers: cookie ? { cookie } : {},
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      given,
      { waitUntil: (work: Promise<unknown>) => void background.push(work) } as unknown as ExecutionContext,
    )

  /** A session as a browser holds one: the token in a cookie signed with the server's secret. */
  async function signIn(given: Env, userId: string): Promise<string> {
    const context = await getAuth(given).$context
    const { token } = await context.internalAdapter.createSession(userId)
    const signature = createHmac('sha256', SECRET).update(token).digest('base64')
    return `${context.authCookies.sessionToken.name}=${encodeURIComponent(`${token}.${signature}`)}`
  }

  afterEach(() => {
    asked.length = 0
    background.length = 0
    vi.unstubAllGlobals()
  })

  const post = (given: Env, path: string, cookie: string, body: unknown) =>
    worker.fetch(
      new Request(`https://planner.example.com/api/auth${path}`, {
        method: 'POST',
        headers: { cookie, origin: 'https://planner.example.com', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      given,
      {} as ExecutionContext,
    )
  const nameOf = async (id: string) =>
    (await db.prepare(`select "name" from "user" where "id" = ?`).bind(id).first<{ name: string }>())!.name

  it('rename the signed-in account, storing the name tidied', async () => {
    const given = env()
    const cookie = await signIn(given, 'ana')
    expect((await post(given, '/update-user', cookie, { name: '  Ana   Lee ' })).status).toBe(200)
    expect(await nameOf('ana')).toBe('Ana Lee')
    expect(await nameOf('ben')).toBe('ben')
  })

  it.each([['an empty name', '   '], ['a name that is too long', 'a'.repeat(NAME_MAX + 1)]])('refuse %s', async (_, name) => {
    const given = env()
    const cookie = await signIn(given, 'ana')
    expect((await post(given, '/update-user', cookie, { name })).status).toBe(400)
    expect(await nameOf('ana')).toBe('ana')
  })

  it('change a password only for whoever knows the current one, ending the other sessions', async () => {
    const given = env()
    const context = await getAuth(given).$context
    await context.internalAdapter.linkAccount({
      userId: 'ana',
      providerId: 'credential',
      accountId: 'ana',
      password: await context.password.hash('the old password'),
    })
    const cookie = await signIn(given, 'ana')
    const elsewhere = await signIn(given, 'ana')
    const change = (currentPassword: string) =>
      post(given, '/change-password', cookie, { currentPassword, newPassword: 'the new password', revokeOtherSessions: true })

    expect((await change('a wrong guess')).status).toBe(400)
    expect((await send(given, 'GET', '/api/me', elsewhere)).status).toBe(200)

    expect((await change('the old password')).status).toBe(200)
    expect((await send(given, 'GET', '/api/me', elsewhere)).status).toBe(401)
    const stored = await db
      .prepare(`select "password" from "account" where "userId" = 'ana' and "providerId" = 'credential'`)
      .first<{ password: string }>()
    expect(await context.password.verify({ hash: stored!.password, password: 'the new password' })).toBe(true)
  })

  it.each([
    ['GET', '/api/account/agents'],
    ['DELETE', '/api/account/agents'],
    ['DELETE', '/api/account'],
    ['GET', '/api/usage'],
  ])('%s %s needs a session', async (method, path) => {
    expect((await send(env(), method, path)).status).toBe(401)
    expect(await count('user')).toBe(3)
  })

  it('list and revoke the signed-in account\'s agent apps', async () => {
    const given = env()
    const cookie = await signIn(given, 'ana')
    await approve('ana', 'desk', 'Desk Agent')
    const listed = await send(given, 'GET', '/api/account/agents', cookie)
    expect(await listed.json()).toMatchObject({ apps: [{ clientId: 'desk', name: 'Desk Agent' }] })
    expect((await send(given, 'DELETE', '/api/account/agents', cookie, { clientId: 'desk' })).status).toBe(200)
    expect(await (await send(given, 'GET', '/api/account/agents', cookie)).json()).toEqual({ apps: [] })
  })

  it('tell the signed-in account what each collection it is in stores, Private first, whoever created it', async () => {
    const given = env()
    const shared = (await createCollection(db, 'ben', 'Household')).id
    await addMember(db, shared, 'ana', 'reader')
    const work = (await createCollection(db, 'ana', 'Work')).id
    await resolveRoomAccess(db, 'ben', 'document_bens', shared)
    await resolveRoomAccess(db, 'ana', 'document_work', work)
    await db.prepare(`update "document" set "bytes" = 1500 where "room" = 'document_bens'`).run()
    await db.prepare(`update "document" set "bytes" = 700 where "room" = 'document_work'`).run()
    const cookie = await signIn(given, 'ana')
    const personal = (await listCollections(db, 'ana')).find((collection) => collection.personal)!.id
    // In the order of ana's own panel, where she keeps Work above Household.
    await orderCollections(db, 'ana', { [work]: 'a', [shared]: 'b' })

    const usage = await send(given, 'GET', '/api/usage', cookie)
    const limit = CAPS.storageBytesPerCollection
    expect(await usage.json()).toEqual({
      collections: [
        { id: personal, name: 'Private', used: 0, limit },
        { id: work, name: 'Work', used: 700, limit },
        { id: shared, name: 'Household', used: 1500, limit },
      ],
    })
  })

  it('delete nothing when the address typed is not the account\'s', async () => {
    const given = env()
    const cookie = await signIn(given, 'ana')
    expect((await send(given, 'DELETE', '/api/account', cookie, { email: 'ben@example.com' })).status).toBe(400)
    expect(asked).toEqual([])
    expect((await send(given, 'GET', '/api/me', cookie)).status).toBe(200)
  })

  it('delete the account: storage wiped, session ended, Google told, shared rooms re-checked', async () => {
    const given = env()
    const cookie = await signIn(given, 'ana')
    const personal = (await listCollections(db, 'ana')).find((each) => each.personal)!.id
    const shared = (await createCollection(db, 'ana', 'Household')).id
    await addMember(db, shared, 'ben', 'editor')
    await resolveRoomAccess(db, 'ana', 'document_p', personal)
    await resolveRoomAccess(db, 'ana', 'document_h', shared)
    await db
      .prepare(
        `insert into "account" ("id", "accountId", "providerId", "userId", "refreshToken", "createdAt", "updatedAt")
         values ('g', 'google-sub', 'google', 'ana', 'google-refresh', 1, 1)`,
      )
      .run()
    const toGoogle: string[] = []
    vi.stubGlobal('fetch', async (address: string, init: { body: URLSearchParams }) => {
      toGoogle.push(`${address} ${init.body}`)
      return new Response('{}')
    })

    const response = await send(given, 'DELETE', '/api/account', cookie, { email: 'ana@example.com' })
    expect(response.status).toBe(200)
    await Promise.all(background)

    expect(asked.filter((each) => each.method === 'DELETE').map((each) => each.room).sort()).toEqual(['document_p', listRoomOf(personal)].sort())
    expect(asked.filter((each) => each.method === 'POST').map((each) => each.room).sort()).toEqual(['document_h', listRoomOf(shared)].sort())
    expect(toGoogle).toEqual(['https://oauth2.googleapis.com/revoke token=google-refresh'])
    expect(await count('user', `"id" = 'ana'`)).toBe(0)
    expect(await count('session')).toBe(0)
    expect(await count('account')).toBe(0)
    // The browser is told to drop the cookie, and it would no longer work anyway.
    expect(response.headers.getSetCookie().some((each) => each.includes('session_token=;'))).toBe(true)
    expect((await send(given, 'GET', '/api/me', cookie)).status).toBe(401)
  })
})

describe('a display name', () => {
  it('is trimmed and kept on one line', () => {
    expect(cleanAccountName('  Ana \n Lee ')).toBe('Ana Lee')
  })

  it('is refused when it is not text, is empty or is too long', () => {
    expect(cleanAccountName(null)).toBeNull()
    expect(cleanAccountName('  ')).toBeNull()
    expect(cleanAccountName('a'.repeat(NAME_MAX))).toHaveLength(NAME_MAX)
    expect(cleanAccountName('a'.repeat(NAME_MAX + 1))).toBeNull()
  })
})
