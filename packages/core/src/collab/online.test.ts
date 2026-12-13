import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { localCollection, onlineCollection, type CollectionChannel } from './collection-channel'
import { createFolder, getListed, listDocument, listFolders, listedDocuments, updateListed } from './collection-list'
import { conflictsMap } from './conflict-entries'
import { carryConflicts, CONTENTS_PLACES } from './contents-conflicts'
import { contentsWhatIf, makeContents, readConflicts, readDocument, readDocuments, readFolders } from './contents'
import { addPlaceConflict } from './place-conflicts'
import { NeedsAccepting, OperationError } from './operations'
import { arriving, copyingOut, kindOf, letGo, MIXED, movingOut, takeIn, type Moving, type Online, type OnlineChange } from './online'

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

})

describe('what a move to another collection does with what is in conflict', () => {
  const conflict = (list: Y.Doc, map: string, id: string, key: string, ...candidates: [unknown, string][]) =>
    addPlaceConflict(list, { map, id, key }, candidates.map(([value, by]) => ({ value, by })), CONTENTS_PLACES)
  /** Move as the server does: what is moved read from the list it leaves, its conflicts kept where it goes before it is listed there, then let go of. */
  const move = (from: Y.Doc, to: Y.Doc, which: { document: string } | { folder: string }) => {
    const moving = movingOut(from, which)
    const { folders, conflicts } = arriving(moving)
    carryConflicts(to, conflicts)
    const arrived = takeIn(to, moving, folders)
    letGo(from, { folders: moving.folders.map((folder) => folder.id), documents: moving.documents.map((listed) => listed.id) })
    return { moving, arrived, folders }
  }
  const without = <T extends object>(thing: T | null, ...keys: string[]) => Object.fromEntries(Object.entries(thing ?? {}).filter(([key]) => !keys.includes(key)))

  it('takes a document’s title and icon in conflict where it goes, each candidate with its writer and the value stored beneath, and leaves none where it was', () => {
    const from = new Y.Doc()
    const plan = listDocument(from, 'document', 'Plan', 'ana')
    updateListed(from, plan.id, { title: 'Plan B', icon: '🅱️' })
    conflict(from, 'documents', plan.id, 'title', ['Plan A', 'u-ana'], ['Plan B', 'u-ben'])
    conflict(from, 'documents', plan.id, 'icon', ['🅰️', 'u-ana'])
    const read = readDocument(from, plan.id)
    const conflicts = readConflicts(from)
    expect(read).toMatchObject({ unsettled: ['title', 'icon'] })
    expect(read).not.toHaveProperty('title')

    const to = new Y.Doc()
    move(from, to, { document: plan.id })
    expect(readConflicts(to)).toEqual(conflicts)
    expect(conflicts.flatMap((each) => each.candidates)).toContainEqual({ value: '🅱️', by: 'unknown' })
    expect(without(readDocument(to, plan.id), 'order')).toEqual(without(read, 'order'))
    expect([getListed(to, plan.id)!.title, getListed(to, plan.id)!.icon]).toEqual(['Plan B', '🅱️'])
    expect(readConflicts(from)).toEqual([])
    expect(conflictsMap(from).size).toBe(0)
  })

  it('gives what moves a place where it goes, which settles where it sat: it is not unsettled there, and no conflict over it is kept in either list', () => {
    const from = new Y.Doc()
    const work = createFolder(from, 'Work')
    const plan = listDocument(from, 'document', 'Plan', 'ana', work.id)
    const trips = createFolder(from, 'Trips')
    conflict(from, 'documents', plan.id, 'folder', [null, 'u-ana'])
    conflict(from, 'documents', plan.id, 'order', ['a5', 'u-ana'])
    conflict(from, 'folders', trips.id, 'parent', [work.id, 'u-ben'])
    expect(readDocument(from, plan.id)!.unsettled).toEqual(['folder', 'order'])

    const to = new Y.Doc()
    move(from, to, { document: plan.id })
    move(from, to, { folder: trips.id })
    expect(readDocument(to, plan.id)).not.toHaveProperty('unsettled')
    expect(readDocument(to, plan.id)!.folder).toBeNull()
    expect(readFolders(to).map((each) => [each.title, each.parent, each.unsettled])).toEqual([['Trips', null, undefined]])
    expect(conflictsMap(to).size).toBe(0)
    expect(conflictsMap(from).size).toBe(0)
  })

  it('takes every conflict under a folder with it: names, titles, icons, and where each thing sits among what came with it', () => {
    const from = new Y.Doc()
    createFolder(from, 'Stays')
    const home = createFolder(from, 'Home')
    const inner = createFolder(from, 'Inner', home.id)
    const bills = createFolder(from, 'Bills', home.id)
    const rent = listDocument(from, 'document', 'Rent', 'ana', home.id)
    const water = listDocument(from, 'document', 'Water', 'ana', bills.id)
    conflict(from, 'folders', home.id, 'title', ['House', 'u-ana'])
    conflict(from, 'folders', bills.id, 'title', ['Payments', 'u-ben'])
    conflict(from, 'folders', bills.id, 'parent', [inner.id, 'u-ben'])
    conflict(from, 'documents', rent.id, 'icon', ['🏠', 'u-ana'])
    conflict(from, 'documents', water.id, 'title', ['Water bill', 'u-ben'])
    conflict(from, 'documents', water.id, 'folder', [home.id, 'u-ana'], [inner.id, 'u-ben'])
    conflict(from, 'documents', water.id, 'order', ['a9', 'u-ana'])

    const to = new Y.Doc()
    const { folders } = move(from, to, { folder: home.id })
    const [home2, inner2, bills2] = [folders.get(home.id)!, folders.get(inner.id)!, folders.get(bills.id)!]
    const of = (map: string, id: string, key: string) => readConflicts(to).find((each) => each.map === map && each.id === id && each.key === key)?.candidates
    expect(of('folders', home2, 'title')).toEqual([{ value: 'House', by: 'u-ana' }, { value: 'Home', by: 'unknown' }])
    expect(of('folders', bills2, 'title')).toEqual([{ value: 'Payments', by: 'u-ben' }, { value: 'Bills', by: 'unknown' }])
    expect(of('folders', bills2, 'parent')).toEqual([{ value: inner2, by: 'u-ben' }, { value: home2, by: 'unknown' }])
    expect(of('documents', rent.id, 'icon')).toEqual([{ value: '🏠', by: 'u-ana' }, { value: '🗂️', by: 'unknown' }])
    expect(of('documents', water.id, 'title')).toEqual([{ value: 'Water bill', by: 'u-ben' }, { value: 'Water', by: 'unknown' }])
    expect(of('documents', water.id, 'folder')).toEqual([{ value: home2, by: 'u-ana' }, { value: inner2, by: 'u-ben' }, { value: bills2, by: 'unknown' }])
    expect(of('documents', water.id, 'order')).toEqual([{ value: 'a9', by: 'u-ana' }, { value: getListed(to, water.id)!.order, by: 'unknown' }])
    expect(readFolders(to).map((each) => [each.id, each.unsettled])).toEqual(expect.arrayContaining([[home2, ['title']], [bills2, ['title', 'parent', 'order']]]))
    expect(readDocuments(to).map((each) => [each.id, each.unsettled])).toEqual(expect.arrayContaining([[rent.id, ['icon']], [water.id, ['title', 'folder', 'order']]]))
    expect(conflictsMap(from).size).toBe(0)
    expect(readFolders(from).map((each) => each.title)).toEqual(['Stays'])
  })

  it('keeps the conflicts once where the same move is listed again, as when it is tried again after failing part-way', () => {
    const from = new Y.Doc()
    const plan = listDocument(from, 'document', 'Plan', 'ana')
    conflict(from, 'documents', plan.id, 'title', ['Plan A', 'u-ana'])
    const to = new Y.Doc()
    const moving: Moving = movingOut(from, { document: plan.id })
    for (let time = 0; time < 2; time += 1) {
      const { folders, conflicts } = arriving(moving)
      carryConflicts(to, conflicts)
      takeIn(to, moving, folders)
    }
    expect(conflictsMap(to).size).toBe(1)
    expect(readConflicts(to)).toEqual(readConflicts(from))
  })
})

