import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { localCollection, onlineCollection, type CollectionChannel } from './collection-channel'
import { listFolders, listedDocuments } from './collection-list'
import { makeContents } from './contents'
import { NeedsAccepting, OperationError } from './operations'
import { kindOf, letGo, MIXED, movingOut, takeIn, type Online, type OnlineChange } from './online'

/** An online side that records what it is sent, and answers each change as done. */
function recording() {
  const sent: { collection: string; changes: unknown[]; confirm?: boolean; whatIf?: true }[] = []
  const reach: Online = {
    change: async (collection, changes, accepting) => {
      sent.push({ collection, changes, ...(accepting.confirm ? { confirm: true } : {}) })
      return changes.map((change, at) => ({ change: at, op: (change as OnlineChange).op }) as never)
    },
    whatIf: async (collection, changes) => {
      sent.push({ collection, changes, whatIf: true })
      return { would: 'go_through', created: [] }
    },
    read: async (collection, read) => ({ collection, ...read }) as never,
    collections: async () => ({ collections: [], invites: [] }),
    make: async (name) => ({ id: 'c9', name, role: 'editor', personal: false, order: null }),
  }
  return { reach, sent }
}

const refusalOf = async (made: Promise<unknown>) => {
  const err = await made.then(() => null, (thrown: unknown) => thrown)
  if (!(err instanceof OperationError)) throw new Error(`expected a refusal, got ${String(err)}`)
  return err.reason
}

describe("a collection's channel, with its two kinds of change", () => {
  it('refuses a list that mixes them before anything is made, saying to send two', async () => {
    const { reach, sent } = recording()
    const list = new Y.Doc()
    const channel = localCollection(list, { online: { reach, collection: 'c1' } }) as CollectionChannel
    const mixed = [{ op: 'add_folder', title: 'Bills' }, { op: 'rename_collection', name: 'Home', was: 'House' }] as unknown as OnlineChange[]
    expect(await refusalOf(channel.change(mixed))).toBe(MIXED)
    expect(await channel.whatIf(mixed)).toEqual({ would: 'refuse', message: MIXED, reason: MIXED })
    expect(listFolders(list)).toEqual([])
    expect(sent).toEqual([])
  })

  it('sends an online list where it is carried out, for its collection, as it was given', async () => {
    const { reach, sent } = recording()
    const channel = localCollection(new Y.Doc(), { role: 'reader', online: { reach, collection: 'c1' } })
    // Whether a reader may, the online side decides: a reader leaves a collection, and reads its members.
    expect(await channel.change([{ op: 'remove_member', member: 'u1' }])).toEqual([{ change: 0, op: 'remove_member' }])
    expect(await channel.change([{ op: 'delete_collection' }], { confirm: true })).toEqual([{ change: 0, op: 'delete_collection' }])
    expect(await channel.whatIf([{ op: 'join' }])).toEqual({ would: 'go_through', created: [] })
    expect(sent).toEqual([
      { collection: 'c1', changes: [{ op: 'remove_member', member: 'u1' }] },
      { collection: 'c1', changes: [{ op: 'delete_collection' }], confirm: true },
      { collection: 'c1', changes: [{ op: 'join' }], whatIf: true },
    ])
    expect(await channel.read({ of: 'members' })).toEqual({ collection: 'c1', of: 'members' })
  })

  it('passes on what is to be accepted, and a refusal, as the online side gives them', async () => {
    const { reach } = recording()
    const held = new NeedsAccepting([{ change: 0, op: 'delete_collection', of: { kind: 'collection', id: 'c1', name: 'Household' }, documents: 2 }])
    const channel = onlineCollection({ ...reach, change: async () => Promise.reject(held), whatIf: async () => Promise.reject(new OperationError('nope')) }, 'c1')
    await expect(channel.change([{ op: 'delete_collection' }])).rejects.toBe(held)
    expect(held.reason).toBe('deleting the collection “Household”: 2 documents deleted with it for all its members, for good')
    expect(await channel.whatIf([{ op: 'delete_collection' }])).toEqual({ would: 'refuse', message: 'nope', reason: 'nope' })
  })

  it('refuses a kind that is not offered where it is built', async () => {
    const { reach } = recording()
    expect(await refusalOf(localCollection(new Y.Doc()).change([{ op: 'rename_collection', name: 'Home', was: 'House' }]))).toBe('Changing a collection online is not offered here.')
    expect(await refusalOf(localCollection(new Y.Doc()).read({ of: 'members' }))).toBe('Changing a collection online is not offered here.')
    expect(await refusalOf(onlineCollection(reach, 'c1').change([{ op: 'add_folder', title: 'Bills' }]))).toBe('Changing a collection’s contents is not offered here.')
  })

  it('tells the kinds apart by their operations', () => {
    expect(kindOf([{ op: 'add_document' }, { op: 'rename' }])).toBe('contents')
    expect(kindOf([{ op: 'invite' }, { op: 'discard_history' }])).toBe('online')
    expect(kindOf([{ op: 'invite' }, { op: 'add_document' }])).toBe('mixed')
  })
})

describe('what a move to another collection does to the two lists', () => {
  it('lists a folder with what is under it in the list it goes to, and unlists it from the one it left', () => {
    const from = new Y.Doc()
    const [home, , rent, water] = makeContents(from, [
      { op: 'add_folder', title: 'Home', as: 'home' },
      { op: 'add_folder', title: 'Bills', in: '@home', as: 'bills' },
      { op: 'add_document', title: 'Rent', in: '@home' },
      { op: 'add_document', title: 'Water', in: '@bills' },
      { op: 'add_document', title: 'Stays' },
    ])
    const moving = movingOut(from, { folder: home!.id })
    const to = new Y.Doc()
    const arrived = takeIn(to, moving)
    expect(arrived.map((listed) => listed.id).sort()).toEqual([rent!.id, water!.id].sort())
    const folders = listFolders(to)
    expect(folders.map((folder) => folder.title).sort()).toEqual(['Bills', 'Home'])
    const placed = Object.fromEntries(arrived.map((listed) => [listed.title, folders.find((folder) => folder.id === listed.folder)?.title]))
    expect(placed).toEqual({ Rent: 'Home', Water: 'Bills' })
    letGo(from, { folders: moving.folders.map((folder) => folder.id), documents: moving.documents.map((listed) => listed.id) })
    expect(listedDocuments(from).map((listed) => listed.title)).toEqual(['Stays'])
    expect(listFolders(from)).toEqual([])
  })

  it('refuses what the list it leaves does not hold', () => {
    expect(() => movingOut(new Y.Doc(), { document: 'd1' })).toThrow('There is no document d1 in this collection.')
    expect(() => movingOut(new Y.Doc(), { folder: 'f1' })).toThrow('There is no folder f1 in this collection.')
  })

  it.todo('decides what moving a thing with a part in conflict to another collection does')
})
