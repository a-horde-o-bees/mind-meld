import { beforeEach, describe, expect, it } from 'vitest'
import { CollectionError, createCollection, listCollections, resolveRoomAccess } from '../src/collections'
import { inviteEmail } from '../src/mailer'
import { addPerson, cancelInvite, listPeople, removeMember, setRole } from '../src/members'
import { indexRoomOf } from '../src/routing'
import { addMember, addUser, migratedDatabase } from './d1'

let db: D1Database
let ana: string
let ben: string
let household: string

beforeEach(async () => {
  db = migratedDatabase()
  ana = await addUser(db, 'ana')
  ben = await addUser(db, 'ben')
  household = (await createCollection(db, ana, 'Household')).id
})

const status = async (attempt: Promise<unknown>) => {
  const error = await attempt.then(
    () => null,
    (err: unknown) => err,
  )
  expect(error).toBeInstanceOf(CollectionError)
  return (error as CollectionError).status
}

const roleOf = async (userId: string) =>
  (await listCollections(db, userId)).find((collection) => collection.id === household)?.role ?? null

describe('adding people', () => {
  it('adds an address with a confirmed account straight away', async () => {
    expect(await addPerson(db, ana, household, ' Ben@Example.com ', 'editor')).toEqual({
      email: 'ben@example.com',
      joined: true,
    })
    expect(await roleOf(ben)).toBe('editor')
  })

  it('holds an invitation for an address with no account until it signs up', async () => {
    expect(await addPerson(db, ana, household, 'cy@example.com', 'reader')).toMatchObject({ joined: false })
    expect((await listPeople(db, ana, household)).invites).toEqual([{ email: 'cy@example.com', role: 'reader' }])

    const cy = await addUser(db, 'cy')
    expect(await roleOf(cy)).toBe('reader')
    expect((await listPeople(db, ana, household)).invites).toEqual([])
  })

  it('does not hand an invitation to an account that has not confirmed the address', async () => {
    await addPerson(db, ana, household, 'cy@example.com', 'editor')
    const cy = await addUser(db, 'cy')
    await db.prepare(`update "user" set "emailVerified" = 0 where "id" = ?`).bind(cy).run()

    expect(await roleOf(cy)).toBeNull()
    expect(await addPerson(db, ana, household, 'cy@example.com', 'editor')).toMatchObject({ joined: false })

    await db.prepare(`update "user" set "emailVerified" = 1 where "id" = ?`).bind(cy).run()
    expect(await roleOf(cy)).toBe('editor')
  })

  it('keeps the latest role when an address is invited twice', async () => {
    await addPerson(db, ana, household, 'cy@example.com', 'reader')
    await addPerson(db, ana, household, 'cy@example.com', 'editor')
    expect((await listPeople(db, ana, household)).invites).toEqual([{ email: 'cy@example.com', role: 'editor' }])
  })

  it('lets an owner withdraw an invitation', async () => {
    await addPerson(db, ana, household, 'cy@example.com', 'editor')
    await cancelInvite(db, ana, household, 'Cy@example.com')
    expect(await roleOf(await addUser(db, 'cy'))).toBeNull()
  })

  it('is refused to everyone but owners', async () => {
    await addMember(db, household, ben, 'editor')
    expect(await status(addPerson(db, ben, household, 'cy@example.com', 'reader'))).toBe(403)
    expect(await status(cancelInvite(db, ben, household, 'cy@example.com'))).toBe(403)
    const cy = await addUser(db, 'cy')
    expect(await status(addPerson(db, cy, household, 'cy@example.com', 'owner'))).toBe(404)
  })

  it('refuses a second membership, a bad address and an unknown role', async () => {
    await addPerson(db, ana, household, 'ben@example.com', 'editor')
    expect(await status(addPerson(db, ana, household, 'ben@example.com', 'owner'))).toBe(400)
    expect(await roleOf(ben)).toBe('editor')
    expect(await status(addPerson(db, ana, household, 'not an address', 'editor'))).toBe(400)
    expect(await status(addPerson(db, ana, household, 'cy@example.com', 'admin'))).toBe(400)
  })

  it('never opens a personal collection to anyone else', async () => {
    const personal = (await listCollections(db, ana)).find((collection) => collection.personal)!
    expect(await status(addPerson(db, ana, personal.id, 'ben@example.com', 'reader'))).toBe(403)
    expect(await status(removeMember(db, ana, personal.id, ana))).toBe(403)
  })
})

