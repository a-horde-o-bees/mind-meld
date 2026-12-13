import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { ContentsReplay, type CollectionHistoryDifference } from './collection-history'
import { createFolder, listDocument, moveListed } from './collection-list'
import { makeContents } from './contents'
import { CONTENTS_PLACES, settleContentsConflict } from './contents-conflicts'
import { addPlaceConflict } from './place-conflicts'
import { recordSavers, type CustomBlock } from './custom-blocks'

const block = (name: string, text = 'Hello'): CustomBlock => ({ name, blocks: [{ id: 'b1', in: null, block: { kind: 'text' } as CustomBlock['blocks'][number]['block'], text }], slots: [] })

/** A collection's list, each change to it replayed as the step a room would store. */
function list(oldest?: Y.Doc) {
  const doc = new Y.Doc()
  if (oldest) Y.applyUpdate(doc, Y.encodeStateAsUpdate(oldest))
  const replay = new ContentsReplay(oldest ? Y.encodeStateAsUpdate(oldest) : new Uint8Array())
  const step = (change: () => void): CollectionHistoryDifference[] => {
    const before = Y.encodeStateVector(doc)
    change()
    return replay.step(Y.encodeStateAsUpdate(doc, before))
  }
  const make = (changes: unknown[]) => step(() => makeContents(doc, changes, {}, { confirm: true }))
  return { doc, replay, step, make }
}

const idOf = (doc: Y.Doc, map: string, title: string) => [...doc.getMap<Y.Map<unknown>>(map)].find(([, entry]) => entry.get('title') === title)![0]

