import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { localCollection } from '@mind-meld/core/collab/collection-channel'
import { createFolder, listDocument, moveListed, updateListed } from '@mind-meld/core/collab/collection-list'
import { CONTENTS_PLACES } from '@mind-meld/core/collab/contents-conflicts'
import { addPlaceConflict } from '@mind-meld/core/collab/place-conflicts'
import { heldOf, saveBlock, type CustomBlock } from '@mind-meld/core/collab/custom-blocks'
import { learn, nameWriter } from '../lib/writer-names'
import { conflictedIds } from '../collab/contents'
import { CONTENTS_CONFLICT_NOTE, ConflictMark, conflictedThings, ContentsConflictsDialog } from './ContentsConflicts'
import { treeOf } from './CollectionTree'
import { UnsettledCustomBlockOffer, unsettledCustomBlockSaid } from './CustomBlocks'
import { CustomTemplateItem } from './NewDocumentMenu'
import { candidatesAt, shownTitle, ShownIcon, StackedTitles } from './UnsettledNames'

const text = (markup: string) => markup.replace(/<\/(div|section|h3|p)>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').replace(/ \n/g, '\n').trim()
const learned = learn({}, [{ userId: 'u-ana', name: 'Ana' }, { userId: 'u-ben', name: 'Ben' }])
const nameOf = (writer: string) => nameWriter(writer, learned)
const block = (name: string, words: string): CustomBlock => ({ name, blocks: [{ id: 'b1', in: null, block: { kind: 'text' } as CustomBlock['blocks'][number]['block'], text: words }], slots: [] })

/** A collection's list where Ana and Ben renamed a document, moved it into two folders, and renamed a custom block and saved it over two ways. */
function argued() {
  const doc = new Y.Doc()
  const trips = createFolder(doc, 'Trips')
  const work = createFolder(doc, 'Work')
  const plan = listDocument(doc, 'document', 'Plan B', 'u-ana')
  moveListed(doc, plan.id, 0, work.id)
  const customBlock = saveBlock(doc, block('Board', 'From Ben'))
  addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'title' }, [{ value: 'Plan A', by: 'u-ana' }, { value: 'Plan B', by: 'u-ben' }], CONTENTS_PLACES)
  addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'folder' }, [{ value: trips.id, by: 'u-ana' }, { value: work.id, by: 'u-ben' }, { value: 'gone', by: 'agent:u-ben' }], CONTENTS_PLACES)
  addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'order' }, [{ value: 'Zz', by: 'u-ana' }], CONTENTS_PLACES)
  addPlaceConflict(doc, { map: 'blocks', id: customBlock.id, key: 'name' }, [{ value: 'Kanban', by: 'u-ana' }], CONTENTS_PLACES)
  addPlaceConflict(doc, { map: 'blocks', id: customBlock.id, key: 'block' }, [{ value: heldOf(block('Board', 'From Ana')), by: 'u-ana' }], CONTENTS_PLACES)
  return { doc, trips, work, plan, customBlock }
}

const dialog = (doc: Y.Doc, readOnly: boolean) => {
  const contents = localCollection(doc, { role: readOnly ? 'reader' : 'editor' })
  return text(renderToStaticMarkup(<ContentsConflictsDialog things={conflictedThings(contents, contents.conflicts(), nameOf)} readOnly={readOnly} pointed="" onClose={() => {}} />))
}

