import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { createFolder, deleteFolder, getListed, listChildren, listDocument, listFolders, listedDocuments, moveFolder, moveListed, updateListed } from './collection-list'
import { conflictsMap } from './conflict-entries'
import { carryConflicts, contentsConflicts, CONTENTS_PLACES, settleContentsConflict } from './contents-conflicts'
import { contentsWhatIf, copiedFrom, customBlockName, makeContents, placeable, readChildren, readCustomBlocks, readDocument, readDocuments, readFolders, readTemplates, UNSETTLED_TEMPLATE } from './contents'
import { localCollection, type Copying } from './collection-channel'
import { addPlaceConflict, DOCUMENT_PLACES, type Place } from './place-conflicts'
import { heldOf, listCustomBlocks, saveBlock, saveOver, type CustomBlock } from './custom-blocks'

const block = (name: string, text = 'Hello'): CustomBlock => ({ name, blocks: [{ id: 'b1', in: null, block: { kind: 'text' } as CustomBlock['blocks'][number]['block'], text }], slots: [] })

function list() {
  const doc = new Y.Doc()
  const trips = createFolder(doc, 'Trips')
  const work = createFolder(doc, 'Work')
  const plan = listDocument(doc, 'document', 'Plan', 'ana')
  return { doc, trips, work, plan }
}

/** A second copy of `doc`, as another device holds it. */
function copyOf(doc: Y.Doc): Y.Doc {
  const other = new Y.Doc()
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
  return other
}

function exchange(first: Y.Doc, second: Y.Doc, order: 'first' | 'second'): void {
  const [from, to] = order === 'first' ? [first, second] : [second, first]
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)))
  Y.applyUpdate(from, Y.encodeStateAsUpdate(to, Y.encodeStateVector(from)))
}

const titled = (doc: Y.Doc, id: string) => getListed(doc, id)!.title
const read = (doc: Y.Doc) => JSON.stringify({ documents: listedDocuments(doc), folders: listFolders(doc), conflicts: contentsConflicts(doc) })

