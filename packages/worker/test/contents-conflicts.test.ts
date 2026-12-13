import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { createFolder, deleteFolder, deleteListed, listDocument, listFolders, listTemplates, listedDocuments, moveFolder, moveListed, renameFolder, saveTemplate, updateListed } from '@mind-meld/core/collab/collection-list'
import { contentsConflicts, CONTENTS_PLACES, type ContentsConflict } from '@mind-meld/core/collab/contents-conflicts'
import { makeContents, readCustomBlocks, readDocument } from '@mind-meld/core/collab/contents'
import { conflictsMap } from '@mind-meld/core/collab/conflict-entries'
import { listCustomBlocks, saveBlock, saveOver, type CustomBlock } from '@mind-meld/core/collab/custom-blocks'
import { addConflicts } from '../src/conflicts'
import { ConflictGuard } from '../src/conflict-guard'
import { History } from '../src/history'
import type { Loss } from '../src/history-lost'
import { memoryStorage } from './history-storage'

/**
 * A collection's list as its room runs it: the same history and guard as a
 * document's room, keeping the conflicts of the contents. Copies send their
 * changes under their writer's id.
 */
async function listRoom() {
  const storage = memoryStorage()
  const server = new Y.Doc()
  const history = new History(storage)
  await history.open(null, 0)
  let writing: string | null = null
  const found: Loss[] = []
  const writerFor = (origin: unknown) => writing ?? (typeof origin === 'string' ? origin : 'unknown')
  const asRoom = (work: () => void) => {
    writing = 'system'
    try {
      work()
    } finally {
      writing = null
    }
  }
  history.watch(server, writerFor, () => 0, (lost) => found.push(...lost))
  const guard = new ConflictGuard(storage)
  await guard.load()
  guard.watch(server, writerFor, (at) => history.writerOf(at), (origin) => writerFor(origin) === 'system')
  const send = async (doc: Y.Doc, by: string) => {
    Y.applyUpdate(server, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(server)), by)
    asRoom(() => addConflicts(server, found.splice(0), (at) => history.writerOf(at), CONTENTS_PLACES))
    asRoom(() => guard.check(server, CONTENTS_PLACES))
    await guard.flush()
  }
  const receive = (doc: Y.Doc) => Y.applyUpdate(doc, Y.encodeStateAsUpdate(server, Y.encodeStateVector(doc)))
  const copy = () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server))
    return doc
  }
  const ana = copy()
  const plan = listDocument(ana, 'document', 'Plan', 'ana')
  const trips = createFolder(ana, 'Trips')
  const work = createFolder(ana, 'Work')
  const notes = listDocument(ana, 'document', 'Notes', 'ana')
  const board = saveBlock(ana, block('Board'))
  const template = saveTemplate(ana, { title: 'Weekly', icon: '📅', base: 'table', structure: '{}' })
  await send(ana, 'ana')
  return { server, ana, ben: copy(), cal: copy(), copy, send, receive, plan, notes, trips, work, board, template, writers: () => guard.writers(server) }
}

type Room = Awaited<ReturnType<typeof listRoom>>

function block(name: string, text = 'Hello'): CustomBlock {
  return { name, blocks: [{ id: 'b1', in: null, block: { kind: 'text' } as CustomBlock['blocks'][number]['block'], text }], slots: [] }
}

/** Ana's and Ben's changes, made apart, sent in the order given, and heard by both. */
async function apart(at: Room, ana: (doc: Y.Doc) => void, ben: (doc: Y.Doc) => void, order: 'ana first' | 'ben first') {
  ana(at.ana)
  ben(at.ben)
  for (const [doc, by] of order === 'ana first' ? ([[at.ana, 'ana'], [at.ben, 'ben']] as const) : ([[at.ben, 'ben'], [at.ana, 'ana']] as const)) await at.send(doc, by)
  at.receive(at.ana)
  at.receive(at.ben)
}

