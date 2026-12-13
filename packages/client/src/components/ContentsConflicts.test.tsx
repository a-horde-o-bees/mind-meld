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
import { ConflictMark, conflictedThings, ContentsConflictsDialog } from './ContentsConflicts'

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
    expect(shown).toContain('Document “Plan B” · title')
    for (const line of ['Plan A Ana Keep', 'Plan B Ben · showing now Keep', 'In “Trips” Ana Keep', 'In “Work” Ben · showing now Keep', 'In a folder that is gone Agent of Ben Keep']) expect(shown).toContain(line)
    expect(shown).toContain('Custom block “Board” · name\n Kanban Ana Keep\n Board Unknown · showing now Keep')
    expect(shown).toContain('Custom block “Board” · what it holds\n As Ana saved it Ana Keep\n As it is now Unknown · showing now Keep')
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
    expect(shown).toContain('Where it is now Unknown · showing now Keep')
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

  it.todo('marks a custom block and a custom template in conflict where each is listed, in the add menu’s custom blocks and the template picker')
})
