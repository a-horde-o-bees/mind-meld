import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CollectionError,
  createCollection,
  deleteCollection,
  listCollections,
  moveDocument,
  resolveRoomAccess,
  storageOfDocuments,
  unregisterDocument,
} from '../src/collections'
import type { Env } from '../src/env'
import {
  CAPS,
  collectionOverStorage,
  documentFull,
  RATES,
  recordDocumentBytes,
  storageOfCollections,
  withinRate,
} from '../src/limits'
import { addPerson } from '../src/members'
import { assertSignupOpen, guardAuthAttempt, GuardError, type AuthAttempt } from '../src/signup-guard'
import { addMember, addUser, migratedDatabase } from './d1'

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

  it('limits how many people an account adds in a day', async () => {
    const ana = await addUser(db, 'ana')
    const collection = await createCollection(db, ana, 'shared')
    for (let index = 0; index < RATES.invite.max; index += 1) {
      await addPerson(db, ana, collection.id, `guest${index}@example.com`, 'reader')
    }
    expect(await status(addPerson(db, ana, collection.id, 'more@example.com', 'reader'))).toBe(429)
  })
})

describe('per-collection storage', () => {
  /** Register `count` documents in a collection at once, created by `userId`, each storing `bytes`. */
  const fill = (collectionId: string, userId: string, count: number, bytes = 0, prefix = 'doc_fill') =>
    db.batch(
      Array.from({ length: count }, (_, index) =>
        db
          .prepare(`insert into "document" ("room", "collectionId", "createdBy", "bytes") values (?, ?, ?, ?)`)
          .bind(`${prefix}${index}`, collectionId, userId, bytes),
      ),
    )
  const refusal = (run: Promise<unknown>) =>
    run.then(
      () => null,
      (err: unknown) => (err instanceof CollectionError ? { status: err.status, message: err.message } : err),
    )

  it('holds 100 MB per collection, 1,000 documents per collection and 10 MB per document', () => {
    expect(CAPS.storageBytesPerCollection).toBe(100 * 1024 * 1024)
    expect(CAPS.documentsPerCollection).toBe(1000)
    expect(CAPS.documentBytes).toBe(10 * 1024 * 1024)
  })

  it("adds up every document in a collection, whoever created it, and nothing from the collection's other members elsewhere", async () => {
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const shared = await createCollection(db, ana, 'shared')
    const bens = await createCollection(db, ben, 'bens')
    await addMember(db, shared.id, ben, 'editor')
    await resolveRoomAccess(db, ana, 'doc_a', shared.id)
    await resolveRoomAccess(db, ben, 'doc_b', shared.id)
    await resolveRoomAccess(db, ben, 'doc_elsewhere', bens.id)
    await recordDocumentBytes(db, 'doc_a', 3_000_000)
    await recordDocumentBytes(db, 'doc_b', 5_000_000)
    await recordDocumentBytes(db, 'doc_elsewhere', 7_000_000)

    expect(await storageOfCollections(db, ana)).toEqual(new Map([[shared.id, 8_000_000]]))
    expect(await storageOfCollections(db, ben)).toEqual(new Map([[shared.id, 8_000_000], [bens.id, 7_000_000]]))
  })

  it("lists what each of a collection's documents stores, largest first, for an editor and nobody else", async () => {
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const cal = await addUser(db, 'cal')
    const shared = await createCollection(db, ana, 'shared')
    const elsewhere = await createCollection(db, ana, 'elsewhere')
    await addMember(db, shared.id, ben, 'reader')
    await resolveRoomAccess(db, ana, 'doc_small', shared.id)
    await resolveRoomAccess(db, ana, 'doc_large', shared.id)
    await resolveRoomAccess(db, ana, 'doc_elsewhere', elsewhere.id)
    await recordDocumentBytes(db, 'doc_small', 2_000)
    await recordDocumentBytes(db, 'doc_large', 9_000)
    await recordDocumentBytes(db, 'doc_elsewhere', 5_000)

    expect(await storageOfDocuments(db, ana, shared.id)).toEqual({
      used: 11_000,
      limit: CAPS.storageBytesPerCollection,
      documents: [{ room: 'doc_large', bytes: 9_000 }, { room: 'doc_small', bytes: 2_000 }],
    })
    await expect(storageOfDocuments(db, ben, shared.id)).rejects.toMatchObject({ status: 403 })
    await expect(storageOfDocuments(db, cal, shared.id)).rejects.toMatchObject({ status: 404 })
  })

  it('registers a new document only while its collection is under both caps, whoever creates it, and again once one is deleted', async () => {
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const shared = await createCollection(db, ana, 'shared')
    const other = await createCollection(db, ana, 'other')
    await addMember(db, shared.id, ben, 'editor')
    await fill(shared.id, ben, CAPS.documentsPerCollection - 1)

    expect(await resolveRoomAccess(db, ana, 'doc_last', shared.id)).not.toBeNull()
    expect(await resolveRoomAccess(db, ana, 'doc_more', shared.id)).toBeNull()
    expect(await resolveRoomAccess(db, ben, 'doc_bens', shared.id)).toBeNull()
    // The same account goes on making documents in another collection.
    expect(await resolveRoomAccess(db, ana, 'doc_other', other.id)).not.toBeNull()

    await unregisterDocument(db, ana, 'doc_fill0')
    expect(await resolveRoomAccess(db, ana, 'doc_more', shared.id)).not.toBeNull()
  })

  it('registers nothing new in a collection at exactly its storage limit, and still opens what it holds', async () => {
    const ana = await addUser(db, 'ana')
    const shared = await createCollection(db, ana, 'shared')
    await resolveRoomAccess(db, ana, 'doc_a', shared.id)
    await recordDocumentBytes(db, 'doc_a', CAPS.storageBytesPerCollection - 1)
    expect(await resolveRoomAccess(db, ana, 'doc_b', shared.id)).not.toBeNull()

    await recordDocumentBytes(db, 'doc_a', CAPS.storageBytesPerCollection)
    expect(await collectionOverStorage(db, 'doc_a')).toBe(false)
    expect(await resolveRoomAccess(db, ana, 'doc_more', shared.id)).toBeNull()
    expect(await resolveRoomAccess(db, ana, 'doc_a', null)).not.toBeNull()
  })

  it('lets two documents be registered at once only within the cap', async () => {
    const ana = await addUser(db, 'ana')
    const shared = await createCollection(db, ana, 'shared')
    await fill(shared.id, ana, CAPS.documentsPerCollection - 1)
    const outcomes = await Promise.all([
      resolveRoomAccess(db, ana, 'doc_x', shared.id),
      resolveRoomAccess(db, ana, 'doc_y', shared.id),
    ])
    expect(outcomes.filter((outcome) => outcome !== null)).toHaveLength(1)
  })

  it('closes every document in a full collection and none outside it, and reopens them once it is back under', async () => {
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const [personal] = await listCollections(db, ana)
    const shared = await createCollection(db, ana, 'shared')
    const other = await createCollection(db, ana, 'other')
    await addMember(db, shared.id, ben, 'editor')
    await resolveRoomAccess(db, ana, 'doc_a', shared.id)
    await resolveRoomAccess(db, ben, 'doc_bens', shared.id)
    await resolveRoomAccess(db, ana, 'doc_other', other.id)
    await resolveRoomAccess(db, ana, 'doc_private', personal!.id)

    await recordDocumentBytes(db, 'doc_a', CAPS.storageBytesPerCollection + 1)
    expect(await collectionOverStorage(db, 'doc_a')).toBe(true)
    // Someone else's document in the full collection closes with it.
    expect(await collectionOverStorage(db, 'doc_bens')).toBe(true)
    // The same account's documents elsewhere, Private included, keep working.
    expect(await collectionOverStorage(db, 'doc_other')).toBe(false)
    expect(await collectionOverStorage(db, 'doc_private')).toBe(false)

    await unregisterDocument(db, ana, 'doc_a')
    expect(await collectionOverStorage(db, 'doc_bens')).toBe(false)
  })

  it('fills the Private collection like any other', async () => {
    const ana = await addUser(db, 'ana')
    const [personal] = await listCollections(db, ana)
    await resolveRoomAccess(db, ana, 'doc_a', personal!.id)
    await recordDocumentBytes(db, 'doc_a', CAPS.storageBytesPerCollection + 1)
    expect(await collectionOverStorage(db, 'doc_a')).toBe(true)
    expect(await resolveRoomAccess(db, ana, 'doc_more', personal!.id)).toBeNull()
  })

  it('never closes a collection index, which counts nothing', async () => {
    const ana = await addUser(db, 'ana')
    const shared = await createCollection(db, ana, 'shared')
    await fill(shared.id, ana, 1, CAPS.storageBytesPerCollection + 1)
    expect(await collectionOverStorage(db, `index_${shared.id}`)).toBe(false)
    await recordDocumentBytes(db, `index_${shared.id}`, 1)
    expect(await storageOfCollections(db, ana)).toEqual(new Map([[shared.id, CAPS.storageBytesPerCollection + 1]]))
  })

  it('refuses, in words, to move a document into a collection it would take past its storage', async () => {
    const ana = await addUser(db, 'ana')
    const from = await createCollection(db, ana, 'from')
    const to = await createCollection(db, ana, 'to')
    await resolveRoomAccess(db, ana, 'doc_a', from.id)
    await resolveRoomAccess(db, ana, 'doc_there', to.id)
    await recordDocumentBytes(db, 'doc_a', 1000)
    await recordDocumentBytes(db, 'doc_there', CAPS.storageBytesPerCollection - 1000)
    await moveDocument(db, ana, 'doc_a', to.id)
    await moveDocument(db, ana, 'doc_a', from.id)

    await recordDocumentBytes(db, 'doc_a', 1001)
    expect(await refusal(moveDocument(db, ana, 'doc_a', to.id))).toEqual({
      status: 409,
      message: 'That collection has no room for this document: it would store more than 100 MB. Free some of its storage, or move the document somewhere else.',
    })
    expect(await db.prepare(`select "collectionId" from "document" where "room" = 'doc_a'`).first()).toEqual({ collectionId: from.id })
  })

  it('refuses, in words, to move a document into a collection that holds 1,000 documents', async () => {
    const ana = await addUser(db, 'ana')
    const from = await createCollection(db, ana, 'from')
    const to = await createCollection(db, ana, 'to')
    await resolveRoomAccess(db, ana, 'doc_a', from.id)
    await fill(to.id, ana, CAPS.documentsPerCollection)
    expect(await refusal(moveDocument(db, ana, 'doc_a', to.id))).toEqual({
      status: 409,
      message: 'That collection holds 1,000 documents, the most a collection can. Delete one there, or move the document somewhere else.',
    })
  })

  it('moves a document out of a full collection, which frees that space for the rest', async () => {
    const ana = await addUser(db, 'ana')
    const full = await createCollection(db, ana, 'full')
    const roomy = await createCollection(db, ana, 'roomy')
    await resolveRoomAccess(db, ana, 'doc_big', full.id)
    await resolveRoomAccess(db, ana, 'doc_rest', full.id)
    await recordDocumentBytes(db, 'doc_big', 20_000_000)
    await fill(full.id, ana, 1, CAPS.storageBytesPerCollection, 'doc_huge')
    expect(await collectionOverStorage(db, 'doc_rest')).toBe(true)

    await moveDocument(db, ana, 'doc_big', roomy.id)
    expect(await collectionOverStorage(db, 'doc_big')).toBe(false)
    // Back to exactly its limit, at which it takes changes.
    expect(await collectionOverStorage(db, 'doc_rest')).toBe(false)
  })

  it('moves a document to the collection it is already in without counting it twice', async () => {
    const ana = await addUser(db, 'ana')
    const shared = await createCollection(db, ana, 'shared')
    await resolveRoomAccess(db, ana, 'doc_a', shared.id)
    await recordDocumentBytes(db, 'doc_a', CAPS.storageBytesPerCollection)
    await moveDocument(db, ana, 'doc_a', shared.id)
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
  it.todo('tells someone whose collection is full why a new document does not sync')
})
