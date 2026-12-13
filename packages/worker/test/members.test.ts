import { beforeEach, describe, expect, it } from 'vitest'
import { deleteAccount } from '../src/account'
import { carryOut, CollectionError, createCollection, listCollections, resolveRoomAccess } from '../src/collections'
import { inviteEmail } from '../src/mailer'
import { CAPS, RATES } from '../src/limits'
import {
  addPerson,
  cancelInvite,
  changingInviteRole,
  declineInvite,
  joinCollection,
  listReceivedInvites,
  listMembers,
  removeMember,
  setRole,
  settingRole,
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

const invites = async (asker = ana) => (await listMembers(db, asker, household)).invites
const idOf = async (email: string) => (await db.prepare(`select "id" from "collection_invite" where "email" = ?`).bind(email).first<{ id: string }>())!.id
const anyId = expect.any(String)

describe('inviting people', () => {
  it('invites an address with a confirmed account, which joins nothing until it accepts', async () => {
    expect(await addPerson(db, ana, household, ' Ben@Example.com ', 'editor')).toBeUndefined()
    expect(await roleOf(ben)).toBeNull()
    expect(await invites()).toEqual([{ id: anyId, email: 'ben@example.com', role: 'editor', invitedBy: ['ana'] }])
    expect(await listReceivedInvites(db, ben)).toEqual([
      { collectionId: household, name: 'Household', role: 'editor', invitedBy: ['ana'] },
    ])
  })

  it('holds an invite for an address with no account, which it sees, still waiting, once it signs up', async () => {
    await addPerson(db, ana, household, 'cy@example.com', 'reader')
    const before = await invites()
    expect(before).toEqual([{ id: anyId, email: 'cy@example.com', role: 'reader', invitedBy: ['ana'] }])

    const cy = await addUser(db, 'cy')
    expect(await roleOf(cy)).toBeNull()
    expect(await listReceivedInvites(db, cy)).toEqual([
      { collectionId: household, name: 'Household', role: 'reader', invitedBy: ['ana'] },
    ])
    expect(await invites()).toEqual(before)
  })

  it('shows an invite only to an account that has confirmed the address', async () => {
    await addPerson(db, ana, household, 'cy@example.com', 'editor')
    const cy = await addUser(db, 'cy')
    await db.prepare(`update "user" set "emailVerified" = 0 where "id" = ?`).bind(cy).run()

    expect(await listReceivedInvites(db, cy)).toEqual([])
    expect(await status(joinCollection(db, cy, household))).toBe(404)
    await addPerson(db, ana, household, 'cy@example.com', 'editor')

    await db.prepare(`update "user" set "emailVerified" = 1 where "id" = ?`).bind(cy).run()
    expect(await listReceivedInvites(db, cy)).toHaveLength(1)
  })

  it('makes one invite naming every editor who invited the address, leaving the role it first offered as it is', async () => {
    await addMember(db, household, ben, 'editor')
    await addPerson(db, ana, household, 'cy@example.com', 'reader')
    await addPerson(db, ben, household, 'cy@example.com', 'editor')
    await addPerson(db, ana, household, 'cy@example.com', 'editor')
    expect(await invites()).toEqual([{ id: anyId, email: 'cy@example.com', role: 'reader', invitedBy: ['ana', 'ben'] }])
    const cy = await addUser(db, 'cy')
    expect((await listReceivedInvites(db, cy))[0]!.invitedBy).toEqual(['ana', 'ben'])
  })

  it('answers inviting a member, oneself included, as any invite, changing nothing and counting it against the day’s invites', async () => {
    await addMember(db, household, ben, 'editor')
    const before = await listMembers(db, ana, household)
    for (const address of ['Ben@example.com', 'ben@example.com', 'ana@example.com']) {
      expect(await addPerson(db, ana, household, address, 'reader')).toBeUndefined()
    }
    expect(await listMembers(db, ana, household)).toEqual(before)
    expect(await roleOf(ben)).toBe('editor')
    expect(await listReceivedInvites(db, ben)).toEqual([])
    for (let index = 3; index < RATES.invite.max; index += 1) await addPerson(db, ana, household, `guest${index}@example.com`, 'reader')
    expect(await status(addPerson(db, ana, household, 'ben@example.com', 'reader'))).toBe(429)
  })

  it('lets any editor withdraw an invite by its id without being shown its address, and no reader', async () => {
    await addMember(db, household, ben, 'editor')
    const dee = await addUser(db, 'dee')
    await addMember(db, household, dee, 'reader')
    await addPerson(db, ana, household, 'cy@example.com', 'editor')
    const [seen] = await invites(ben)
    expect(seen).toEqual({ id: anyId, role: 'editor', invitedBy: ['ana'] })
    expect(await status(cancelInvite(db, dee, household, seen!.id))).toBe(403)
    expect(await cancelInvite(db, ben, household, seen!.id)).toBe('cy@example.com')
    const cy = await addUser(db, 'cy')
    expect(await listReceivedInvites(db, cy)).toEqual([])
    expect(await status(joinCollection(db, cy, household))).toBe(404)
  })

  it('lets any editor change the role an invite offers by its id, and no reader', async () => {
    await addMember(db, household, ben, 'editor')
    const dee = await addUser(db, 'dee')
    await addMember(db, household, dee, 'reader')
    await addPerson(db, ana, household, 'cy@example.com', 'reader')
    const id = await idOf('cy@example.com')
    expect(await status(changingInviteRole(db, dee, household, id, 'editor', 'reader'))).toBe(403)
    expect(await status(changingInviteRole(db, ben, household, id, 'owner', 'reader'))).toBe(400)
    await carryOut(db, [await changingInviteRole(db, ben, household, id, 'editor', 'reader')])
    expect(await invites(ben)).toEqual([{ id, role: 'editor', invitedBy: ['ana'] }])
    const cy = await addUser(db, 'cy')
    expect(await listReceivedInvites(db, cy)).toEqual([{ collectionId: household, name: 'Household', role: 'editor', invitedBy: ['ana'] }])
  })

  it('answers an invite id of another collection, or of one gone, as no such invite', async () => {
    const work = (await createCollection(db, ana, 'Work')).id
    await addPerson(db, ana, work, 'cy@example.com', 'reader')
    await addPerson(db, ana, household, 'dee@example.com', 'reader')
    const elsewhere = await idOf('cy@example.com')
    const gone = await idOf('dee@example.com')
    await cancelInvite(db, ana, household, gone)
    for (const id of [elsewhere, gone, 'nothing', 7]) {
      for (const attempt of [cancelInvite(db, ana, household, id), changingInviteRole(db, ana, household, id, 'editor', 'reader')]) {
        expect(await attempt.catch((err: unknown) => err)).toMatchObject({ status: 404, message: 'No such invite.' })
      }
    }
    expect((await listMembers(db, ana, work)).invites).toHaveLength(1)
  })

  it('shows each member their own address and no one else’s', async () => {
    await addMember(db, household, ben, 'reader')
    expect((await listMembers(db, ana, household)).members).toEqual([
      { userId: ana, name: 'ana', email: 'ana@example.com', image: null, role: 'editor' },
      { userId: ben, name: 'ben', image: null, role: 'reader' },
    ])
    expect((await listMembers(db, ben, household)).members).toEqual([
      { userId: ana, name: 'ana', image: null, role: 'editor' },
      { userId: ben, name: 'ben', email: 'ben@example.com', image: null, role: 'reader' },
    ])
  })

  it('shows an invite’s address only to the members who invited it, and its inviters’ names to every member', async () => {
    await addMember(db, household, ben, 'editor')
    const cal = await addUser(db, 'cal')
    await addMember(db, household, cal, 'reader')
    await addPerson(db, ana, household, 'dee@example.com', 'reader')
    await addPerson(db, ben, household, 'dee@example.com', 'reader')
    await addPerson(db, ana, household, 'eve@example.com', 'editor')
    const dee = await idOf('dee@example.com')
    const eve = await idOf('eve@example.com')
    const byId = <T extends { id: string }>(listed: T[]) => [...listed].sort((one, other) => one.id.localeCompare(other.id))
    expect(byId(await invites(ana))).toEqual(byId([
      { id: dee, email: 'dee@example.com', role: 'reader', invitedBy: ['ana', 'ben'] },
      { id: eve, email: 'eve@example.com', role: 'editor', invitedBy: ['ana'] },
    ]))
    expect(byId(await invites(ben))).toEqual(byId([
      { id: dee, email: 'dee@example.com', role: 'reader', invitedBy: ['ana', 'ben'] },
      { id: eve, role: 'editor', invitedBy: ['ana'] },
    ]))
    expect(byId(await invites(cal))).toEqual(byId([
      { id: dee, role: 'reader', invitedBy: ['ana', 'ben'] },
      { id: eve, role: 'editor', invitedBy: ['ana'] },
    ]))
  })

  it('stops naming an inviter who left the collection or whose account went, and keeps the invite', async () => {
    await addMember(db, household, ben, 'editor')
    const cal = await addUser(db, 'cal')
    await addMember(db, household, cal, 'editor')
    await addPerson(db, ana, household, 'dee@example.com', 'reader')
    await addPerson(db, ben, household, 'dee@example.com', 'reader')
    const id = await idOf('dee@example.com')

    await removeMember(db, ben, household, ben)
    expect(await invites(cal)).toEqual([{ id, role: 'reader', invitedBy: ['ana'] }])
    await deleteAccount(db, { id: ana, email: 'ana@example.com' }, 'ana@example.com')
    expect(await invites(cal)).toEqual([{ id, role: 'reader', invitedBy: [] }])
  })

  it('tells nothing else about the collection to someone invited until they join', async () => {
    await resolveRoomAccess(db, ana, 'document_a', household)
    await addPerson(db, ana, household, 'ben@example.com', 'editor')
    expect(await resolveRoomAccess(db, ben, 'document_a', null)).toBeNull()
    expect(await resolveRoomAccess(db, ben, listRoomOf(household), null)).toBeNull()
    expect(await status(listMembers(db, ben, household))).toBe(404)
    expect((await listCollections(db, ben)).map((collection) => collection.name)).toEqual(['Private'])
  })

  it('lets any editor invite people, and no reader or outsider', async () => {
    await addMember(db, household, ben, 'editor')
    await addPerson(db, ben, household, 'dee@example.com', 'editor')
    const cy = await addUser(db, 'cy')
    await addMember(db, household, cy, 'reader')
    expect(await status(addPerson(db, cy, household, 'eve@example.com', 'reader'))).toBe(403)
    expect(await status(cancelInvite(db, cy, household, await idOf('dee@example.com')))).toBe(403)
    const eve = await addUser(db, 'eve')
    expect(await status(addPerson(db, eve, household, 'eve@example.com', 'editor'))).toBe(404)
  })

  it('refuses a bad address and any role but editor and reader', async () => {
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

  it('names nobody on an invite whose inviter’s account is gone, shows its address to no member, and still joins', async () => {
    await db
      .prepare(`insert into "collection_invite" ("id", "collectionId", "email", "role", "createdAt") values ('old', ?, 'ben@example.com', 'editor', 0)`)
      .bind(household)
      .run()
    expect(await invites()).toEqual([{ id: 'old', role: 'editor', invitedBy: [] }])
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
    const refused = await setRole(db, ana, household, ben, 'editor', 'reader').catch((err: unknown) => err)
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
    await setRole(db, ben, 'old0', ben, 'editor', 'editor')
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
    const outcomes = await Promise.allSettled([setRole(db, ana, household, ben, 'editor', 'reader'), setRole(db, ana, other, ben, 'editor', 'reader')])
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
    await setRole(db, ben, household, ana, 'reader', 'editor')
    expect(await roleOf(ana)).toBe('reader')
    await setRole(db, ben, household, ana, 'editor', 'reader')
    expect(await roleOf(ana)).toBe('editor')
  })

  it('is refused to readers', async () => {
    const cy = await addUser(db, 'cy')
    await addMember(db, household, cy, 'reader')
    expect(await status(setRole(db, cy, household, cy, 'editor', 'reader'))).toBe(403)
    expect(await status(setRole(db, cy, household, ben, 'reader', 'editor'))).toBe(403)
  })

  it('refuses the role owner as it refuses any unknown role', async () => {
    expect(await status(setRole(db, ana, household, ben, 'owner', 'editor'))).toBe(400)
    expect(await roleOf(ben)).toBe('editor')
  })

  it('will not let the last editor make themselves a reader, and says what to do instead', async () => {
    await setRole(db, ana, household, ben, 'reader', 'editor')
    const refused = await setRole(db, ana, household, ana, 'reader', 'editor').catch((err: unknown) => err)
    expect(refused).toMatchObject({ status: 400, message: expect.stringMatching(/Leave it, or make another member an editor/) })
    expect(await roleOf(ana)).toBe('editor')
  })

  it('refuses a change checked before its member or its invite went as missing, not as made against a value since changed', async () => {
    const cy = await addUser(db, 'cy')
    await addMember(db, household, cy, 'reader')
    await addPerson(db, ana, household, 'dee@example.com', 'reader')
    const id = await idOf('dee@example.com')
    const role = await settingRole(db, ana, household, cy, 'editor', 'reader')
    const offered = await changingInviteRole(db, ana, household, id, 'editor', 'reader')
    await removeMember(db, ana, household, cy)
    await cancelInvite(db, ana, household, id)
    expect(await carryOut(db, [role]).catch((err: unknown) => err)).toMatchObject({ status: 404, message: 'No such member.' })
    expect(await carryOut(db, [offered]).catch((err: unknown) => err)).toMatchObject({ status: 404, message: 'No such invite.' })
  })

  it('keeps an editor when two editors make each other readers at once', async () => {
    const outcomes = await Promise.allSettled([
      setRole(db, ana, household, ben, 'reader', 'editor'),
      setRole(db, ben, household, ana, 'reader', 'editor'),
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
    await setRole(db, ben, household, ben, 'reader', 'editor')
    expect(await status(removeMember(db, cy, household, ana))).toBe(403)
    expect(await removeMember(db, cy, household, cy)).toBe('removed')
    expect(await roleOf(cy)).toBeNull()
  })

  it('lets an editor leave while another editor stays', async () => {
    expect(await removeMember(db, ana, household, ana)).toBe('removed')
    expect(await roleOf(ben)).toBe('editor')
  })

  it('changes nothing when the last editor leaves, and says so, for the collection to be deleted', async () => {
    await setRole(db, ana, household, ben, 'reader', 'editor')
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
