import { beforeEach, describe, expect, it } from 'vitest'
import { CollectionError, createCollection, listCollections, resolveRoomAccess } from '../src/collections'
import { inviteEmail } from '../src/mailer'
import { CAPS } from '../src/limits'
import {
  addPerson,
  cancelInvite,
  declineInvite,
  joinCollection,
  listReceivedInvites,
  listMembers,
  removeMember,
  setRole,
} from '../src/members'
import { listRoomOf } from '../src/routing'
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

const invites = async () => (await listMembers(db, ana, household)).invites

describe('inviting people', () => {
  it('invites an address with a confirmed account, which joins nothing until it accepts', async () => {
    expect(await addPerson(db, ana, household, ' Ben@Example.com ', 'editor')).toEqual({
      email: 'ben@example.com',
      role: 'editor',
      hasAccount: true,
    })
    expect(await roleOf(ben)).toBeNull()
    expect(await invites()).toEqual([{ email: 'ben@example.com', role: 'editor', hasAccount: true }])
    expect(await listReceivedInvites(db, ben)).toEqual([
      { collectionId: household, name: 'Household', role: 'editor', invitedBy: ['ana'] },
    ])
  })

  it('holds an invite for an address with no account, which it sees, still waiting, once it signs up', async () => {
    expect(await addPerson(db, ana, household, 'cy@example.com', 'reader')).toMatchObject({ hasAccount: false })
    expect(await invites()).toEqual([{ email: 'cy@example.com', role: 'reader', hasAccount: false }])

    const cy = await addUser(db, 'cy')
    expect(await roleOf(cy)).toBeNull()
    expect(await listReceivedInvites(db, cy)).toEqual([
      { collectionId: household, name: 'Household', role: 'reader', invitedBy: ['ana'] },
    ])
    expect(await invites()).toEqual([{ email: 'cy@example.com', role: 'reader', hasAccount: true }])
  })

  it('shows an invite only to an account that has confirmed the address', async () => {
    await addPerson(db, ana, household, 'cy@example.com', 'editor')
    const cy = await addUser(db, 'cy')
    await db.prepare(`update "user" set "emailVerified" = 0 where "id" = ?`).bind(cy).run()

    expect(await listReceivedInvites(db, cy)).toEqual([])
    expect(await status(joinCollection(db, cy, household))).toBe(404)
    expect(await addPerson(db, ana, household, 'cy@example.com', 'editor')).toMatchObject({ hasAccount: false })

    await db.prepare(`update "user" set "emailVerified" = 1 where "id" = ?`).bind(cy).run()
    expect(await listReceivedInvites(db, cy)).toHaveLength(1)
  })

  it('makes one invite naming every editor who invited the address, offering the role last offered', async () => {
    await addMember(db, household, ben, 'editor')
    await addPerson(db, ana, household, 'cy@example.com', 'reader')
    await addPerson(db, ben, household, 'cy@example.com', 'editor')
    await addPerson(db, ana, household, 'cy@example.com', 'editor')
    expect(await invites()).toEqual([{ email: 'cy@example.com', role: 'editor', hasAccount: false }])
    const cy = await addUser(db, 'cy')
    expect((await listReceivedInvites(db, cy))[0]!.invitedBy).toEqual(['ana', 'ben'])
  })

  it('tells nothing else about the collection to someone invited until they join', async () => {
    await resolveRoomAccess(db, ana, 'document_a', household)
    await addPerson(db, ana, household, 'ben@example.com', 'editor')
    expect(await resolveRoomAccess(db, ben, 'document_a', null)).toBeNull()
    expect(await resolveRoomAccess(db, ben, listRoomOf(household), null)).toBeNull()
    expect(await status(listMembers(db, ben, household))).toBe(404)
    expect((await listCollections(db, ben)).map((collection) => collection.name)).toEqual(['Private'])
  })

  it('lets any editor withdraw an invite, which the person then no longer sees', async () => {
    await addMember(db, household, ben, 'editor')
    await addPerson(db, ana, household, 'cy@example.com', 'editor')
    await cancelInvite(db, ben, household, 'Cy@example.com')
    const cy = await addUser(db, 'cy')
    expect(await listReceivedInvites(db, cy)).toEqual([])
    expect(await status(joinCollection(db, cy, household))).toBe(404)
  })

  it('lets any editor invite people, and no reader or outsider', async () => {
    await addMember(db, household, ben, 'editor')
    await addPerson(db, ben, household, 'dee@example.com', 'editor')
    const cy = await addUser(db, 'cy')
    await addMember(db, household, cy, 'reader')
    expect(await status(addPerson(db, cy, household, 'eve@example.com', 'reader'))).toBe(403)
    expect(await status(cancelInvite(db, cy, household, 'dee@example.com'))).toBe(403)
    const eve = await addUser(db, 'eve')
    expect(await status(addPerson(db, eve, household, 'eve@example.com', 'editor'))).toBe(404)
  })

  it('refuses a member, a bad address and any role but editor and reader', async () => {
    await addMember(db, household, ben, 'editor')
    expect(await status(addPerson(db, ana, household, 'Ben@example.com', 'reader'))).toBe(400)
    expect(await roleOf(ben)).toBe('editor')
    expect(await status(addPerson(db, ana, household, 'not an address', 'editor'))).toBe(400)
    expect(await status(addPerson(db, ana, household, 'cy@example.com', 'admin'))).toBe(400)
    expect(await status(addPerson(db, ana, household, 'cy@example.com', 'owner'))).toBe(400)
    expect(await invites()).toEqual([])
  })

  it('never opens a personal collection to anyone else', async () => {
    const personal = (await listCollections(db, ana)).find((collection) => collection.personal)!
    expect(await status(addPerson(db, ana, personal.id, 'ben@example.com', 'reader'))).toBe(403)
    expect(await status(removeMember(db, ana, personal.id, ana))).toBe(403)
  })
})