describe('what a collection’s list keeps in conflict', () => {
  it('keeps a title, an icon, where a document or folder sits, a custom template and a custom block, and nothing else', () => {
    const { doc, trips, plan } = list()
    const customBlock = saveBlock(doc, block('Board'))
    doc.getMap<Y.Map<unknown>>('templates').set('t1', new Y.Map())
    doc.getMap<Y.Map<unknown>>('templates').get('t1')!.set('title', 'Weekly')
    const two = [{ value: 'x', by: 'u-ana' }, { value: 'y', by: 'u-ben' }]
    for (const place of [
      { map: 'documents', id: plan.id, key: 'title' },
      { map: 'documents', id: plan.id, key: 'icon' },
      { map: 'documents', id: plan.id, key: 'folder' },
      { map: 'documents', id: plan.id, key: 'order' },
      { map: 'folders', id: trips.id, key: 'title' },
      { map: 'folders', id: trips.id, key: 'parent' },
      { map: 'folders', id: trips.id, key: 'order' },
      { map: 'templates', id: 't1', key: 'title' },
      { map: 'templates', id: 't1', key: 'icon' },
      { map: 'templates', id: 't1', key: 'structure' },
      { map: 'blocks', id: customBlock.id, key: 'name' },
      { map: 'blocks', id: customBlock.id, key: 'block' },
    ]) expect(addPlaceConflict(doc, place, two, CONTENTS_PLACES), `${place.map}|${place.key}`).toBe(true)
    for (const place of [
      { map: 'documents', id: plan.id, key: 'updatedAt' },
      { map: 'documents', id: plan.id, key: 'base' },
      { map: 'blocks', id: customBlock.id, key: 'version' },
      { map: 'blocks', id: customBlock.id, key: 'saver' },
      { map: 'blocks', id: customBlock.id, key: 'saved' },
      { map: 'fields', id: plan.id, key: 'name' },
    ]) expect(addPlaceConflict(doc, place, two, CONTENTS_PLACES), `${place.map}|${place.key}`).toBe(false)
  })

  it('leaves what a document keeps in conflict as it was: none of a list’s places is one', () => {
    const { doc, plan } = list()
    expect(addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'title' }, [{ value: 'x', by: 'u-ana' }])).toBe(false)
    expect(DOCUMENT_PLACES).toEqual({ fields: null, choices: null, tables: null, records: ['$order'] })
  })

  it('reads each with every candidate and its writer, and nothing that stands meanwhile', () => {
    const { doc, plan } = list()
    updateListed(doc, plan.id, { title: 'Plan B' })
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'title' }, [{ value: 'Plan A', by: 'u-ana' }, { value: 'Plan B', by: 'u-ben' }], CONTENTS_PLACES)
    expect(contentsConflicts(doc)).toEqual([{ map: 'documents', id: plan.id, key: 'title', candidates: [{ value: 'Plan A', by: 'u-ana' }, { value: 'Plan B', by: 'u-ben' }] }])
    expect(localCollection(doc).conflicts()).toEqual(contentsConflicts(doc))
  })

  it('lists the top among the candidates of a place in conflict, whether the top is stored as null or not stored, as a thing made at the top stores no key', () => {
    const { doc, trips, plan } = list()
    moveListed(doc, plan.id, 0, trips.id)
    moveListed(doc, plan.id, 0, null)
    expect(doc.getMap<Y.Map<unknown>>('documents').get(plan.id)!.get('folder')).toBeNull()
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'folder' }, [{ value: trips.id, by: 'u-ben' }], CONTENTS_PLACES)
    expect(contentsConflicts(doc)[0]!.candidates.map((each) => each.value)).toEqual([trips.id, null])
    doc.getMap<Y.Map<unknown>>('documents').get(plan.id)!.delete('folder')
    expect(getListed(doc, plan.id)!.folder).toBeNull()
    expect(contentsConflicts(doc)[0]!.candidates.map((each) => each.value)).toEqual([trips.id, null])
  })

  it('keeps the entries of a conflict through a change made by a copy that has not yet received them', () => {
    const { doc, plan } = list()
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'title' }, [{ value: 'Plan A', by: 'u-ana' }], CONTENTS_PLACES)
    // A copy without the entries renames by setting the title alone.
    const behind = copyOf(doc)
    behind.getMap<Y.Map<unknown>>('documents').get(plan.id)!.set('title', 'Plan C')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(behind, Y.encodeStateVector(doc)))
    expect(conflictsMap(doc).size).toBe(1)
    expect(contentsConflicts(doc)[0]!.candidates.map((each) => each.value)).toEqual(['Plan A', 'Plan C'])
  })
})

