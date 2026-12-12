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

  it('lets any editor withdraw an invitation', async () => {
    await addMember(db, household, ben, 'editor')
    await addPerson(db, ana, household, 'cy@example.com', 'editor')
    await cancelInvite(db, ben, household, 'Cy@example.com')
    expect(await roleOf(await addUser(db, 'cy'))).toBeNull()
  })

  it('lets any editor add people, and no reader or outsider', async () => {
    await addMember(db, household, ben, 'editor')
    await addPerson(db, ben, household, 'dee@example.com', 'editor')
    const cy = await addUser(db, 'cy')
    await addMember(db, household, cy, 'reader')
    expect(await status(addPerson(db, cy, household, 'eve@example.com', 'reader'))).toBe(403)
    expect(await status(cancelInvite(db, cy, household, 'dee@example.com'))).toBe(403)
    const eve = await addUser(db, 'eve')
    expect(await status(addPerson(db, eve, household, 'eve@example.com', 'editor'))).toBe(404)
  })

  it('refuses a second membership, a bad address and any role but editor and reader', async () => {
    await addPerson(db, ana, household, 'ben@example.com', 'editor')
    expect(await status(addPerson(db, ana, household, 'ben@example.com', 'reader'))).toBe(400)
    expect(await roleOf(ben)).toBe('editor')
    expect(await status(addPerson(db, ana, household, 'not an address', 'editor'))).toBe(400)
    expect(await status(addPerson(db, ana, household, 'cy@example.com', 'admin'))).toBe(400)
    expect(await status(addPerson(db, ana, household, 'cy@example.com', 'owner'))).toBe(400)
    expect((await listPeople(db, ana, household)).invites).toEqual([])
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
      ['ana', 'editor'],
      ['ben', 'reader'],
    ])
    expect(await status(listPeople(db, await addUser(db, 'cy'), household))).toBe(404)
  })
})

describe('roles', () => {
  beforeEach(() => addMember(db, household, ben, 'editor'))

  it('lets any editor change anyone’s role, another editor’s included', async () => {
    await setRole(db, ben, household, ana, 'reader')
    expect(await roleOf(ana)).toBe('reader')
    await setRole(db, ben, household, ana, 'editor')
    expect(await roleOf(ana)).toBe('editor')
  })

  it('is refused to readers', async () => {
    const cy = await addUser(db, 'cy')
    await addMember(db, household, cy, 'reader')
    expect(await status(setRole(db, cy, household, cy, 'editor'))).toBe(403)
    expect(await status(setRole(db, cy, household, ben, 'reader'))).toBe(403)
  })

  it('refuses the role owner as it refuses any unknown role', async () => {
    expect(await status(setRole(db, ana, household, ben, 'owner'))).toBe(400)
    expect(await roleOf(ben)).toBe('editor')
  })

  it('will not let the last editor make themselves a reader, and says what to do instead', async () => {
    await setRole(db, ana, household, ben, 'reader')
    const refused = await setRole(db, ana, household, ana, 'reader').catch((err: unknown) => err)
    expect(refused).toMatchObject({ status: 400, message: expect.stringMatching(/Leave it, or make someone else an editor/) })
    expect(await roleOf(ana)).toBe('editor')
  })

  it('keeps an editor when two editors make each other readers at once', async () => {
    const outcomes = await Promise.allSettled([
      setRole(db, ana, household, ben, 'reader'),
      setRole(db, ben, household, ana, 'reader'),
    ])
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect([await roleOf(ana), await roleOf(ben)].sort()).toEqual(['editor', 'reader'])
  })
})

describe('removing people', () => {
  beforeEach(async () => {
    await addMember(db, household, ben, 'editor')
    await resolveRoomAccess(db, ana, 'doc_a', household)
  })

  it('lets any editor remove anyone, another editor included, who then loses every room', async () => {
    const cy = await addUser(db, 'cy')
    await addMember(db, household, cy, 'reader')
    expect(await removeMember(db, ben, household, cy)).toBe('removed')
    expect(await removeMember(db, ben, household, ana)).toBe('removed')
    expect(await roleOf(ana)).toBeNull()
    expect(await resolveRoomAccess(db, ana, 'doc_a', null)).toBeNull()
    expect(await resolveRoomAccess(db, ana, indexRoomOf(household), null)).toBeNull()
  })

  it('lets anyone leave, and no reader remove someone else', async () => {
    const cy = await addUser(db, 'cy')
    await addMember(db, household, cy, 'reader')
    expect(await status(removeMember(db, cy, household, ben))).toBe(403)
    await setRole(db, ben, household, ben, 'reader')
    expect(await status(removeMember(db, cy, household, ana))).toBe(403)
    expect(await removeMember(db, cy, household, cy)).toBe('removed')
    expect(await roleOf(cy)).toBeNull()
  })

  it('lets an editor leave while another editor stays', async () => {
    expect(await removeMember(db, ana, household, ana)).toBe('removed')
    expect(await roleOf(ben)).toBe('editor')
  })

  it('changes nothing when the last editor leaves, and says so, for the collection to be deleted', async () => {
    await setRole(db, ana, household, ben, 'reader')
    expect(await removeMember(db, ana, household, ana)).toBe('last editor')
    expect(await roleOf(ana)).toBe('editor')
  })

  it('leaves exactly one editor to delete the collection when the last two leave at once', async () => {
    const outcomes = await Promise.all([removeMember(db, ana, household, ana), removeMember(db, ben, household, ben)])
    expect([...outcomes].sort()).toEqual(['last editor', 'removed'])
    const { results } = await db.prepare(`select "role" from "collection_member" where "collectionId" = ?`).bind(household).all()
    expect(results).toEqual([{ role: 'editor' }])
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
