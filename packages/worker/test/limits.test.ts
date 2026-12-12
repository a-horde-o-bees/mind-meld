import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CollectionError, createCollection, deleteCollection, listCollections, resolveRoomAccess, unregisterDocument } from '../src/collections'
import type { Env } from '../src/env'
import {
  accountUsage,
  CAPS,
  creatorOverStorage,
  documentFull,
  RATES,
  recordDocumentBytes,
  storageUsed,
  withinRate,
} from '../src/limits'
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
    ['/change-password', RATES.changePassword],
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

  it('stops an account creating a collection once it edits ten, the Private one not counted, and says what to do', async () => {
    const ana = await addUser(db, 'ana')
    await listCollections(db, ana)
    const made = []
    for (let index = 0; index < CAPS.editedCollectionsPerAccount; index += 1) {
      made.push(await createCollection(db, ana, `c${index}`))
    }
    const refused = await createCollection(db, ana, 'one more').catch((err: unknown) => err)
    expect(refused).toMatchObject({
      status: 403,
      message: 'You can edit 10 collections, and you would edit a new one too. Leave one to make another.',
    })
    expect(await db.prepare(`select count(*) as "n" from "collection" where "name" = 'one more'`).first()).toEqual({ n: 0 })
    await deleteCollection(db, ana, made[0]!.id)
    await createCollection(db, ana, 'one more')
  })

  it('counts what an account edits, whoever created it, and not what it reads', async () => {
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const role = async (collectionId: string, value: string) =>
      db
        .prepare(`insert into "collection_member" ("collectionId", "userId", "role") values (?, ?, ?)`)
        .bind(collectionId, ana, value)
        .run()
    for (let index = 0; index < 20; index += 1) {
      await db.prepare(`insert into "collection" ("id", "name", "createdAt") values (?, ?, 0)`).bind(`r${index}`, `r${index}`).run()
      await role(`r${index}`, 'reader')
    }
    await createCollection(db, ana, 'mine')
    for (let index = 0; index < CAPS.editedCollectionsPerAccount - 1; index += 1) {
      await role((await createCollection(db, ben, `e${index}`)).id, 'editor')
    }
    expect(await status(createCollection(db, ana, 'eleventh'))).toBe(403)
  })

  it('lets two collections be created at once only within the limit', async () => {
    const ana = await addUser(db, 'ana')
    for (let index = 0; index < CAPS.editedCollectionsPerAccount - 1; index += 1) await createCollection(db, ana, `c${index}`)
    const outcomes = await Promise.allSettled([createCollection(db, ana, 'x'), createCollection(db, ana, 'y')])
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected'])
  })

  it('stops an account creating documents past its cap, in every collection together, until one is deleted', async () => {
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const first = await createCollection(db, ana, 'first')
    const second = await createCollection(db, ana, 'second')
    await db
      .prepare(`insert into "collection_member" ("collectionId", "userId", "role") values (?, ?, 'editor')`)
      .bind(second.id, ben)
      .run()
    await db.batch(
      Array.from({ length: CAPS.documentsPerAccount - 1 }, (_, index) =>
        db.prepare(`insert into "document" ("room", "collectionId", "createdBy") values (?, ?, ?)`).bind(`doc_${index}`, first.id, ana),
      ),
    )
    expect(await resolveRoomAccess(db, ana, 'doc_last', second.id)).not.toBeNull()
    expect(await resolveRoomAccess(db, ana, 'doc_more', second.id)).toBeNull()
    // Someone else's document in the same collection counts against them.
    expect(await resolveRoomAccess(db, ben, 'doc_bens', second.id)).not.toBeNull()

    await unregisterDocument(db, ana, 'doc_0')
    expect(await resolveRoomAccess(db, ana, 'doc_more', second.id)).not.toBeNull()
  })

  it('adds up what an account stores across every document it created', async () => {
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const collection = await createCollection(db, ana, 'shared')
    await db
      .prepare(`insert into "collection_member" ("collectionId", "userId", "role") values (?, ?, 'editor')`)
      .bind(collection.id, ben)
      .run()
    await resolveRoomAccess(db, ana, 'doc_a', collection.id)
    await resolveRoomAccess(db, ana, 'doc_b', collection.id)
    await resolveRoomAccess(db, ben, 'doc_bens', collection.id)
    await recordDocumentBytes(db, 'doc_a', 3_000_000)
    await recordDocumentBytes(db, 'doc_bens', 5_000_000)

    // A document nothing has been saved in counts nothing.
    expect(await storageUsed(db, ana)).toBe(3_000_000)
    expect(await storageUsed(db, ben)).toBe(5_000_000)
  })

  it('counts the documents an account created in every collection, and not the others in them', async () => {
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const first = await createCollection(db, ana, 'first')
    const second = await createCollection(db, ana, 'second')
    await db
      .prepare(`insert into "collection_member" ("collectionId", "userId", "role") values (?, ?, 'editor')`)
      .bind(first.id, ben)
      .run()
    await resolveRoomAccess(db, ana, 'doc_a', first.id)
    await resolveRoomAccess(db, ana, 'doc_b', second.id)
    await resolveRoomAccess(db, ben, 'doc_bens', first.id)
    await recordDocumentBytes(db, 'doc_b', 2_000)
    await recordDocumentBytes(db, 'doc_bens', 7_000)

    expect(await accountUsage(db, ana)).toEqual({ bytes: 2_000, documents: 2 })
    expect(await accountUsage(db, ben)).toEqual({ bytes: 7_000, documents: 1 })
    expect(await accountUsage(db, await addUser(db, 'cy'))).toEqual({ bytes: 0, documents: 0 })
  })

  it('closes every document an account created once it stores too much, and reopens them when one is deleted', async () => {
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const collection = await createCollection(db, ana, 'shared')
    await db
      .prepare(`insert into "collection_member" ("collectionId", "userId", "role") values (?, ?, 'editor')`)
      .bind(collection.id, ben)
      .run()
    await resolveRoomAccess(db, ana, 'doc_a', collection.id)
    await resolveRoomAccess(db, ana, 'doc_b', collection.id)
    await resolveRoomAccess(db, ben, 'doc_bens', collection.id)

    await recordDocumentBytes(db, 'doc_a', CAPS.storageBytesPerAccount)
    expect(await creatorOverStorage(db, 'doc_b')).toBe(false)

    await recordDocumentBytes(db, 'doc_a', CAPS.storageBytesPerAccount + 1)
    expect(await creatorOverStorage(db, 'doc_a')).toBe(true)
    expect(await creatorOverStorage(db, 'doc_b')).toBe(true)
    // Someone else's document in the same collection is theirs to fill.
    expect(await creatorOverStorage(db, 'doc_bens')).toBe(false)
    // A full account registers nothing new, and still opens what exists.
    expect(await resolveRoomAccess(db, ana, 'doc_more', collection.id)).toBeNull()
    expect(await resolveRoomAccess(db, ana, 'doc_a', null)).not.toBeNull()

    await unregisterDocument(db, ana, 'doc_a')
    expect(await creatorOverStorage(db, 'doc_b')).toBe(false)
    expect(await resolveRoomAccess(db, ana, 'doc_more', collection.id)).not.toBeNull()
  })

  it('charges nobody for a room with no recorded creator, such as a collection index', async () => {
    expect(await creatorOverStorage(db, 'index_anything')).toBe(false)
    await recordDocumentBytes(db, 'index_anything', 1)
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

describe('what one room holds', () => {
  it('closes a document once its saved size passes the ceiling', () => {
    expect(documentFull(CAPS.documentBytes, 0)).toBe(false)
    expect(documentFull(CAPS.documentBytes + 1, 0)).toBe(true)
  })

  it('closes a document mid-burst at twice the ceiling, before the next save measures it', () => {
    expect(documentFull(100, CAPS.documentBytes)).toBe(false)
    expect(documentFull(100, 2 * CAPS.documentBytes)).toBe(true)
  })

  it.todo('tells the people who have a closed document open that their edits are no longer saved')
  it.todo('tells someone with no storage left why a new document does not sync')
})