describe('a part of the contents in conflict, as it reads', () => {
  const two = (a: unknown, b: unknown) => [{ value: a, by: 'u-ana' }, { value: b, by: 'u-ben' }]

  it('reads a collection with no conflicts exactly as its list holds it', () => {
    const { doc, trips } = list()
    listDocument(doc, 'document', 'Inside', 'ana', trips.id)
    saveBlock(doc, block('Board'))
    expect(readDocuments(doc)).toEqual(listedDocuments(doc))
    expect(readFolders(doc)).toEqual(listFolders(doc))
    expect(readChildren(doc, trips.id)).toEqual(listChildren(doc, trips.id))
    // A custom block reads its name beside what it holds, as the list stores them.
    expect(readCustomBlocks(doc).map((each) => placeable(each))).toEqual(listCustomBlocks(doc))
    expect(readCustomBlocks(doc)[0]).toMatchObject({ name: 'Board' })
    expect(readDocuments(doc).some((each) => 'unsettled' in each)).toBe(false)
  })

  it('leaves a document’s title or icon in conflict out of it, and names it under unsettled, the client’s and an agent’s read alike', () => {
    const { doc, plan } = list()
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'title' }, two('Plan A', 'Plan B'), CONTENTS_PLACES)
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'icon' }, two('🍎', '🍐'), CONTENTS_PLACES)
    const read = readDocument(doc, plan.id)!
    expect(read).not.toHaveProperty('title')
    expect(read).not.toHaveProperty('icon')
    expect(read.unsettled).toEqual(['title', 'icon'])
    expect(localCollection(doc).document(plan.id)).toEqual(read)
    expect(localCollection(doc).documents()).toEqual([read])
    expect(read).toMatchObject({ id: plan.id, folder: null, order: plan.order })
  })

  it('leaves where a document sits out of it when either part of its place is in conflict, and lists it inside no folder', () => {
    const { doc, trips, work, plan } = list()
    moveListed(doc, plan.id, 0, trips.id)
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'order' }, two('Zz', 'Zy'), CONTENTS_PLACES)
    const read = readDocument(doc, plan.id)!
    expect(read).not.toHaveProperty('folder')
    expect(read).not.toHaveProperty('order')
    expect(read.unsettled).toEqual(['folder', 'order'])
    expect(readChildren(doc, trips.id)).toEqual([])
    expect(readChildren(doc, null).map((each) => each.id)).toEqual([trips.id, work.id])
    makeContents(doc, [{ op: 'move_document', document: plan.id, in: work.id }])
    expect(readChildren(doc, work.id).map((each) => each.id)).toEqual([plan.id])
  })

  it('leaves a folder’s name or place in conflict out of it, and keeps what is settled inside it inside it', () => {
    const { doc, trips, work } = list()
    moveFolder(doc, work.id, trips.id, 0)
    const inside = listDocument(doc, 'document', 'Inside', 'ana', work.id)
    addPlaceConflict(doc, { map: 'folders', id: work.id, key: 'title' }, two('Work', 'Jobs'), CONTENTS_PLACES)
    addPlaceConflict(doc, { map: 'folders', id: work.id, key: 'parent' }, two(trips.id, null), CONTENTS_PLACES)
    const read = readFolders(doc).find((each) => each.id === work.id)!
    expect(read).toEqual({ id: work.id, unplaced: null, unsettled: ['title', 'parent', 'order'] })
    expect(readChildren(doc, trips.id)).toEqual([])
    expect(readChildren(doc, work.id).map((each) => each.id)).toEqual([inside.id])
  })

  it('leaves what a custom block holds out of it while that is in conflict, and it cannot be placed; its name still reads', () => {
    const doc = new Y.Doc()
    const saved = saveBlock(doc, block('Board', 'From Ben'))
    addPlaceConflict(doc, { map: 'blocks', id: saved.id, key: 'block' }, two(heldOf(block('Board', 'From Ana')), heldOf(block('Board', 'From Ben'))), CONTENTS_PLACES)
    const [read] = readCustomBlocks(doc)
    expect(read).toEqual({ id: saved.id, version: saved.version, order: saved.order, name: 'Board', unsettled: ['customBlock'] })
    expect(placeable(read!)).toBeNull()
    expect(customBlockName(read!)).toBe('Board')
  })

  it('leaves a custom block’s name out of it while that is in conflict, and it can still be placed', () => {
    const doc = new Y.Doc()
    const saved = saveBlock(doc, block('Board', 'From Ben'))
    addPlaceConflict(doc, { map: 'blocks', id: saved.id, key: 'name' }, two('Kanban', 'Board'), CONTENTS_PLACES)
    const [read] = readCustomBlocks(doc)
    expect(read).not.toHaveProperty('name')
    expect(read!.unsettled).toEqual(['name'])
    expect(customBlockName(read!)).toBe('Unsettled')
    expect(placeable(read!)!.customBlock.blocks).toEqual(block('Board', 'From Ben').blocks)
    expect(contentsWhatIf(doc, [{ op: 'delete_custom_block', custom_block: saved.id }])).toMatchObject({ consequences: [{ of: { kind: 'custom block', name: 'Unsettled' } }] })
  })

  it('leaves a custom template’s parts in conflict out of it, and refuses to start a document from it, saying why', async () => {
    const doc = new Y.Doc()
    makeContents(doc, [{ op: 'add_document', title: 'Plan', as: 'plan' }, { op: 'save_custom_template', document: '@plan', as: 'weekly', title: 'Weekly' }], { steps: [{}, { structure: '{}' }] })
    const template = readTemplates(doc)[0]!
    addPlaceConflict(doc, { map: 'templates', id: template.id, key: 'title' }, two('Weekly', 'Monthly'), CONTENTS_PLACES)
    expect(readTemplates(doc)[0]).not.toHaveProperty('title')
    expect(readTemplates(doc)[0]!.unsettled).toEqual(['title'])
    expect(contentsWhatIf(doc, [{ op: 'add_document', template: template.id }])).toMatchObject({ would: 'refuse', reason: UNSETTLED_TEMPLATE })
    await expect(localCollection(doc, { beyond: { fill: { structure: async () => {} } } }).change([{ op: 'add_document', template: template.id }])).rejects.toThrow(UNSETTLED_TEMPLATE)
  })

  it('calls a document whose title is in conflict "Unsettled" where something is named after it: a copy of it, a template saved from it, and asking to delete it', () => {
    const { doc, plan } = list()
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'title' }, two('Plan A', 'Plan B'), CONTENTS_PLACES)
    makeContents(doc, [{ op: 'add_document', copy_of: plan.id, as: 'copy' }, { op: 'save_custom_template', document: plan.id }], { steps: [{}, { structure: '{}' }] })
    expect(readDocuments(doc).map((each) => each.title)).toEqual([undefined, 'Unsettled copy'])
    expect(readTemplates(doc)[0]!.title).toBe('Unsettled')
    expect(contentsWhatIf(doc, [{ op: 'delete_document', document: plan.id }])).toMatchObject({ would: 'need_accepting', consequences: [{ of: { kind: 'document', id: plan.id, name: 'Unsettled' } }] })
  })
})