describe('answering an invite', () => {
  it('joins with the role offered, and the invite goes', async () => {
    await addPerson(db, ana, household, 'ben@example.com', 'reader')
    await joinCollection(db, ben, household)
    expect(await roleOf(ben)).toBe('reader')
    expect(await listReceivedInvites(db, ben)).toEqual([])
    expect(await invites()).toEqual([])
    expect(await resolveRoomAccess(db, ben, listRoomOf(household), null)).toEqual({ collectionId: household, role: 'reader' })
  })

  it('declines, which removes only the invite, and can be invited again', async () => {
    await addPerson(db, ana, household, 'ben@example.com', 'editor')
    await declineInvite(db, ben, household)
    expect(await roleOf(ben)).toBeNull()
    expect(await listReceivedInvites(db, ben)).toEqual([])
    expect(await invites()).toEqual([])
    expect(await status(joinCollection(db, ben, household))).toBe(404)

    await addPerson(db, ana, household, 'ben@example.com', 'reader')
    expect(await listReceivedInvites(db, ben)).toEqual([
      { collectionId: household, name: 'Household', role: 'reader', invitedBy: ['ana'] },
    ])
  })

  it('leaves an invite waiting while neither is done', async () => {
    await addPerson(db, ana, household, 'ben@example.com', 'editor')
    await listCollections(db, ben)
    await listCollections(db, ben)
    expect(await listReceivedInvites(db, ben)).toHaveLength(1)
    expect(await roleOf(ben)).toBeNull()
  })

  it('names nobody on an invite made before inviters were kept, and still joins', async () => {
    await db
      .prepare(`insert into "collection_invite" ("collectionId", "email", "role", "createdAt") values (?, 'ben@example.com', 'editor', 0)`)
      .bind(household)
      .run()
    expect(await listReceivedInvites(db, ben)).toEqual([{ collectionId: household, name: 'Household', role: 'editor', invitedBy: [] }])
    await joinCollection(db, ben, household)
    expect(await roleOf(ben)).toBe('editor')
  })

  it('cannot be done for an invite that is not there', async () => {
    expect(await status(joinCollection(db, ben, household))).toBe(404)
    expect(await status(declineInvite(db, ben, household))).toBe(404)
  })
})