describe('the conflicts of a collection’s contents', () => {
  it('shows each candidate as what it is and who wrote it by name, and where a thing sits by the folder’s title', () => {
    const { doc } = argued()
    const shown = dialog(doc, false)
    expect(shown).toContain('Document “Unsettled” · title')
    for (const line of ['Plan A Ana Keep', 'Plan B Ben Keep', 'In “Trips” Ana Keep', 'In “Work” Ben Keep', 'In a folder that is gone Agent of Ben Keep']) expect(shown).toContain(line)
    expect(shown).toContain('Custom block “Unsettled” · name\n Kanban Ana Keep\n Board Unknown Keep')
    expect(shown).toContain('Custom block “Unsettled” · what it holds\n As Ana saved it Ana Keep\n Another version Unknown Keep')
    // None of the candidates is shown as holding meanwhile.
    expect(shown).not.toContain('showing now')
    expect(shown).toContain('These were changed at the same time, each without seeing the other. Keep the one that should stand.')
    expect(shown).not.toContain('stands until')
    // Where it sits among a folder's documents goes with which folder it is in.
    expect(shown).not.toContain('position')
    expect(shown).not.toContain('@')
  })

  it('offers a reader the candidates and no way to keep one', () => {
    const { doc } = argued()
    const shown = dialog(doc, true)
    expect(shown).toContain('Plan A Ana')
    expect(shown).not.toContain('Keep')
  })

  it('keeps the candidate an editor keeps, settling where a thing sits whole', async () => {
    const { doc, plan, trips } = argued()
    const contents = localCollection(doc)
    const things = conflictedThings(contents, contents.conflicts(), nameOf)
    const title = things[0]!.parts.find((part) => part.key === 'title')!
    await title.candidates.find((each) => each.label === 'Plan A')!.keep()
    const place = conflictedThings(contents, contents.conflicts(), nameOf)[0]!.parts.find((part) => part.key === 'folder')!
    await place.candidates.find((each) => each.label === 'In “Trips”')!.keep()
    expect(contents.document(plan.id)).toMatchObject({ title: 'Plan A', folder: trips.id })
    expect(contents.conflicts().map((each) => each.map)).toEqual(['blocks', 'blocks'])
  })

  it('says a position is where its writer put it, where no folder is in conflict', () => {
    const doc = new Y.Doc()
    const plan = listDocument(doc, 'document', 'Plan', 'u-ana')
    listDocument(doc, 'document', 'Notes', 'u-ana')
    updateListed(doc, plan.id, {})
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'order' }, [{ value: 'Zz', by: 'u-ana' }], CONTENTS_PLACES)
    const shown = dialog(doc, false)
    expect(shown).toContain('Document “Plan” · position')
    expect(shown).toContain('Where Ana put it Ana Keep')
    expect(shown).toContain('Somewhere else Unknown Keep')
  })

  it('marks each document and folder with something in conflict, by its name, as a conflict is marked in a document', () => {
    const { doc, plan } = argued()
    const contents = localCollection(doc)
    const conflicted = conflictedIds(contents.conflicts())
    expect([...conflicted]).toEqual([plan.id])
    const mark = renderToStaticMarkup(<ConflictMark name="Plan B" onOpen={() => {}} />)
    expect(mark).toContain('aria-label="Plan B: in conflict"')
    expect(mark).toContain('records__unsettled')
  })

  it('says what to do of a thing in conflict, and never that what shows stands', () => {
    for (const said of [CONTENTS_CONFLICT_NOTE, unsettledCustomBlockSaid('Household'), text(renderToStaticMarkup(<CustomTemplateItem template={{ id: 't1', base: 'table', order: 'a0', unsettled: ['title', 'icon', 'structure'] }} onPick={() => {}} onDelete={() => {}} />))]) {
      expect(said).not.toContain('stands until')
      expect(said).not.toContain('by different users')
    }
    expect(CONTENTS_CONFLICT_NOTE).toBe('Changed at the same time, each without seeing the other. Keep the one that should stand.')
  })

  it('lists a custom block in conflict where it is listed, marked unsettled with nothing of either version, pointing to the collection’s conflicts', () => {
    const { doc, customBlock } = argued()
    expect(localCollection(doc).customBlocks()).toEqual([{ id: customBlock.id, version: customBlock.version, order: customBlock.order, unsettled: ['name', 'customBlock'] }])
    const offer = renderToStaticMarkup(<UnsettledCustomBlockOffer label="Household" called="Board" onChosen={() => {}} />)
    expect(text(offer)).toBe('Board ⚠ Unsettled')
    expect(offer).toContain('records__unsettled')
    expect(offer).toContain('in the conflicts of Household in the sidebar before placing it')
    expect(offer).not.toContain('From Ana')
    expect(offer).not.toContain('From Ben')
  })

  it('lists a custom template in conflict where it is listed, marked unsettled, with what is in conflict left out', () => {
    const marked = renderToStaticMarkup(<CustomTemplateItem template={{ id: 't1', base: 'table', order: 'a0', icon: '🧺', unsettled: ['title'] }} onPick={() => {}} onDelete={() => {}} />)
    expect(text(marked)).toBe('🧺 ⚠ Unsettled ✕')
    expect(marked).toContain('in the collection’s conflicts in the sidebar before starting from it')
    const settled = renderToStaticMarkup(<CustomTemplateItem template={{ id: 't1', base: 'table', order: 'a0', icon: '🧺', title: 'Weekly', structure: '{}' }} onPick={() => {}} onDelete={() => {}} />)
    expect(text(settled)).toBe('🧺 Weekly ✕')
    expect(settled).not.toContain('records__unsettled')
  })
})