describe('a copy of a document whose title or icon is in conflict', () => {
  /** A list whose Plan is called Plan A or Plan B, stored as Plan B, and shown as ✏️ or 📝, stored as 📝. */
  function inConflict() {
    const at = list()
    updateListed(at.doc, at.plan.id, { title: 'Plan B', icon: '📝' })
    addPlaceConflict(at.doc, { map: 'documents', id: at.plan.id, key: 'title' }, [{ value: 'Plan A', by: 'u-ana' }, { value: 'Plan B', by: 'u-ben' }], CONTENTS_PLACES)
    addPlaceConflict(at.doc, { map: 'documents', id: at.plan.id, key: 'icon' }, [{ value: '✏️', by: 'u-ana' }], CONTENTS_PLACES)
    return at
  }

  /** A channel onto `doc` whose server gives a copy what it takes from where its source is listed, `from`, as the Worker does. */
  function copying(doc: Y.Doc, from: Y.Doc = doc) {
    const asked: Copying[] = []
    const channel = localCollection(doc, {
      beyond: {
        register: async (id, copy) => {
          if (!copy) return
          asked.push(copy)
          const { start, conflicts } = copiedFrom(from, id, copy)
          carryConflicts(doc, conflicts)
          return start
        },
        copy: async () => new Uint8Array(),
        fill: { contents: async () => {} },
      },
    })
    return { channel, asked }
  }

  it('carries both within its collection, each title given the copy ending a copy is given, the one stored beneath too, and the icon as it is', async () => {
    const { doc, plan } = inConflict()
    const before = contentsConflicts(doc)
    const { channel } = copying(doc)
    const [copy] = await channel.change([{ op: 'add_document', copy_of: plan.id }])
    const of = (id: string) => contentsConflicts(doc).filter((each) => each.id === id).map(({ key, candidates }) => ({ key, candidates }))
    expect(of(copy!.id)).toEqual([
      { key: 'title', candidates: [{ value: 'Plan A copy', by: 'u-ana' }, { value: 'Plan B copy', by: 'u-ben' }] },
      { key: 'icon', candidates: [{ value: '✏️', by: 'u-ana' }, { value: '📝', by: 'unknown' }] },
    ])
    expect([getListed(doc, copy!.id)!.title, getListed(doc, copy!.id)!.icon]).toEqual(['Plan B copy', '📝'])
    expect(readDocument(doc, copy!.id)!.unsettled).toEqual(['title', 'icon'])
    expect(readDocument(doc, copy!.id)).not.toHaveProperty('title')
    expect(contentsConflicts(doc).filter((each) => each.id === plan.id)).toEqual(before)
  })

  it('gives the copy its own place, with nothing over where its source sits carried', async () => {
    const { doc, plan, trips } = inConflict()
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'folder' }, [{ value: trips.id, by: 'u-ana' }], CONTENTS_PLACES)
    const [copy] = await copying(doc).channel.change([{ op: 'add_document', copy_of: plan.id }])
    expect(readDocument(doc, copy!.id)!.unsettled).toEqual(['title', 'icon'])
    expect(readChildren(doc, null).some((child) => child.id === copy!.id)).toBe(true)
  })

  it('carries nothing over a title or icon the copy is given', async () => {
    const { doc, plan } = inConflict()
    const { channel, asked } = copying(doc)
    const [copy] = await channel.change([{ op: 'add_document', copy_of: plan.id, title: 'Mine', icon: '🧾' }])
    expect(asked).toEqual([{ source: plan.id, title: null, icon: false }])
    expect(readDocument(doc, copy!.id)).toMatchObject({ title: 'Mine', icon: '🧾' })
    expect(readDocument(doc, copy!.id)).not.toHaveProperty('unsettled')
  })

  it('carries both into another collection, the titles given what a copy there is called, the source keeping its own', async () => {
    const { doc: from, plan } = inConflict()
    const before = Y.encodeStateAsUpdate(from)
    const to = new Y.Doc()
    const [copy] = await copying(to, from).channel.change([{ op: 'add_document', copy_of: plan.id }])
    expect(contentsConflicts(to).map(({ key, candidates }) => ({ key, values: candidates.map((each) => each.value) }))).toEqual([
      { key: 'title', values: ['Plan A copy', 'Plan B copy'] },
      { key: 'icon', values: ['✏️', '📝'] },
    ])
    expect(readDocument(to, copy!.id)!.unsettled).toEqual(['title', 'icon'])
    expect(Y.encodeStateAsUpdate(from)).toEqual(before)
  })

  it('reads a title as it is where a copy keeps its source’s title, as where a folder is copied with what is under it', () => {
    const { doc, plan } = inConflict()
    const { start, conflicts } = copiedFrom(doc, 'c1', { source: plan.id, title: 'same', icon: true })
    expect(start).toEqual({ title: 'Plan B', icon: '📝' })
    expect(conflicts.map(({ id, key, value, writer }) => [id, key, value, writer])).toEqual(
      expect.arrayContaining([
        ['c1', 'title', 'Plan A', 'u-ana'],
        ['c1', 'title', 'Plan B', 'u-ben'],
        ['c1', 'icon', '✏️', 'u-ana'],
      ]),
    )
    expect(() => copiedFrom(doc, 'c1', { source: 'nowhere', title: 'copy', icon: true })).toThrow('There is no document nowhere in this collection.')
  })

  it('copies a document with nothing in conflict as it always has', async () => {
    const { doc, plan } = list()
    const [copy] = await copying(doc).channel.change([{ op: 'add_document', copy_of: plan.id }])
    expect(readDocument(doc, copy!.id)).toMatchObject({ title: 'Plan copy', icon: '🗂️' })
    expect(contentsConflicts(doc)).toEqual([])
  })
})