describe('the member list', () => {
  it('is visible to every member and to nobody else', async () => {
    await addMember(db, household, ben, 'reader')
    const { members } = await listPeople(db, ben, household)
    expect(members.map((member) => [member.userId, member.role])).toEqual([
      ['ana', 'owner'],
      ['ben', 'reader'],
    ])
    expect(await status(listPeople(db, await addUser(db, 'cy'), household))).toBe(404)
  })
})

describe('roles', () => {
  beforeEach(() => addMember(db, household, ben, 'editor'))

  it('lets an owner change a role, including making another owner', async () => {
    await setRole(db, ana, household, ben, 'owner')
    expect(await roleOf(ben)).toBe('owner')
    await setRole(db, ben, household, ana, 'reader')
    expect(await roleOf(ana)).toBe('reader')
  })

  it('is refused to non-owners', async () => {
    expect(await status(setRole(db, ben, household, ben, 'owner'))).toBe(403)
  })

  it('keeps at least one owner', async () => {
    expect(await status(setRole(db, ana, household, ana, 'editor'))).toBe(400)
    expect(await status(removeMember(db, ana, household, ana))).toBe(400)
    expect(await roleOf(ana)).toBe('owner')
  })

  it('keeps an owner when two owners step down at once', async () => {
    await setRole(db, ana, household, ben, 'owner')
    const outcomes = await Promise.allSettled([
      setRole(db, ana, household, ana, 'editor'),
      setRole(db, ben, household, ben, 'editor'),
    ])
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect([await roleOf(ana), await roleOf(ben)].sort()).toEqual(['editor', 'owner'])
  })
})

describe('removing people', () => {
  beforeEach(async () => {
    await addMember(db, household, ben, 'editor')
    await resolveRoomAccess(db, ana, 'note_a', household)
  })

  it('lets an owner remove a member, who then loses every room', async () => {
    await removeMember(db, ana, household, ben)
    expect(await roleOf(ben)).toBeNull()
    expect(await resolveRoomAccess(db, ben, 'note_a', null)).toBeNull()
    expect(await resolveRoomAccess(db, ben, indexRoomOf(household), null)).toBeNull()
  })

  it('lets anyone leave, and nobody but an owner remove someone else', async () => {
    const cy = await addUser(db, 'cy')
    await addMember(db, household, cy, 'reader')
    expect(await status(removeMember(db, cy, household, ben))).toBe(403)
    await removeMember(db, cy, household, cy)
    expect(await roleOf(cy)).toBeNull()
  })
})

describe('invitation email', () => {
  it('escapes names typed by users in the HTML body', () => {
    const mail = inviteEmail('<b>Ana</b>', 'R&D "plans"', 'https://app.example.com', true)
    expect(mail.html).toContain('&lt;b&gt;Ana&lt;/b&gt; added you to “R&amp;D &quot;plans&quot;”')
    expect(mail.html).not.toContain('<b>Ana</b>')
    expect(mail.text).toContain('<b>Ana</b> added you to “R&D "plans"”')
  })

  it('tells someone without an account to create one', () => {
    expect(inviteEmail('Ana', 'Household', 'https://app.example.com', false).text).toContain('Create an account')
    expect(inviteEmail('Ana', 'Household', 'https://app.example.com', true).text).toContain('Open Mind Meld')
  })
})