describe('a step of a collection’s list, read as the differences it made', () => {
  it('reads a document added, renamed, given another icon, moved into a folder, moved among its siblings and deleted, each before beside after', () => {
    const { doc, make } = list()
    expect(make([{ op: 'add_folder', title: 'Trips' }])).toMatchObject([{ thing: 'folder', name: 'Trips', change: 'added', after: { name: 'Trips', place: { folder: null, title: null } } }])
    const trips = idOf(doc, 'folders', 'Trips')
    expect(make([{ op: 'add_document', title: 'Plan' }])).toEqual([{ thing: 'document', id: idOf(doc, 'documents', 'Plan'), name: 'Plan', change: 'added', after: { name: 'Plan', icon: '🗂️', place: { folder: null, title: null } } }])
    const plan = idOf(doc, 'documents', 'Plan')
    expect(make([{ op: 'change_document', document: plan, title: 'Packing' }])).toEqual([{ thing: 'document', id: plan, name: 'Packing', change: 'renamed', before: 'Plan', after: 'Packing' }])
    expect(make([{ op: 'change_document', document: plan, icon: '🧳' }])).toEqual([{ thing: 'document', id: plan, name: 'Packing', change: 'icon', before: '🗂️', after: '🧳' }])
    expect(make([{ op: 'move_document', document: plan, in: trips }])).toEqual([{ thing: 'document', id: plan, name: 'Packing', change: 'moved', before: { folder: null, title: null }, after: { folder: trips, title: 'Trips' } }])
    make([{ op: 'add_document', title: 'Tickets', in: trips }, { op: 'add_document', title: 'Hotels', in: trips }])
    expect(make([{ op: 'move_document', document: plan, index: 1 }])).toEqual([{ thing: 'document', id: plan, name: 'Packing', change: 'reordered', place: { folder: trips, title: 'Trips' }, between: ['Tickets', 'Hotels'] }])
    expect(make([{ op: 'delete_document', document: plan }])).toEqual([{ thing: 'document', id: plan, name: 'Packing', change: 'deleted', before: { name: 'Packing', icon: '🧳', place: { folder: trips, title: 'Trips' } } }])
  })

  it('reads a folder renamed, moved and deleted, and what was in it moving up to where it was', () => {
    const { doc, make } = list()
    make([{ op: 'add_folder', title: 'Trips' }, { op: 'add_folder', title: 'Work' }])
    const [trips, work] = [idOf(doc, 'folders', 'Trips'), idOf(doc, 'folders', 'Work')]
    make([{ op: 'add_document', title: 'Plan', in: trips }])
    expect(make([{ op: 'change_folder', folder: trips, title: 'Travel' }])).toEqual([{ thing: 'folder', id: trips, name: 'Travel', change: 'renamed', before: 'Trips', after: 'Travel' }])
    expect(make([{ op: 'move_folder', folder: trips, in: work }])).toEqual([{ thing: 'folder', id: trips, name: 'Travel', change: 'moved', before: { folder: null, title: null }, after: { folder: work, title: 'Work' } }])
    const plan = idOf(doc, 'documents', 'Plan')
    expect(make([{ op: 'delete_folder', folder: trips }])).toEqual([
      { thing: 'folder', id: trips, name: 'Travel', change: 'deleted', before: { name: 'Travel', place: { folder: work, title: 'Work' } } },
      { thing: 'document', id: plan, name: 'Plan', change: 'moved', before: { folder: trips, title: 'Travel' }, after: { folder: work, title: 'Work' } },
    ])
  })

  it('reads a template saved and deleted, and a block saved, saved over, renamed and deleted', () => {
    const { doc, step, make } = list()
    step(() => doc.getMap<Y.Map<unknown>>('templates').set('t1', new Y.Map(Object.entries({ title: 'Weekly', icon: '📅', base: 'table', structure: '{}', order: 'a0' }))))
    expect(make([{ op: 'delete_custom_template', custom_template: 't1' }])).toEqual([{ thing: 'template', id: 't1', name: 'Weekly', change: 'deleted', before: { name: 'Weekly', icon: '📅' } }])
    const saved = make([{ op: 'save_custom_block', block: block('Board') }])
    const id = saved[0]!.id
    expect(saved).toEqual([{ thing: 'block', id, name: 'Board', change: 'added', after: { name: 'Board' } }])
    expect(make([{ op: 'save_over_custom_block', custom_block: id, block: block('Board', 'Changed') }])).toEqual([{ thing: 'block', id, name: 'Board', change: 'saved_over', before: 'Board', after: 'Board' }])
    expect(make([{ op: 'save_over_custom_block', custom_block: id, block: block('Big board', 'Changed') }])).toEqual([{ thing: 'block', id, name: 'Big board', change: 'renamed', before: 'Board', after: 'Big board' }])
    expect(make([{ op: 'delete_custom_block', custom_block: id }])).toEqual([{ thing: 'block', id, name: 'Big board', change: 'deleted', before: { name: 'Big board' } }])
  })

  it('reads a custom block renamed as a change of its name alone, and a conflict on its name or on what it holds as one on that part', () => {
    const { doc, step, make } = list()
    const id = make([{ op: 'save_custom_block', block: block('Board') }])[0]!.id
    expect(make([{ op: 'change_custom_block', custom_block: id, name: 'Kanban' }])).toEqual([{ thing: 'block', id, name: 'Kanban', change: 'renamed', before: 'Board', after: 'Kanban' }])
    expect(make([{ op: 'save_over_custom_block', custom_block: id, block: block('Kanban', 'Changed') }])).toEqual([{ thing: 'block', id, name: 'Kanban', change: 'saved_over', before: 'Kanban', after: 'Kanban' }])
    expect(step(() => addPlaceConflict(doc, { map: 'blocks', id, key: 'name' }, [{ value: 'Tasks', by: 'ana' }], CONTENTS_PLACES))).toEqual([
      // Called "Unsettled" while its name is in conflict.
      { thing: 'block', id, name: 'Unsettled', change: 'conflict_kept', part: 'name', candidates: [{ value: 'Tasks', by: 'ana' }, { value: 'Kanban', by: 'unknown' }] },
    ])
    expect(make([{ op: 'change_custom_block', custom_block: id, name: 'Tasks' }])).toContainEqual({ thing: 'block', id, name: 'Tasks', change: 'conflict_settled', part: 'name', kept: { value: 'Tasks', by: 'ana' }, candidates: [{ value: 'Tasks', by: 'ana' }, { value: 'Kanban', by: 'unknown' }] })
    const other = JSON.stringify({ blocks: block('', 'Other').blocks, slots: [] })
    expect(step(() => addPlaceConflict(doc, { map: 'blocks', id, key: 'block' }, [{ value: other, by: 'ben' }], CONTENTS_PLACES))).toMatchObject([{ change: 'conflict_kept', part: 'block', candidates: [{ value: 'Another version', by: 'ben' }, { value: 'Another version', by: 'unknown' }] }])
    expect(make([{ op: 'save_over_custom_block', custom_block: id, block: block('Tasks', 'Again') }])).toEqual([
      { thing: 'block', id, name: 'Tasks', change: 'saved_over', before: 'Tasks', after: 'Tasks' },
      expect.objectContaining({ change: 'conflict_settled', part: 'block' }),
    ])
  })

  it('reads nothing for what nobody would call a change: who the room recorded saving a block', () => {
    const { doc, step, make } = list()
    make([{ op: 'save_custom_block', block: block('Board') }])
    expect(step(() => recordSavers(doc, () => 'ana'))).toEqual([])
  })

  it('reads only the steps after the oldest state kept, which no step made', () => {
    const oldest = new Y.Doc()
    listDocument(oldest, 'document', 'Plan', 'ana')
    const { doc, make } = list(oldest)
    expect(make([{ op: 'change_document', document: idOf(doc, 'documents', 'Plan'), title: 'Packing' }])).toMatchObject([{ change: 'renamed', before: 'Plan', after: 'Packing' }])
  })

  it('reads what a day folded into one step made overall: a thing added and deleted within it, nothing', () => {
    const { doc, replay } = list()
    const updates: Uint8Array[] = []
    doc.on('update', (update: Uint8Array) => updates.push(update))
    makeContents(doc, [{ op: 'add_document', title: 'Draft' }])
    makeContents(doc, [{ op: 'add_document', title: 'Kept' }])
    makeContents(doc, [{ op: 'change_document', document: idOf(doc, 'documents', 'Kept'), title: 'Kept for good' }])
    makeContents(doc, [{ op: 'delete_document', document: idOf(doc, 'documents', 'Draft') }], {}, { confirm: true })
    expect(replay.step(Y.mergeUpdates(updates))).toMatchObject([{ thing: 'document', name: 'Kept for good', change: 'added', after: { name: 'Kept for good' } }])
  })

  it('reads two renames made apart, the conflict the room kept between them with each writer, and its settling with whose was kept', () => {
    const { doc, replay } = list()
    const room = (change: () => void) => {
      const before = Y.encodeStateVector(doc)
      change()
      return replay.step(Y.encodeStateAsUpdate(doc, before))
    }
    room(() => makeContents(doc, [{ op: 'add_document', title: 'Plan' }]))
    const plan = idOf(doc, 'documents', 'Plan')
    const [ana, ben] = [new Y.Doc(), new Y.Doc()]
    for (const device of [ana, ben]) Y.applyUpdate(device, Y.encodeStateAsUpdate(doc))
    makeContents(ana, [{ op: 'change_document', document: plan, title: 'Packing' }])
    makeContents(ben, [{ op: 'change_document', document: plan, title: 'Luggage' }])
    const first = room(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(ana, Y.encodeStateVector(doc))))
    expect(first).toMatchObject([{ change: 'renamed', before: 'Plan', after: 'Packing' }])
    room(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(ben, Y.encodeStateVector(doc))))
    const kept = room(() =>
      addPlaceConflict(doc, { map: 'documents', id: plan, key: 'title' }, [{ value: 'Packing', by: 'ana' }, { value: 'Luggage', by: 'ben' }], CONTENTS_PLACES),
    )
    expect(kept).toEqual([{ thing: 'document', id: plan, name: expect.any(String), change: 'conflict_kept', part: 'name', candidates: [{ value: 'Packing', by: 'ana' }, { value: 'Luggage', by: 'ben' }] }])
    const settled = room(() => settleContentsConflict(doc, { map: 'documents', id: plan, key: 'title' }, 'Luggage'))
    expect(settled).toContainEqual({ thing: 'document', id: plan, name: 'Luggage', change: 'conflict_settled', part: 'name', kept: { value: 'Luggage', by: 'ben' }, candidates: [{ value: 'Packing', by: 'ana' }, { value: 'Luggage', by: 'ben' }] })
  })

  it('names a thing whose name is in conflict "Unsettled", in its own lines and in the lines that name it as a place or a neighbour', () => {
    const { doc, replay } = list()
    const trips = createFolder(doc, 'Trips')
    const plan = listDocument(doc, 'document', 'Plan', 'ana')
    listDocument(doc, 'document', 'Notes', 'ana')
    replay.step(Y.encodeStateAsUpdate(doc))
    const step = (change: () => void) => {
      const before = Y.encodeStateVector(doc)
      change()
      return replay.step(Y.encodeStateAsUpdate(doc, before))
    }
    expect(step(() => addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'title' }, [{ value: 'Plan A', by: 'ana' }, { value: 'Plan B', by: 'ben' }], CONTENTS_PLACES))).toMatchObject([{ name: 'Unsettled', change: 'conflict_kept' }])
    expect(step(() => addPlaceConflict(doc, { map: 'folders', id: trips.id, key: 'title' }, [{ value: 'Trips', by: 'ana' }, { value: 'Travel', by: 'ben' }], CONTENTS_PLACES))).toMatchObject([{ name: 'Unsettled', change: 'conflict_kept' }])
    expect(step(() => moveListed(doc, idOf(doc, 'documents', 'Notes'), 0, trips.id))).toMatchObject([{ name: 'Notes', change: 'moved', after: { folder: trips.id, title: 'Unsettled' } }])
    expect(step(() => moveListed(doc, idOf(doc, 'documents', 'Notes'), 0, null))).toMatchObject([{ name: 'Notes', change: 'moved', before: { title: 'Unsettled' } }])
    expect(step(() => moveListed(doc, idOf(doc, 'documents', 'Notes'), 99, null))).toMatchObject([{ change: 'reordered', between: ['Unsettled', null] }])
    expect(replay.calledNow(plan.id)).toBe('Unsettled')
  })

  it('reads a folder in conflict by its title, and the top of the collection as such', () => {
    const { doc, replay } = list()
    const trips = createFolder(doc, 'Trips')
    const plan = listDocument(doc, 'document', 'Plan', 'ana')
    replay.step(Y.encodeStateAsUpdate(doc))
    const before = Y.encodeStateVector(doc)
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'folder' }, [{ value: trips.id, by: 'ana' }, { value: null, by: 'ben' }], CONTENTS_PLACES)
    expect(replay.step(Y.encodeStateAsUpdate(doc, before))).toMatchObject([{ change: 'conflict_kept', part: 'place', candidates: [{ value: 'Trips', by: 'ana' }, { value: 'Top of the collection', by: 'ben' }] }])
  })

  it('remembers what a document and a folder were last called, after they are gone', () => {
    const { doc, replay, make } = list()
    make([{ op: 'add_document', title: 'Plan' }])
    const plan = idOf(doc, 'documents', 'Plan')
    make([{ op: 'delete_document', document: plan }])
    expect(replay.calledNow(plan)).toBe('Plan')
  })
})