describe('settling a conflict in a collection’s contents', () => {
  const titleConflict = () => {
    const at = list()
    updateListed(at.doc, at.plan.id, { title: 'Plan B' })
    addPlaceConflict(at.doc, { map: 'documents', id: at.plan.id, key: 'title' }, [{ value: 'Plan A', by: 'u-ana' }, { value: 'Plan B', by: 'u-ben' }], CONTENTS_PLACES)
    return at
  }

  it('keeps the candidate kept through the collection’s channel, and refuses one that is not a candidate or no conflict', () => {
    const { doc, plan } = titleConflict()
    expect(() => makeContents(doc, [{ op: 'settle_conflict', map: 'documents', id: plan.id, key: 'title', value: 'Plan Z' }])).toThrow('"value" must be one of the conflict\'s candidates')
    expect(() => makeContents(doc, [{ op: 'settle_conflict', map: 'documents', id: plan.id, key: 'icon', value: 'x' }])).toThrow('no conflict is open there')
    makeContents(doc, [{ op: 'settle_conflict', map: 'documents', id: plan.id, key: 'title', value: 'Plan A' }])
    expect(titled(doc, plan.id)).toBe('Plan A')
    expect(contentsConflicts(doc)).toEqual([])
    expect(conflictsMap(doc).size).toBe(0)
  })

  it('writes the candidate kept even where it already stands, so two settlings made two ways apart meet as changes to one place', () => {
    const { doc, plan } = titleConflict()
    expect(contentsWhatIf(doc, [{ op: 'settle_conflict', map: 'documents', id: plan.id, key: 'title', value: 'Plan B' }])).toMatchObject({ would: 'go_through' })
    const entry = doc.getMap<Y.Map<unknown>>('documents').get(plan.id)!
    const before = entry._map.get('title')!.id
    settleContentsConflict(doc, { map: 'documents', id: plan.id, key: 'title' }, 'Plan B')
    expect(entry._map.get('title')!.id).not.toEqual(before)
    expect(titled(doc, plan.id)).toBe('Plan B')
  })

  for (const order of ['first', 'second'] as const) {
    it(`settles on every copy once a settling made on one arrives, the ${order} sending first`, () => {
      const { doc, plan } = titleConflict()
      const other = copyOf(doc)
      makeContents(doc, [{ op: 'settle_conflict', map: 'documents', id: plan.id, key: 'title', value: 'Plan A' }])
      exchange(doc, other, order)
      expect(contentsConflicts(other)).toEqual([])
      expect(read(other)).toBe(read(doc))
    })

    it(`ends on one of the two in every copy when two settle one conflict two ways apart, the ${order} sending first`, () => {
      const { doc, plan } = titleConflict()
      const other = copyOf(doc)
      makeContents(doc, [{ op: 'settle_conflict', map: 'documents', id: plan.id, key: 'title', value: 'Plan A' }])
      makeContents(other, [{ op: 'settle_conflict', map: 'documents', id: plan.id, key: 'title', value: 'Plan B' }])
      exchange(doc, other, order)
      expect(read(other)).toBe(read(doc))
      expect(['Plan A', 'Plan B']).toContain(titled(doc, plan.id))
    })
  }

  it('settles a title or an icon by changing it, a folder’s title by renaming it, and where a thing sits by moving it', () => {
    const { doc, trips, work, plan } = list()
    const each = (place: Place, change: () => void) => {
      addPlaceConflict(doc, place, [{ value: 'x', by: 'u-ana' }], CONTENTS_PLACES)
      expect(contentsConflicts(doc).length, `${place.map}|${place.key}`).toBeGreaterThan(0)
      change()
      expect(contentsConflicts(doc), `${place.map}|${place.key}`).toEqual([])
    }
    each({ map: 'documents', id: plan.id, key: 'title' }, () => makeContents(doc, [{ op: 'change_document', document: plan.id, title: 'Plan C' }]))
    each({ map: 'documents', id: plan.id, key: 'icon' }, () => makeContents(doc, [{ op: 'change_document', document: plan.id, icon: '🍎' }]))
    each({ map: 'folders', id: trips.id, key: 'title' }, () => makeContents(doc, [{ op: 'change_folder', folder: trips.id, title: 'Travel' }]))
    each({ map: 'documents', id: plan.id, key: 'folder' }, () => makeContents(doc, [{ op: 'move_document', document: plan.id, in: work.id }]))
    each({ map: 'documents', id: plan.id, key: 'order' }, () => makeContents(doc, [{ op: 'move_document', document: plan.id, index: 0 }]))
    each({ map: 'folders', id: work.id, key: 'parent' }, () => makeContents(doc, [{ op: 'move_folder', folder: work.id, in: trips.id }]))
    each({ map: 'folders', id: work.id, key: 'order' }, () => moveFolder(doc, work.id, trips.id, 0))
  })

  it('settles both parts of where a thing sits when either is kept', () => {
    const { doc, trips, work, plan } = list()
    moveListed(doc, plan.id, 0, work.id)
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'folder' }, [{ value: trips.id, by: 'u-ana' }, { value: work.id, by: 'u-ben' }], CONTENTS_PLACES)
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'order' }, [{ value: 'Zz', by: 'u-ana' }], CONTENTS_PLACES)
    makeContents(doc, [{ op: 'settle_conflict', map: 'documents', id: plan.id, key: 'folder', value: trips.id }])
    expect(contentsConflicts(doc)).toEqual([])
    expect(getListed(doc, plan.id)!.folder).toBe(trips.id)
  })

  it('leaves a conflict over where a thing sits open when the folder it is in is deleted: the deletion moves it, and it is not who kept it', () => {
    const { doc, trips, work, plan } = list()
    moveListed(doc, plan.id, 0, trips.id)
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'folder' }, [{ value: trips.id, by: 'u-ana' }, { value: work.id, by: 'u-ben' }], CONTENTS_PLACES)
    deleteFolder(doc, trips.id)
    expect(getListed(doc, plan.id)!.folder).toBeNull()
    expect(contentsConflicts(doc)[0]!.candidates.map((each) => each.value)).toEqual([trips.id, work.id, null])
  })

  it('saves what a custom block holds, kept, over again under the name it has, and settles a conflict on it by saving over it', () => {
    const doc = new Y.Doc()
    const customBlock = saveBlock(doc, block('Board', 'From Ben'))
    const place = { map: 'blocks', id: customBlock.id, key: 'block' }
    addPlaceConflict(doc, place, [{ value: heldOf(block('Board', 'From Ana')), by: 'u-ana' }, { value: heldOf(block('Board', 'From Ben')), by: 'u-ben' }], CONTENTS_PLACES)
    makeContents(doc, [{ op: 'settle_conflict', ...place, value: heldOf(block('Board', 'From Ana')) }])
    expect(listCustomBlocks(doc)[0]!.customBlock).toEqual(block('Board', 'From Ana'))
    expect(listCustomBlocks(doc)[0]!.version).not.toBe(customBlock.version)
    expect(contentsConflicts(doc)).toEqual([])
    addPlaceConflict(doc, place, [{ value: heldOf(block('Board', 'Other')), by: 'u-ben' }], CONTENTS_PLACES)
    saveOver(doc, customBlock.id, block('Board', 'Again'))
    expect(contentsConflicts(doc)).toEqual([])
  })

  it('renames a custom block to the name kept, keeping its version, and settles a conflict on its name by renaming it', () => {
    const doc = new Y.Doc()
    const customBlock = saveBlock(doc, block('Kanban'))
    const place = { map: 'blocks', id: customBlock.id, key: 'name' }
    addPlaceConflict(doc, place, [{ value: 'Kanban', by: 'u-ana' }, { value: 'Tasks', by: 'u-ben' }], CONTENTS_PLACES)
    makeContents(doc, [{ op: 'settle_conflict', ...place, value: 'Tasks' }])
    expect(listCustomBlocks(doc)[0]).toMatchObject({ version: customBlock.version, customBlock: { name: 'Tasks' } })
    expect(contentsConflicts(doc)).toEqual([])
    addPlaceConflict(doc, place, [{ value: 'Board', by: 'u-ana' }], CONTENTS_PLACES)
    makeContents(doc, [{ op: 'change_custom_block', custom_block: customBlock.id, name: 'Tasks' }])
    expect(contentsConflicts(doc)).toEqual([])
    addPlaceConflict(doc, place, [{ value: 'Board', by: 'u-ana' }], CONTENTS_PLACES)
    // Saving over under the name that stands leaves a conflict on the name as it is; under another name it settles it.
    saveOver(doc, customBlock.id, block('Tasks', 'Again'))
    expect(contentsConflicts(doc).map((each) => each.key)).toEqual(['name'])
    saveOver(doc, customBlock.id, block('Board', 'Again'))
    expect(contentsConflicts(doc)).toEqual([])
  })

  it('lets a reader see the conflicts and refuses their settling', async () => {
    const { doc, plan } = titleConflict()
    const reader = localCollection(doc, { role: 'reader' })
    expect(reader.conflicts()).toHaveLength(1)
    await expect(reader.change([{ op: 'settle_conflict', map: 'documents', id: plan.id, key: 'title', value: 'Plan A' }])).rejects.toThrow('This account can only read that collection.')
  })

  it('moves a document whose title is in conflict without settling it, and renaming it settles the title', () => {
    const { doc, trips, plan } = titleConflict()
    makeContents(doc, [{ op: 'move_document', document: plan.id, in: trips.id }])
    expect(getListed(doc, plan.id)!.folder).toBe(trips.id)
    expect(readDocument(doc, plan.id)).not.toHaveProperty('title')
    makeContents(doc, [{ op: 'change_document', document: plan.id, title: 'Plan C' }])
    expect(contentsConflicts(doc)).toEqual([])
    expect(readDocument(doc, plan.id)).toMatchObject({ title: 'Plan C' })
    expect(readDocument(doc, plan.id)).not.toHaveProperty('unsettled')
  })
})