describe('the limit on collections an account edits', () => {
  /** Make `userId` an editor of `count` collections of their own. */
  const editing = async (userId: string, count: number) => {
    for (let index = 0; index < count; index += 1) await createCollection(db, userId, `${userId}${index}`)
  }

  it('refuses joining as an editor past ten, the Private one not counted, and keeps the invite waiting', async () => {
    await listCollections(db, ben)
    await editing(ben, CAPS.editedCollectionsPerAccount)
    await addPerson(db, ana, household, 'ben@example.com', 'editor')
    const refused = await joinCollection(db, ben, household).catch((err: unknown) => err)
    expect(refused).toMatchObject({ status: 403, message: 'You can edit 10 collections. Leave one, or ask to be invited as a reader.' })
    expect(await roleOf(ben)).toBeNull()
    expect(await listReceivedInvites(db, ben)).toHaveLength(1)
  })

  it('lets anyone join as a reader, however many they edit or read', async () => {
    await editing(ben, CAPS.editedCollectionsPerAccount)
    await addPerson(db, ana, household, 'ben@example.com', 'reader')
    await joinCollection(db, ben, household)
    expect(await roleOf(ben)).toBe('reader')
  })

  it('refuses making a reader an editor past ten, naming them to the editor doing it', async () => {
    await editing(ben, CAPS.editedCollectionsPerAccount)
    await addMember(db, household, ben, 'reader')
    const refused = await setRole(db, ana, household, ben, 'editor').catch((err: unknown) => err)
    expect(refused).toMatchObject({
      status: 403,
      message: 'ben already edits 10 collections, the most an account can. They can leave one, or stay a reader here.',
    })
    expect(await roleOf(ben)).toBe('reader')
  })

  it('lets an account already editing more than ten keep them all, and add none', async () => {
    // Put in directly, as people were before they were invited.
    for (let index = 0; index < CAPS.editedCollectionsPerAccount + 2; index += 1) {
      await db.prepare(`insert into "collection" ("id", "name", "createdAt", "historyDays") values (?, ?, 0, 365)`).bind(`old${index}`, `old${index}`).run()
      await addMember(db, `old${index}`, ben, 'editor')
    }
    const edited = async () => (await listCollections(db, ben)).filter((each) => each.role === 'editor' && !each.personal).length
    expect(await edited()).toBe(12)

    await addPerson(db, ana, household, 'ben@example.com', 'editor')
    expect(await status(joinCollection(db, ben, household))).toBe(403)
    expect(await status(createCollection(db, ben, 'new'))).toBe(403)
    await setRole(db, ben, 'old0', ben, 'editor')
    expect(await edited()).toBe(12)
  })

  it('lets only one of two joins at once pass the limit', async () => {
    await editing(ben, CAPS.editedCollectionsPerAccount - 1)
    const other = (await createCollection(db, ana, 'Garden')).id
    await addPerson(db, ana, household, 'ben@example.com', 'editor')
    await addPerson(db, ana, other, 'ben@example.com', 'editor')
    const outcomes = await Promise.allSettled([joinCollection(db, ben, household), joinCollection(db, ben, other)])
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected'])
  })

  it('lets only one of two promotions at once pass the limit', async () => {
    await editing(ben, CAPS.editedCollectionsPerAccount - 1)
    const other = (await createCollection(db, ana, 'Garden')).id
    await addMember(db, household, ben, 'reader')
    await addMember(db, other, ben, 'reader')
    const outcomes = await Promise.allSettled([setRole(db, ana, household, ben, 'editor'), setRole(db, ana, other, ben, 'editor')])
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected'])
  })
})

describe('the member list', () => {
  it('is visible to every member and to nobody else', async () => {
    await addMember(db, household, ben, 'reader')
    const { members } = await listMembers(db, ben, household)
    expect(members.map((member) => [member.userId, member.role])).toEqual([
      ['ana', 'editor'],
      ['ben', 'reader'],
    ])
    expect(await status(listMembers(db, await addUser(db, 'cy'), household))).toBe(404)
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
    expect(refused).toMatchObject({ status: 400, message: expect.stringMatching(/Leave it, or make another member an editor/) })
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
    await resolveRoomAccess(db, ana, 'document_a', household)
  })

  it('lets any editor remove anyone, another editor included, who then loses every room', async () => {
    const cy = await addUser(db, 'cy')
    await addMember(db, household, cy, 'reader')
    expect(await removeMember(db, ben, household, cy)).toBe('removed')
    expect(await removeMember(db, ben, household, ana)).toBe('removed')
    expect(await roleOf(ana)).toBeNull()
    expect(await resolveRoomAccess(db, ana, 'document_a', null)).toBeNull()
    expect(await resolveRoomAccess(db, ana, listRoomOf(household), null)).toBeNull()
  })

  it('lets anyone leave, and no reader remove another member', async () => {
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

describe('invite email', () => {
  it('escapes names typed by users in the HTML body', () => {
    const mail = inviteEmail('<b>Ana</b>', 'R&D "plans"', 'editor', 'https://app.example.com', true)
    expect(mail.html).toContain('&lt;b&gt;Ana&lt;/b&gt; invited you to edit “R&amp;D &quot;plans&quot;”')
    expect(mail.html).not.toContain('<b>Ana</b>')
    expect(mail.text).toContain('<b>Ana</b> invited you to edit “R&D "plans"”')
  })

  it('says the person is invited, with the role, and where to join', () => {
    const member = inviteEmail('Ana', 'Household', 'reader', 'https://app.example.com', true)
    expect(member.subject).toBe('Ana invited you to read “Household” on Mind Meld')
    expect(member.text).toContain('The invite waits in your list of collections in Mind Meld. Open it there to join or decline.')
    expect(member.text).toContain('Open Mind Meld')
    const newcomer = inviteEmail('Ana', 'Household', 'editor', 'https://app.example.com', false)
    expect(newcomer.text).toContain('Create a Mind Meld account with this email address. The invite then waits in your list of collections')
    expect(newcomer.text).toContain('Create an account')
  })
})