const sorted = (candidates: ContentsConflict['candidates']) => [...candidates].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
const placesOf = (doc: Y.Doc) => contentsConflicts(doc).map(({ map, key }) => `${map}|${key}`).sort()
const conflictAt = (doc: Y.Doc, map: string, key: string) => contentsConflicts(doc).find((each) => each.map === map && each.key === key)

/** Everything the contents read as, conflicts with their candidates in a settled order, so two copies can be compared. */
function view(doc: Y.Doc) {
  return JSON.stringify({
    documents: listedDocuments(doc),
    folders: listFolders(doc),
    templates: listTemplates(doc),
    customBlocks: listCustomBlocks(doc).map(({ by: _by, ...rest }) => rest),
    conflicts: contentsConflicts(doc)
      .map((each) => ({ ...each, candidates: sorted(each.candidates) }))
      .sort((a, b) => `${a.map}|${a.id}|${a.key}`.localeCompare(`${b.map}|${b.id}|${b.key}`)),
  })
}

function converged(at: Room) {
  expect(view(at.ana)).toBe(view(at.server))
  expect(view(at.ben)).toBe(view(at.server))
}

const ORDERS = ['ana first', 'ben first'] as const

describe('every conflict in a collection’s contents is kept, with each candidate’s writer', () => {
  for (const order of ORDERS) {
    describe(`arriving ${order}`, () => {
      it('keeps a document’s title renamed two ways, and reads it with no title until one is kept', async () => {
        const at = await listRoom()
        await apart(at, (doc) => updateListed(doc, at.plan.id, { title: 'Plan A' }), (doc) => updateListed(doc, at.plan.id, { title: 'Plan B' }), order)
        const conflict = conflictAt(at.server, 'documents', 'title')!
        expect(conflict.id).toBe(at.plan.id)
        expect(sorted(conflict.candidates)).toEqual([{ value: 'Plan A', by: 'ana' }, { value: 'Plan B', by: 'ben' }])
        expect(conflict).not.toHaveProperty('standing')
        expect(readDocument(at.server, at.plan.id)).not.toHaveProperty('title')
        expect(readDocument(at.server, at.plan.id)!.unsettled).toEqual(['title'])
        expect(placesOf(at.server)).toEqual(['documents|title'])
        converged(at)
      })

      it('keeps a document’s icon changed two ways', async () => {
        const at = await listRoom()
        await apart(at, (doc) => updateListed(doc, at.plan.id, { icon: '🍎' }), (doc) => updateListed(doc, at.plan.id, { icon: '🍐' }), order)
        expect(sorted(conflictAt(at.server, 'documents', 'icon')!.candidates)).toEqual([{ value: '🍎', by: 'ana' }, { value: '🍐', by: 'ben' }])
        expect(placesOf(at.server)).toEqual(['documents|icon'])
        converged(at)
      })

      it('keeps a folder’s title renamed two ways', async () => {
        const at = await listRoom()
        await apart(at, (doc) => renameFolder(doc, at.trips.id, 'Travel'), (doc) => renameFolder(doc, at.trips.id, 'Journeys'), order)
        expect(sorted(conflictAt(at.server, 'folders', 'title')!.candidates)).toEqual([{ value: 'Journeys', by: 'ben' }, { value: 'Travel', by: 'ana' }])
        converged(at)
      })

      it('keeps a document moved into two folders, and reads it in neither until one is kept', async () => {
        const at = await listRoom()
        await apart(at, (doc) => moveListed(doc, at.plan.id, 0, at.trips.id), (doc) => moveListed(doc, at.plan.id, 0, at.work.id), order)
        const folder = conflictAt(at.server, 'documents', 'folder')!
        expect(sorted(folder.candidates)).toEqual([{ value: at.trips.id, by: 'ana' }, { value: at.work.id, by: 'ben' }].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))
        expect(readDocument(at.server, at.plan.id)).not.toHaveProperty('folder')
        expect(readDocument(at.server, at.plan.id)!.unsettled).toEqual(['folder', 'order'])
        // Each went first into an empty folder, so both put it at the same place there.
        expect(placesOf(at.server)).toEqual(['documents|folder'])
        converged(at)
      })

      it('keeps a document moved to the top on one device and into a folder on another', async () => {
        const at = await listRoom()
        moveListed(at.ana, at.plan.id, 0, at.trips.id)
        await at.send(at.ana, 'ana')
        at.receive(at.ben)
        await apart(at, (doc) => moveListed(doc, at.plan.id, 0, null), (doc) => moveListed(doc, at.plan.id, 0, at.work.id), order)
        expect(sorted(conflictAt(at.server, 'documents', 'folder')!.candidates).map((each) => each.value).sort()).toEqual([at.work.id, null].sort())
        converged(at)
      })

      it('keeps a folder moved into two folders', async () => {
        const at = await listRoom()
        const inner = createFolder(at.ana, 'Inner')
        await at.send(at.ana, 'ana')
        at.receive(at.ben)
        await apart(at, (doc) => moveFolder(doc, inner.id, at.trips.id, 0), (doc) => moveFolder(doc, inner.id, at.work.id, 0), order)
        expect(conflictAt(at.server, 'folders', 'parent')!.candidates.map((each) => each.value).sort()).toEqual([at.trips.id, at.work.id].sort())
        expect(placesOf(at.server)).toEqual(['folders|parent'])
        converged(at)
      })

      it('keeps a document put in two places among the same folder’s documents, as a document keeps a record’s place', async () => {
        const at = await listRoom()
        await apart(at, (doc) => moveListed(doc, at.plan.id, 0), (doc) => moveListed(doc, at.plan.id, 99), order)
        expect(placesOf(at.server)).toEqual(['documents|order'])
        converged(at)
      })

      it('keeps a custom block saved over two ways, as one conflict on what it holds, its name aside', async () => {
        const at = await listRoom()
        await apart(at, (doc) => saveOver(doc, at.board.id, block('Board', 'From Ana')), (doc) => saveOver(doc, at.board.id, block('Board', 'From Ben')), order)
        const held = conflictAt(at.server, 'blocks', 'block')!
        expect(held.candidates.map((each) => [JSON.parse(String(each.value)).blocks[0].text, each.by]).sort()).toEqual([['From Ana', 'ana'], ['From Ben', 'ben']])
        expect(held.candidates.every((each) => !('name' in JSON.parse(String(each.value))))).toBe(true)
        expect(held).not.toHaveProperty('standing')
        expect(readCustomBlocks(at.server)[0]).not.toHaveProperty('customBlock')
        expect(readCustomBlocks(at.server)[0]).toMatchObject({ name: 'Board', unsettled: ['customBlock'] })
        expect(placesOf(at.server)).toEqual(['blocks|block'])
        converged(at)
      })

      it('keeps a custom block renamed two ways as a conflict on its name, what it holds untouched', async () => {
        const at = await listRoom()
        await apart(at, (doc) => makeContents(doc, [{ op: 'change_custom_block', custom_block: at.board.id, name: 'Kanban' }]), (doc) => makeContents(doc, [{ op: 'change_custom_block', custom_block: at.board.id, name: 'Tasks' }]), order)
        expect(sorted(conflictAt(at.server, 'blocks', 'name')!.candidates)).toEqual([{ value: 'Kanban', by: 'ana' }, { value: 'Tasks', by: 'ben' }])
        expect(placesOf(at.server)).toEqual(['blocks|name'])
        expect(listCustomBlocks(at.server)[0]).toMatchObject({ version: at.board.version, customBlock: { blocks: block('Board').blocks } })
        // Read with no name until one is kept, and still with what it holds.
        expect(readCustomBlocks(at.server)[0]).not.toHaveProperty('name')
        expect(readCustomBlocks(at.server)[0]).toMatchObject({ unsettled: ['name'], customBlock: { blocks: block('Board').blocks } })
        converged(at)
      })

      it('keeps both where one renames a custom block and the other saves it over under the name it had, with no conflict', async () => {
        const at = await listRoom()
        await apart(at, (doc) => makeContents(doc, [{ op: 'change_custom_block', custom_block: at.board.id, name: 'Kanban' }]), (doc) => saveOver(doc, at.board.id, block('Board', 'From Ben')), order)
        expect(contentsConflicts(at.server)).toEqual([])
        expect(listCustomBlocks(at.server)[0]!.customBlock).toEqual(block('Kanban', 'From Ben'))
        converged(at)
      })

      it('keeps a conflict on the name where one renames a custom block held whole under saved and the other saves it over under the name it had', async () => {
        const at = await listRoom()
        const old = at.ana.getMap<Y.Map<unknown>>('blocks').set('old', new Y.Map<unknown>())
        old.set('version', 'v1')
        old.set('order', 'a1')
        old.set('saved', JSON.stringify(block('Board')))
        await at.send(at.ana, 'ana')
        at.receive(at.ben)
        await apart(at, (doc) => makeContents(doc, [{ op: 'change_custom_block', custom_block: 'old', name: 'Kanban' }]), (doc) => saveOver(doc, 'old', block('Board', 'From Ben')), order)
        // Saving it over writes the name it read from inside saved beside what it holds, the place the rename wrote too.
        expect(placesOf(at.server)).toEqual(['blocks|name'])
        expect(sorted(conflictAt(at.server, 'blocks', 'name')!.candidates)).toEqual([{ value: 'Board', by: 'ben' }, { value: 'Kanban', by: 'ana' }])
        expect(listCustomBlocks(at.server).find((each) => each.id === 'old')!.customBlock.blocks[0]!.text).toBe('From Ben')
        converged(at)
      })

      it('keeps a custom template’s title or what it holds written two ways', async () => {
        const at = await listRoom()
        const entry = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('templates').get(at.template.id)!
        await apart(
          at,
          (doc) => doc.transact(() => { entry(doc).set('title', 'Week'); entry(doc).set('structure', '{"a":1}') }),
          (doc) => doc.transact(() => { entry(doc).set('title', 'Sprint'); entry(doc).set('structure', '{"b":1}') }),
          order,
        )
        expect(placesOf(at.server)).toEqual(['templates|structure', 'templates|title'])
        converged(at)
      })

      it('combines what can both stand: two documents renamed, and one document renamed while another moves it', async () => {
        const at = await listRoom()
        await apart(
          at,
          (doc) => { updateListed(doc, at.plan.id, { title: 'Plan A' }); updateListed(doc, at.notes.id, { title: 'Jottings' }) },
          (doc) => { updateListed(doc, at.notes.id, { icon: '📝' }); moveListed(doc, at.plan.id, 0, at.trips.id) },
          order,
        )
        expect(contentsConflicts(at.server)).toEqual([])
        const plan = listedDocuments(at.server).find((each) => each.id === at.plan.id)!
        expect([plan.title, plan.folder]).toEqual(['Plan A', at.trips.id])
        converged(at)
      })

      it('keeps one account’s own renames on two devices, in its Private collection, both under its id', async () => {
        const at = await listRoom()
        updateListed(at.ana, at.plan.id, { title: 'Phone' })
        updateListed(at.ben, at.plan.id, { title: 'Laptop' })
        for (const doc of order === 'ana first' ? [at.ana, at.ben] : [at.ben, at.ana]) await at.send(doc, 'ana')
        at.receive(at.ana)
        at.receive(at.ben)
        expect(sorted(conflictAt(at.server, 'documents', 'title')!.candidates)).toEqual([{ value: 'Laptop', by: 'ana' }, { value: 'Phone', by: 'ana' }])
        converged(at)
      })

      it('records an agent’s change as its agent’s', async () => {
        const at = await listRoom()
        updateListed(at.ana, at.plan.id, { title: 'By hand' })
        updateListed(at.ben, at.plan.id, { title: 'By agent' })
        for (const [doc, by] of order === 'ana first' ? ([[at.ana, 'ana'], [at.ben, 'agent:ben']] as const) : ([[at.ben, 'agent:ben'], [at.ana, 'ana']] as const)) await at.send(doc, by)
        expect(sorted(conflictAt(at.server, 'documents', 'title')!.candidates)).toEqual([{ value: 'By agent', by: 'agent:ben' }, { value: 'By hand', by: 'ana' }])
        expect(at.writers().sort()).toEqual(['agent:ben', 'ana'])
      })
    })
  }
})

