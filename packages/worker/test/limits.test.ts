import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CollectionError, createCollection, deleteCollection, resolveRoomAccess, unregisterDocument } from '../src/collections'
import type { Env } from '../src/env'
import { CAPS, documentFull, RATES, withinRate } from '../src/limits'
import { addPerson } from '../src/members'
import { assertSignupOpen, guardAuthAttempt, GuardError, type AuthAttempt } from '../src/signup-guard'
import { addUser, migratedDatabase } from './d1'

let db: D1Database
beforeEach(() => {
  db = migratedDatabase()
})
afterEach(() => vi.unstubAllGlobals())

describe('rate counter', () => {
  const rate = { max: 2, windowMs: 1000 }

  it('admits up to the maximum inside one window and refuses the rest', async () => {
    expect(await withinRate(db, 'k', rate, 0)).toBe(true)
    expect(await withinRate(db, 'k', rate, 10)).toBe(true)
    expect(await withinRate(db, 'k', rate, 20)).toBe(false)
    expect(await withinRate(db, 'k', rate, 999)).toBe(false)
  })

  it('starts again once the window has passed', async () => {
    await withinRate(db, 'k', rate, 0)
    await withinRate(db, 'k', rate, 0)
    expect(await withinRate(db, 'k', rate, 1000)).toBe(true)
  })

  it('counts each key on its own', async () => {
    await withinRate(db, 'a', rate, 0)
    await withinRate(db, 'a', rate, 0)
    expect(await withinRate(db, 'b', rate, 0)).toBe(true)
  })

  it('leaves no counter behind after its window', async () => {
    await withinRate(db, 'old', rate, 0)
    await withinRate(db, 'new', rate, 5000)
    const rows = await db.prepare(`select "key" from "rate_limit"`).all<{ key: string }>()
    expect(rows.results.map((row) => row.key)).toEqual(['new'])
  })
})

describe('sign-up and reset guard', () => {
  const open = (): Env => ({ DB: db, TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' }) as Env
  const closed = (): Env => ({ DB: db }) as Env
  const attempt = (overrides: Partial<AuthAttempt> = {}): AuthAttempt => ({
    path: '/sign-up/email',
    email: 'ana@example.com',
    token: 'token',
    ip: '203.0.113.1',
    ...overrides,
  })

  /** Turnstile answering as told, recording what it was asked. */
  const turnstile = (success: boolean) => {
    const calls: URLSearchParams[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        calls.push(init.body as URLSearchParams)
        return new Response(JSON.stringify({ success }))
      }),
    )
    return calls
  }

  const refusal = async (run: Promise<void>) => {
    const err = await run.then(
      () => null,
      (caught: unknown) => caught,
    )
    return err instanceof GuardError ? err.status : err
  }

  it('refuses every new account while Turnstile has no keys', async () => {
    const calls = turnstile(true)
    expect(await refusal(guardAuthAttempt(closed(), attempt()))).toBe('FORBIDDEN')
    expect(() => assertSignupOpen(closed())).toThrow(GuardError)
    expect(() => assertSignupOpen({ DB: db, TURNSTILE_SITE_KEY: 'site' } as Env)).toThrow(GuardError)
    expect(() => assertSignupOpen(open())).not.toThrow()
    expect(calls).toHaveLength(0)
  })

  it('admits a sign-up whose token Turnstile accepts, from any address', async () => {
    const calls = turnstile(true)
    await guardAuthAttempt(open(), attempt({ email: 'stranger@anywhere.net' }))
    expect(calls[0]!.get('secret')).toBe('secret')
    expect(calls[0]!.get('response')).toBe('token')
    expect(calls[0]!.get('remoteip')).toBe('203.0.113.1')
  })

  it.each(['/sign-up/email', '/request-password-reset', '/send-verification-email'])(
    'refuses %s when Turnstile rejects the token, or there is none',
    async (path) => {
      turnstile(false)
      expect(await refusal(guardAuthAttempt(open(), attempt({ path })))).toBe('FORBIDDEN')
      const calls = turnstile(true)
      expect(await refusal(guardAuthAttempt(open(), attempt({ path, token: null })))).toBe('FORBIDDEN')
      expect(calls).toHaveLength(0)
    },
  )

  it('refuses when Turnstile cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('down'))))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await refusal(guardAuthAttempt(open(), attempt()))).toBe('FORBIDDEN')
  })

  it('keeps password reset working, rate limited, while Turnstile has no keys', async () => {
    const calls = turnstile(true)
    await guardAuthAttempt(closed(), attempt({ path: '/request-password-reset', token: null }))
    expect(calls).toHaveLength(0)
  })

  it('asks no token of a sign-in, and leaves other paths alone', async () => {
    const calls = turnstile(false)
    await guardAuthAttempt(open(), attempt({ path: '/sign-in/email', token: null }))
    await guardAuthAttempt(open(), attempt({ path: '/get-session', token: null }))
    expect(calls).toHaveLength(0)
    const rows = await db.prepare(`select "key" from "rate_limit" order by "key"`).all<{ key: string }>()
    expect(rows.results.map((row) => row.key)).toEqual(['sign-in:email:ana@example.com', 'sign-in:ip:203.0.113.1'])
  })

  it.each([
    ['/sign-up/email', RATES.signUp],
    ['/request-password-reset', RATES.passwordReset],
    ['/sign-in/email', RATES.signIn],
  ] as const)('limits %s per network address', async (path, rate) => {
    turnstile(true)
    for (let index = 0; index < rate.ip.max; index += 1) {
      await guardAuthAttempt(open(), attempt({ path, email: `user${index}@example.com` }), 0)
    }
    expect(await refusal(guardAuthAttempt(open(), attempt({ path, email: 'more@example.com' }), 0))).toBe(
      'TOO_MANY_REQUESTS',
    )
    await guardAuthAttempt(open(), attempt({ path, email: 'more@example.com', ip: '203.0.113.2' }), 0)
    await guardAuthAttempt(open(), attempt({ path, email: 'more@example.com' }), rate.ip.windowMs)
  })

  it.each([
    ['/sign-up/email', RATES.signUp],
    ['/request-password-reset', RATES.passwordReset],
    ['/sign-in/email', RATES.signIn],
  ] as const)('limits %s per target address, whatever its casing', async (path, rate) => {
    turnstile(true)
    for (let index = 0; index < rate.email.max; index += 1) {
      await guardAuthAttempt(open(), attempt({ path, ip: `198.51.100.${index}` }), 0)
    }
    expect(
      await refusal(guardAuthAttempt(open(), attempt({ path, email: ' Ana@Example.COM', ip: '198.51.100.200' }), 0)),
    ).toBe('TOO_MANY_REQUESTS')
  })

  it('does not count a failed check against the target address', async () => {
    turnstile(false)
    for (let index = 0; index < RATES.signUp.email.max; index += 1) {
      await refusal(guardAuthAttempt(open(), attempt({ ip: `198.51.100.${index}` }), 0))
    }
    turnstile(true)
    await guardAuthAttempt(open(), attempt({ ip: '198.51.100.200' }), 0)
  })

  it('stops a flood from one address before it reaches Turnstile', async () => {
    const calls = turnstile(false)
    for (let index = 0; index < RATES.signUp.ip.max + 3; index += 1) {
      await refusal(guardAuthAttempt(open(), attempt(), 0))
    }
    expect(calls).toHaveLength(RATES.signUp.ip.max)
  })
})