describe('changes made apart to a collection’s contents, exchanged', () => {
  for (const order of ['first', 'second'] as const) {
    it(`meet where one device moves a document to the top and another into a folder, the ${order} sending first`, () => {
      const { doc, trips, work, plan } = list()
      moveListed(doc, plan.id, 0, trips.id)
      const other = copyOf(doc)
      moveListed(doc, plan.id, 0, null)
      moveListed(other, plan.id, 0, work.id)
      exchange(doc, other, order)
      expect(read(other)).toBe(read(doc))
      expect([null, work.id]).toContain(getListed(doc, plan.id)!.folder)
    })

    it(`combine a rename of one document with a move of it, the ${order} sending first`, () => {
      const { doc, trips, plan } = list()
      const other = copyOf(doc)
      updateListed(doc, plan.id, { title: 'Plan A' })
      moveListed(other, plan.id, 0, trips.id)
      exchange(doc, other, order)
      expect(read(other)).toBe(read(doc))
      expect([titled(doc, plan.id), getListed(doc, plan.id)!.folder]).toEqual(['Plan A', trips.id])
    })

    it(`let a deletion stand over a rename made apart, the ${order} sending first`, () => {
      const { doc, plan } = list()
      const other = copyOf(doc)
      makeContents(doc, [{ op: 'delete_document', document: plan.id }], {}, { confirm: true })
      updateListed(other, plan.id, { title: 'Plan A' })
      exchange(doc, other, order)
      expect(getListed(doc, plan.id)).toBeNull()
      expect(read(other)).toBe(read(doc))
    })
  }
})