describe('a document or folder whose title, icon or place is in conflict, in the sidebar', () => {
  it('shows every candidate title, one per line, and an unsettled mark in the icon’s place', () => {
    const { doc, plan } = argued()
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'icon' }, [{ value: '🍎', by: 'u-ana' }], CONTENTS_PLACES)
    const contents = localCollection(doc)
    const titles = candidatesAt(contents.conflicts(), 'documents', plan.id, 'title')
    expect(titles).toEqual(['Plan A', 'Plan B'])
    const stacked = renderToStaticMarkup(<StackedTitles candidates={titles} />)
    expect(stacked.match(/unsettled-titles__one/g)).toHaveLength(2)
    expect(stacked).toContain('aria-label="Unsettled: Plan A or Plan B"')
    const icon = renderToStaticMarkup(<ShownIcon thing={contents.document(plan.id)!} />)
    expect(icon).toContain('records__unsettled')
    expect(icon).not.toContain('🗂')
    expect(shownTitle(contents.document(plan.id)!)).toBe('Unsettled')
  })

  it('lists a document or folder whose place is in conflict in a group of its own at the top, with what is under it, and nowhere else', () => {
    const doc = new Y.Doc()
    const trips = createFolder(doc, 'Trips')
    const work = createFolder(doc, 'Work', trips.id)
    const inside = listDocument(doc, 'document', 'Inside', 'u-ana', work.id)
    const plan = listDocument(doc, 'document', 'Plan', 'u-ana', trips.id)
    const kept = listDocument(doc, 'document', 'Kept', 'u-ana')
    addPlaceConflict(doc, { map: 'folders', id: work.id, key: 'parent' }, [{ value: null, by: 'u-ana' }], CONTENTS_PLACES)
    addPlaceConflict(doc, { map: 'documents', id: plan.id, key: 'order' }, [{ value: 'Zz', by: 'u-ana' }], CONTENTS_PLACES)
    const tree = treeOf(localCollection(doc))
    expect(tree.children.get('root')).toEqual(['unsettled', trips.id, kept.id])
    expect(tree.children.get('unsettled')).toEqual([work.id, plan.id])
    expect(tree.children.get(trips.id)).toEqual([])
    expect(tree.children.get(work.id)).toEqual([inside.id])
  })

  it('draws a collection with no conflicts as before: no group of its own, every icon and title as stored', () => {
    const doc = new Y.Doc()
    const trips = createFolder(doc, 'Trips')
    const plan = listDocument(doc, 'document', 'Plan', 'u-ana', trips.id)
    const tree = treeOf(localCollection(doc))
    expect(tree.children.get('root')).toEqual([trips.id])
    expect(tree.nodes.has('unsettled')).toBe(false)
    expect(renderToStaticMarkup(<ShownIcon thing={localCollection(doc).document(plan.id)!} />)).toBe('<span aria-hidden="true">🗂️</span>')
  })
})