describe('per-account caps', () => {
  const status = async (run: Promise<unknown>) => {
    const err = await run.then(
      () => null,
      (caught: unknown) => caught,
    )
    return err instanceof CollectionError ? err.status : err
  }

  it('stops an account creating collections past its cap, until one is deleted', async () => {
    const ana = await addUser(db, 'ana')
    const made = []
    for (let index = 0; index < CAPS.collectionsPerAccount; index += 1) {
      made.push(await createCollection(db, ana, `c${index}`))
    }
    expect(await status(createCollection(db, ana, 'one more'))).toBe(403)
    await deleteCollection(db, ana, made[0]!.id)
    await createCollection(db, ana, 'one more')
  })

  it('counts what an account created, not what others made it an owner of', async () => {
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    for (let index = 0; index < CAPS.collectionsPerAccount; index += 1) {
      const collection = await createCollection(db, ben, `c${index}`)
      await db
        .prepare(`insert into "collection_member" ("collectionId", "userId", "role") values (?, ?, 'owner')`)
        .bind(collection.id, ana)
        .run()
    }
    await createCollection(db, ana, 'mine')
  })

  it('stops an account registering documents past its cap, until one is deleted', async () => {
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const collection = await createCollection(db, ana, 'shared')
    await db
      .prepare(`insert into "collection_member" ("collectionId", "userId", "role") values (?, ?, 'editor')`)
      .bind(collection.id, ben)
      .run()
    for (let index = 0; index < CAPS.documentsPerAccount; index += 1) {
      await db
        .prepare(`insert into "document" ("room", "collectionId", "createdBy") values (?, ?, ?)`)
        .bind(`doc_${index}`, collection.id, ana)
        .run()
    }
    expect(await resolveRoomAccess(db, ana, 'doc_more', collection.id)).toBeNull()
    // The cap is each account's own, and never closes a document that exists.
    expect(await resolveRoomAccess(db, ben, 'doc_bens', collection.id)).not.toBeNull()
    expect(await resolveRoomAccess(db, ana, 'doc_0', null)).not.toBeNull()

    await unregisterDocument(db, ana, 'doc_0')
    expect(await resolveRoomAccess(db, ana, 'doc_more', collection.id)).not.toBeNull()
  })

  it('limits how many people an account adds in a day', async () => {
    const ana = await addUser(db, 'ana')
    const collection = await createCollection(db, ana, 'shared')
    for (let index = 0; index < RATES.invite.max; index += 1) {
      await addPerson(db, ana, collection.id, `guest${index}@example.com`, 'reader')
    }
    expect(await status(addPerson(db, ana, collection.id, 'more@example.com', 'reader'))).toBe(429)
  })
})

describe('document size cap', () => {
  it('closes a document once its saved size passes the cap', () => {
    expect(documentFull(CAPS.documentBytes, 0)).toBe(false)
    expect(documentFull(CAPS.documentBytes + 1, 0)).toBe(true)
  })

  it('closes a document mid-burst at twice the cap, before the next save measures it', () => {
    expect(documentFull(100, CAPS.documentBytes)).toBe(false)
    expect(documentFull(100, 2 * CAPS.documentBytes)).toBe(true)
  })

  it.todo('tells the people who have a full document open that their edits are no longer saved')
  it.todo('tells someone at their document cap why a new document does not sync')
})