describe('the cases a collection’s contents settle as a document does', () => {
  for (const order of ORDERS) {
    describe(`arriving ${order}`, () => {
      it('lets a deletion stand over a change made to what it deleted, with nothing in conflict', async () => {
        const at = await listRoom()
        await apart(at, (doc) => deleteListed(doc, at.plan.id), (doc) => updateListed(doc, at.plan.id, { title: 'Plan B' }), order)
        expect(listedDocuments(at.server).some((each) => each.id === at.plan.id)).toBe(false)
        expect(contentsConflicts(at.server)).toEqual([])
        converged(at)
      })

      it('keeps three candidates when three people rename one document apart', async () => {
        const at = await listRoom()
        updateListed(at.ana, at.plan.id, { title: 'A' })
        updateListed(at.ben, at.plan.id, { title: 'B' })
        updateListed(at.cal, at.plan.id, { title: 'C' })
        const sends = order === 'ana first' ? ([[at.ana, 'ana'], [at.ben, 'ben'], [at.cal, 'cal']] as const) : ([[at.cal, 'cal'], [at.ben, 'ben'], [at.ana, 'ana']] as const)
        for (const [doc, by] of sends) await at.send(doc, by)
        for (const doc of [at.ana, at.ben, at.cal]) at.receive(doc)
        expect(sorted(conflictAt(at.server, 'documents', 'title')!.candidates)).toEqual([{ value: 'A', by: 'ana' }, { value: 'B', by: 'ben' }, { value: 'C', by: 'cal' }])
        expect(view(at.cal)).toBe(view(at.server))
        converged(at)
      })

      it('lists no conflict on a document once it is deleted', async () => {
        const at = await listRoom()
        await apart(at, (doc) => updateListed(doc, at.plan.id, { title: 'A' }), (doc) => updateListed(doc, at.plan.id, { title: 'B' }), order)
        deleteListed(at.cal, at.plan.id)
        at.receive(at.cal)
        await at.send(at.cal, 'cal')
        at.receive(at.ana)
        expect(contentsConflicts(at.server)).toEqual([])
        expect(view(at.ana)).toBe(view(at.server))
      })

      it('puts nothing in conflict when a folder is deleted while a document is moved into it: the document shows at the top', async () => {
        const at = await listRoom()
        await apart(at, (doc) => deleteFolder(doc, at.trips.id), (doc) => moveListed(doc, at.plan.id, 0, at.trips.id), order)
        expect(contentsConflicts(at.server)).toEqual([])
        expect(listedDocuments(at.server).find((each) => each.id === at.plan.id)!.folder).toBeNull()
        converged(at)
      })

      it('marks a folder moved into one deleted meanwhile as unplaced, with nothing in conflict', async () => {
        const at = await listRoom()
        await apart(at, (doc) => deleteFolder(doc, at.trips.id), (doc) => moveFolder(doc, at.work.id, at.trips.id, 0), order)
        expect(listFolders(at.server).find((each) => each.id === at.work.id)!.unplaced).toBe('orphan')
        expect(contentsConflicts(at.server)).toEqual([])
        converged(at)
      })

      it('keeps a place in conflict whose candidate names a folder deleted since, and marks the folder unplaced as well', async () => {
        const at = await listRoom()
        const inner = createFolder(at.ana, 'Inner')
        await at.send(at.ana, 'ana')
        at.receive(at.ben)
        at.receive(at.cal)
        await apart(at, (doc) => moveFolder(doc, inner.id, at.trips.id, 0), (doc) => moveFolder(doc, inner.id, at.work.id, 0), order)
        const stored = at.server.getMap<Y.Map<unknown>>('folders').get(inner.id)!.get('parent') as string
        deleteFolder(at.cal, stored)
        await at.send(at.cal, 'cal')
        at.receive(at.ana)
        at.receive(at.ben)
        expect(conflictAt(at.server, 'folders', 'parent')!.candidates.map((each) => each.value)).toContain(stored)
        expect(listFolders(at.server).find((each) => each.id === inner.id)!.unplaced).toBe('orphan')
        converged(at)
      })
    })
  }
})