describe('an operation on what a folder holds, while it is unsettled whether something is inside it', () => {
  const conflict = (list: Y.Doc, map: string, id: string, key: string, ...candidates: [unknown, string][]) =>
    addPlaceConflict(list, { map, id, key }, candidates.map(([value, by]) => ({ value, by })), CONTENTS_PLACES)
  const refused = (made: () => unknown) => {
    try {
      made()
    } catch (err) {
      if (err instanceof OperationError) return err.reason
      throw err
    }
    throw new Error('expected a refusal')
  }
  /** Work and Travel at the top, Notes stored in Work. */
  function filed() {
    const list = new Y.Doc()
    const work = createFolder(list, 'Work')
    const travel = createFolder(list, 'Travel')
    const notes = listDocument(list, 'document', 'Notes', 'ana', work.id)
    return { list, work, travel, notes }
  }
  const NOTES_IN_WORK = (verb: string) => `“Notes” is in conflict over whether it is in “Work”. Settle where it sits, then ${verb} the folder.`

  it('refuses a move, a copy and a delete of a folder while a thing stored in it has a candidate outside it, writing nothing', () => {
    const { list, work, travel, notes } = filed()
    conflict(list, 'documents', notes.id, 'folder', [travel.id, 'u-ben'])
    const before = Y.encodeStateAsUpdate(list)
    expect(refused(() => movingOut(list, { folder: work.id }))).toBe(NOTES_IN_WORK('move'))
    expect(refused(() => copyingOut(list, work.id))).toBe(NOTES_IN_WORK('copy'))
    expect(refused(() => makeContents(list, [{ op: 'delete_folder', folder: work.id }]))).toBe(NOTES_IN_WORK('delete'))
    expect(contentsWhatIf(list, [{ op: 'delete_folder', folder: work.id }])).toMatchObject({ would: 'refuse', reason: NOTES_IN_WORK('delete') })
    expect(Y.encodeStateAsUpdate(list)).toEqual(before)
  })

  it('refuses the same where a thing stored outside the folder has a candidate inside it', () => {
    const { list, work, travel, notes } = filed()
    makeContents(list, [{ op: 'move_document', document: notes.id, in: travel.id }])
    conflict(list, 'documents', notes.id, 'folder', [work.id, 'u-ben'])
    expect(refused(() => movingOut(list, { folder: work.id }))).toBe(NOTES_IN_WORK('move'))
    expect(refused(() => makeContents(list, [{ op: 'delete_folder', folder: work.id }]))).toBe(NOTES_IN_WORK('delete'))
    // Travel is as unsettled: Notes may be in it or not.
    expect(refused(() => copyingOut(list, travel.id))).toBe('“Notes” is in conflict over whether it is in “Travel”. Settle where it sits, then copy the folder.')
  })

  it('refuses the delete before asking to accept what else the list deletes', () => {
    const { list, work, travel, notes } = filed()
    const [other] = makeContents(list, [{ op: 'add_document', title: 'Other' }])
    conflict(list, 'documents', notes.id, 'folder', [travel.id, 'u-ben'])
    const changes = [{ op: 'delete_document', document: other!.id }, { op: 'delete_folder', folder: work.id }]
    expect(refused(() => makeContents(list, changes))).toBe(NOTES_IN_WORK('delete'))
    expect(contentsWhatIf(list, changes)).toMatchObject({ would: 'refuse', reason: NOTES_IN_WORK('delete') })
  })

  it('lets a folder go where every candidate of each thing puts it inside, or every one outside, or only its order is in conflict', () => {
    const list = new Y.Doc()
    const work = createFolder(list, 'Work')
    const inner = createFolder(list, 'Inner', work.id)
    const travel = createFolder(list, 'Travel')
    const notes = listDocument(list, 'document', 'Notes', 'ana', work.id)
    const plan = listDocument(list, 'document', 'Plan', 'ana', travel.id)
    const todo = listDocument(list, 'document', 'Todo', 'ana', work.id)
    conflict(list, 'documents', notes.id, 'folder', [inner.id, 'u-ben'])
    conflict(list, 'documents', notes.id, 'order', ['a9', 'u-ben'])
    conflict(list, 'documents', plan.id, 'folder', [null, 'u-ben'])
    conflict(list, 'documents', todo.id, 'order', ['a9', 'u-ben'])
    conflict(list, 'folders', work.id, 'parent', [travel.id, 'u-ben'])
    expect(movingOut(list, { folder: work.id }).documents.map((listed) => listed.title).sort()).toEqual(['Notes', 'Todo'])
    expect(copyingOut(list, work.id)).toEqual({ folders: [work.id, inner.id], documents: expect.arrayContaining([notes.id, todo.id]) })
    expect(contentsWhatIf(list, [{ op: 'delete_folder', folder: work.id }])).toMatchObject({ would: 'go_through' })
  })

  it('names a folder whose own place leaves it unsettled whether it is inside, not what is in it', () => {
    const list = new Y.Doc()
    const work = createFolder(list, 'Work')
    const projects = createFolder(list, 'Projects', work.id)
    const deep = createFolder(list, 'Deep', projects.id)
    listDocument(list, 'document', 'Notes', 'ana', deep.id)
    conflict(list, 'folders', projects.id, 'parent', [null, 'u-ben'])
    expect(refused(() => movingOut(list, { folder: work.id }))).toBe('“Projects” is in conflict over whether it is in “Work”. Settle where it sits, then move the folder.')
  })

  it('names a thing whose candidates disagree only by way of a folder that is itself unsettled', () => {
    const list = new Y.Doc()
    const work = createFolder(list, 'Work')
    const projects = createFolder(list, 'Projects', work.id)
    const travel = createFolder(list, 'Travel')
    const notes = listDocument(list, 'document', 'Notes', 'ana', work.id)
    conflict(list, 'folders', projects.id, 'parent', [travel.id, 'u-ben'])
    conflict(list, 'documents', notes.id, 'folder', [projects.id, 'u-ben'])
    expect(refused(() => movingOut(list, { folder: work.id }))).toBe('“Projects” and “Notes” are in conflict over whether they are in “Work”. Settle where each sits, then move the folder.')
  })

  it('names three, then how many more, each called "Unsettled" while its title is in conflict, and the folder too', () => {
    const list = new Y.Doc()
    const work = createFolder(list, 'Work')
    const travel = createFolder(list, 'Travel')
    const names = ['A', 'B', 'C', 'D', 'E']
    const listed = names.map((title) => listDocument(list, 'document', title, 'ana', work.id))
    for (const each of listed) conflict(list, 'documents', each.id, 'folder', [travel.id, 'u-ben'])
    expect(refused(() => movingOut(list, { folder: work.id }))).toBe('“A”, “B”, “C” and 2 more are in conflict over whether they are in “Work”. Settle where each sits, then move the folder.')
    conflict(list, 'documents', listed[0]!.id, 'title', ['Z', 'u-ben'])
    conflict(list, 'folders', work.id, 'title', ['Job', 'u-ben'])
    makeContents(list, [{ op: 'move_document', document: listed[3]!.id, in: work.id }, { op: 'move_document', document: listed[4]!.id, in: travel.id }])
    expect(refused(() => movingOut(list, { folder: work.id }))).toBe('“Unsettled”, “B” and “C” are in conflict over whether they are in “Unsettled”. Settle where each sits, then move the folder.')
  })

  it('is settled by moving the thing within the collection, after which the folder moves with what is in it', () => {
    const { list, work, travel, notes } = filed()
    conflict(list, 'documents', notes.id, 'folder', [travel.id, 'u-ben'])
    makeContents(list, [{ op: 'move_document', document: notes.id, in: work.id }])
    expect(movingOut(list, { folder: work.id })).toMatchObject({ documents: [{ id: notes.id }], conflicts: [] })
  })

  it('leaves a document moved alone to another collection free of its own place conflict', () => {
    const { list, travel, notes } = filed()
    conflict(list, 'documents', notes.id, 'folder', [travel.id, 'u-ben'])
    expect(movingOut(list, { document: notes.id }).documents.map((listed) => listed.id)).toEqual([notes.id])
  })
})