describe('settling a conflict in a collection’s contents', () => {
  async function renamedApart() {
    const at = await listRoom()
    await apart(at, (doc) => updateListed(doc, at.plan.id, { title: 'Plan A' }), (doc) => updateListed(doc, at.plan.id, { title: 'Plan B' }), 'ana first')
    return at
  }
  const settle = (at: Room, doc: Y.Doc, value: string) => makeContents(doc, [{ op: 'settle_conflict', map: 'documents', id: at.plan.id, key: 'title', value }], { writer: 'ben' })
  const titleOf = (at: Room, doc: Y.Doc) => listedDocuments(doc).find((each) => each.id === at.plan.id)!.title

  it('keeps the candidate an editor keeps, on every copy, as a change recorded under its writer', async () => {
    const at = await renamedApart()
    settle(at, at.ben, 'Plan A')
    await at.send(at.ben, 'ben')
    at.receive(at.ana)
    expect(contentsConflicts(at.server)).toEqual([])
    expect(titleOf(at, at.server)).toBe('Plan A')
    expect(conflictsMap(at.server).size).toBe(0)
    converged(at)
  })

  it('settles a title by renaming the document, and a place by moving it', async () => {
    const at = await renamedApart()
    makeContents(at.ana, [{ op: 'change_document', document: at.plan.id, title: 'Plan C' }])
    await at.send(at.ana, 'ana')
    expect(contentsConflicts(at.server)).toEqual([])
    await apart(at, (doc) => moveListed(doc, at.plan.id, 0, at.trips.id), (doc) => moveListed(doc, at.plan.id, 0, at.work.id), 'ana first')
    expect(placesOf(at.server)).toEqual(['documents|folder'])
    makeContents(at.ben, [{ op: 'move_document', document: at.plan.id, in: null }])
    await at.send(at.ben, 'ben')
    expect(contentsConflicts(at.server)).toEqual([])
  })

  it('settles where a thing sits when either part of it is kept', async () => {
    const at = await listRoom()
    moveListed(at.ana, at.notes.id, 0, at.trips.id)
    listDocument(at.ana, 'document', 'Budget', 'ana', at.work.id)
    await at.send(at.ana, 'ana')
    at.receive(at.ben)
    await apart(at, (doc) => moveListed(doc, at.plan.id, 0, at.trips.id), (doc) => moveListed(doc, at.plan.id, 1, at.work.id), 'ben first')
    expect(placesOf(at.server)).toEqual(['documents|folder', 'documents|order'])
    makeContents(at.ana, [{ op: 'settle_conflict', map: 'documents', id: at.plan.id, key: 'folder', value: at.trips.id }])
    await at.send(at.ana, 'ana')
    at.receive(at.ben)
    expect(contentsConflicts(at.server)).toEqual([])
    expect(listedDocuments(at.server).find((each) => each.id === at.plan.id)!.folder).toBe(at.trips.id)
    converged(at)
  })

  it('saves a kept custom block over again, so every copy placed from it is offered the one kept', async () => {
    const at = await listRoom()
    await apart(at, (doc) => saveOver(doc, at.board.id, block('Board', 'From Ana')), (doc) => saveOver(doc, at.board.id, block('Board', 'From Ben')), 'ana first')
    const before = listCustomBlocks(at.server)[0]!.version
    const kept = conflictAt(at.ana, 'blocks', 'block')!.candidates.find((each) => String(each.value).includes('From Ana'))!
    makeContents(at.ana, [{ op: 'settle_conflict', map: 'blocks', id: at.board.id, key: 'block', value: kept.value }])
    await at.send(at.ana, 'ana')
    expect(contentsConflicts(at.server)).toEqual([])
    expect(listCustomBlocks(at.server)[0]!.customBlock).toEqual(block('Board', 'From Ana'))
    expect(listCustomBlocks(at.server)[0]!.version).not.toBe(before)
  })

  it('settles a conflict on a custom block’s name by renaming it, and one on what it holds by saving it over', async () => {
    const at = await listRoom()
    await apart(at, (doc) => makeContents(doc, [{ op: 'change_custom_block', custom_block: at.board.id, name: 'Kanban' }]), (doc) => makeContents(doc, [{ op: 'change_custom_block', custom_block: at.board.id, name: 'Tasks' }]), 'ana first')
    makeContents(at.ben, [{ op: 'change_custom_block', custom_block: at.board.id, name: 'Board' }])
    await at.send(at.ben, 'ben')
    at.receive(at.ana)
    expect(contentsConflicts(at.server)).toEqual([])
    expect(listCustomBlocks(at.server)[0]).toMatchObject({ version: at.board.version, customBlock: { name: 'Board' } })
    await apart(at, (doc) => saveOver(doc, at.board.id, block('Board', 'From Ana')), (doc) => saveOver(doc, at.board.id, block('Board', 'From Ben')), 'ben first')
    saveOver(at.ana, at.board.id, block('Board', 'Settled'))
    await at.send(at.ana, 'ana')
    at.receive(at.ben)
    expect(contentsConflicts(at.server)).toEqual([])
    expect(listCustomBlocks(at.server)[0]!.customBlock).toEqual(block('Board', 'Settled'))
    converged(at)
  })

  for (const order of ORDERS) {
    it(`keeps two settlings made two ways apart as a conflict of their own, arriving ${order}`, async () => {
      const at = await renamedApart()
      await apart(at, (doc) => settle(at, doc, 'Plan A'), (doc) => settle(at, doc, 'Plan B'), order)
      expect(sorted(conflictAt(at.server, 'documents', 'title')!.candidates)).toEqual([{ value: 'Plan A', by: 'ana' }, { value: 'Plan B', by: 'ben' }])
      converged(at)
    })
  }

  it('adds a rename made by someone who had not seen the conflict as one more candidate, under who made it', async () => {
    const at = await listRoom()
    updateListed(at.ana, at.plan.id, { title: 'Plan A' })
    updateListed(at.ben, at.plan.id, { title: 'Plan B' })
    await at.send(at.ana, 'ana')
    await at.send(at.ben, 'ben')
    // Cal has what combining left, and not yet the conflict.
    Y.applyUpdate(at.cal, Y.encodeStateAsUpdate(at.ana, Y.encodeStateVector(at.cal)))
    Y.applyUpdate(at.cal, Y.encodeStateAsUpdate(at.ben, Y.encodeStateVector(at.cal)))
    updateListed(at.cal, at.plan.id, { title: 'Plan C' })
    await at.send(at.cal, 'cal')
    expect(sorted(conflictAt(at.server, 'documents', 'title')!.candidates)).toEqual([{ value: 'Plan A', by: 'ana' }, { value: 'Plan B', by: 'ben' }, { value: 'Plan C', by: 'cal' }])
  })

  it('takes out a conflict entry a copy wrote itself', async () => {
    const at = await listRoom()
    conflictsMap(at.ana).set(`documents|${at.plan.id}|title|forged`, { value: 'Mine', writer: 'ben' })
    await at.send(at.ana, 'ana')
    expect(conflictsMap(at.server).size).toBe(0)
  })

  it('keeps no conflict over which plain kind a document is a version of, which the merge settles as before', async () => {
    const at = await listRoom()
    await apart(at, (doc) => updateListed(doc, at.plan.id, { base: 'table' }), (doc) => updateListed(doc, at.plan.id, { base: 'list' }), 'ana first')
    expect(contentsConflicts(at.server)).toEqual([])
  })
})
