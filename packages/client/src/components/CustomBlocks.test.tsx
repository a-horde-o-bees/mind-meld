import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addBlock, changeBlock, getBlock } from '@mind-meld/core/collab/blocks'
import { channelOf } from '@mind-meld/core/collab/channel'
import { readingOf } from '@mind-meld/core/collab/reading'
import { saveBlock, liftBlock, listCustomBlocks, originOf, placeBlock, recordSavers, setOrigin, type CustomBlock } from '@mind-meld/core/collab/custom-blocks'
import { localCollection } from '@mind-meld/core/collab/collection-channel'
import { learn, nameWriter } from '../lib/writer-names'
import { CodeNotice, codeSaid, CustomBlockActions, CustomBlockName, ReachableCustomBlocks, savedOver, type CollectionCustomBlocks } from './CustomBlocks'
import { candidatesAt } from './UnsettledNames'
import { CONTENTS_PLACES } from '@mind-meld/core/collab/contents-conflicts'
import { addPlaceConflict } from '@mind-meld/core/collab/place-conflicts'

const learned = learn({}, [
  { userId: 'u-ana', name: 'Ana' },
  { userId: 'u-ben', name: 'Ben' },
])

function coded(script = "render('0')"): CustomBlock {
  const doc = new Y.Doc()
  return liftBlock(doc, addBlock(doc, { kind: 'code', name: 'Tally', script }).id).customBlock
}

/** A collection's list holding one custom block with code, written under number 1, which the room records as `writer`'s, or records nobody for. */
function collectionCustomBlocksWith(writer: string | null, me = 'u-ana', customBlock = coded()): CollectionCustomBlocks {
  const list = new Y.Doc()
  list.clientID = 1
  saveBlock(list, customBlock)
  if (writer !== null) recordSavers(list, () => writer)
  return { collection: 'c1', label: 'Household', list, room: 'collection_c1', canSave: true, me, entries: listCustomBlocks(list), listed: localCollection(list).customBlocks(), conflicts: [], nameOf: (writer) => nameWriter(writer, learned) }
}

/** A document holding a copy placed from the collection's custom block, and the notice drawn on it. */
function placed(collectionCustomBlocks: CollectionCustomBlocks) {
  const doc = new Y.Doc()
  const entry = collectionCustomBlocks.entries[0]!
  const [copy] = placeBlock(doc, entry.customBlock, {}, { from: { collection: collectionCustomBlocks.collection, block: entry.id, version: entry.version } })
  const notice = (reachable = [{ ...collectionCustomBlocks, entries: listCustomBlocks(collectionCustomBlocks.list) }]) => {
    const data = channelOf(doc)
    const reach = { doc, data, shown: readingOf(data) }
    return renderToStaticMarkup(
      <ReachableCustomBlocks.Provider value={reachable}>
        <CodeNotice reach={reach} block={getBlock(doc, copy!)!} />
      </ReachableCustomBlocks.Provider>,
    ).replace(/<[^>]+>/g, '')
  }
  return { doc, copy: copy!, notice }
}

describe('who saved a block with code', () => {
  it('is named on its copy as the room recorded them', () => {
    expect(placed(collectionCustomBlocksWith('u-ben')).notice()).toBe('Contains code, saved to Household by Ben. It runs apart from the app and reaches only the tables it is wired to.')
    expect(placed(collectionCustomBlocksWith('agent:u-ana')).notice()).toContain('saved to Household by Agent of Ana.')
  })

  it('leaves the warning out only for a copy of code the person looking was recorded saving themselves', () => {
    expect(placed(collectionCustomBlocksWith('u-ana')).notice()).toBe('')
    // Saved by her agent, it is not taken as hers.
    expect(placed(collectionCustomBlocksWith('agent:u-ana')).notice()).not.toBe('')
  })

  it('warns where an app wrote that the person looking saved it and the room recorded someone else', () => {
    const collectionCustomBlocks = collectionCustomBlocksWith('u-ben')
    const entry = collectionCustomBlocks.list.getMap<Y.Map<unknown>>('blocks').get(collectionCustomBlocks.entries[0]!.id)!
    entry.set('by', JSON.stringify({ id: 'u-ana', name: 'Ana' }))
    expect(placed(collectionCustomBlocks).notice()).toContain('by Ben.')
  })

  it('warns on code put under an origin that points at the person’s own custom block', () => {
    const collectionCustomBlocks = collectionCustomBlocksWith('u-ana')
    const { doc, copy, notice } = placed(collectionCustomBlocks)
    changeBlock(doc, copy, { script: 'render(1)' })
    expect(notice()).toContain('saved to Household by you.')
    // A coded block of someone else's given the same origin.
    const other = addBlock(doc, { kind: 'code', name: 'Other', script: 'render(2)' })
    setOrigin(doc, other.id, { ...originOf(doc, copy)!, pieces: [other.id] })
    const data = channelOf(doc)
    const markup = renderToStaticMarkup(
      <ReachableCustomBlocks.Provider value={[collectionCustomBlocks]}>
        <CodeNotice reach={{ doc, data, shown: readingOf(data) }} block={getBlock(doc, other.id)!} />
      </ReachableCustomBlocks.Provider>,
    )
    expect(markup).toContain('Contains code')
  })

  it('reads Unknown, and warns, where nobody was recorded saving it or that is not known yet', () => {
    expect(placed(collectionCustomBlocksWith(null)).notice()).toContain('saved to Household by Unknown.')
    expect(placed(collectionCustomBlocksWith('unknown')).notice()).toContain('saved to Household by Unknown.')
    // A copy of the person's own, while her collection's custom blocks are not at hand.
    expect(placed(collectionCustomBlocksWith('u-ana')).notice([])).toBe('Contains code, saved by Unknown. It runs apart from the app and reaches only the tables it is wired to.')
  })

  it('is "you" in the line a custom block is listed with, for the person who saved it', () => {
    expect(codeSaid(collectionCustomBlocksWith('u-ana'), 'u-ana')).toBe('Contains code, saved to Household by you. It runs apart from the app and reaches only the tables it is wired to.')
    expect(codeSaid(collectionCustomBlocksWith('u-ben'), 'u-ben')).toContain('by Ben.')
    expect(codeSaid(collectionCustomBlocksWith(null), undefined)).toContain('by Unknown.')
  })
})

describe('renaming a custom block where it is offered', () => {
  const actions = (canSave: boolean) => {
    const collectionCustomBlocks = { ...collectionCustomBlocksWith('u-ana'), canSave }
    return renderToStaticMarkup(<CustomBlockActions collectionCustomBlocks={collectionCustomBlocks} listed={collectionCustomBlocks.listed[0]!} onRename={() => {}} />)
  }

  it('is offered, beside deleting it, to someone who can change the collection it is saved to', () => {
    expect(actions(true)).toContain('aria-label="Rename the custom block Tally"')
    expect(actions(true)).toContain('title="Rename this custom block"')
    expect(actions(true)).toContain('aria-label="Delete the custom block Tally"')
  })

  it('is not offered to someone who can only read that collection', () => {
    expect(actions(false)).toBe('')
  })
})

describe('saving a block over a custom block', () => {
  it('keeps what the custom block is called, whatever the block saved over it is called', () => {
    const collectionCustomBlocks = collectionCustomBlocksWith('u-ana')
    const doc = new Y.Doc()
    const lifted = liftBlock(doc, addBlock(doc, { kind: 'code', name: 'Counter', script: 'render(1)' }).id).customBlock
    expect(savedOver(lifted, collectionCustomBlocks.entries[0]!, 'Counter')).toMatchObject({ name: 'Tally', blocks: [{ block: { name: 'Counter' } }] })
    const unnamed = liftBlock(doc, addBlock(doc, { kind: 'code', script: 'render(2)' }).id).customBlock
    expect(savedOver(unnamed, collectionCustomBlocks.entries[0]!, 'Code')).toMatchObject({ name: 'Tally', blocks: [{ block: { name: 'Tally' } }] })
  })

  it('names it anew from the block where its name is in conflict, never by the word that stands for it', () => {
    const collectionCustomBlocks = collectionCustomBlocksWith('u-ana')
    const doc = new Y.Doc()
    const lifted = liftBlock(doc, addBlock(doc, { kind: 'code', name: 'Counter', script: 'render(1)' }).id).customBlock
    const shownAs = { ...collectionCustomBlocks.entries[0]!, customBlock: { ...collectionCustomBlocks.entries[0]!.customBlock, name: 'Unsettled' } }
    expect(savedOver(lifted, shownAs, 'Counter', false)).toMatchObject({ name: 'Counter' })
  })
})

describe('a custom block whose name is in conflict, where it is listed', () => {
  it('shows every name it could settle to, one per line under one mark, and its name as it is otherwise', () => {
    const list = new Y.Doc()
    const saved = saveBlock(list, coded())
    addPlaceConflict(list, { map: 'blocks', id: saved.id, key: 'name' }, [{ value: 'Counter', by: 'u-ben' }], CONTENTS_PLACES)
    const contents = localCollection(list)
    const [listed] = contents.customBlocks()
    const shown = renderToStaticMarkup(<CustomBlockName listed={listed!} candidates={candidatesAt(contents.conflicts(), 'blocks', saved.id, 'name')} />)
    expect(shown).toContain('records__conflict')
    expect(shown.match(/unsettled-titles__one/g)).toHaveLength(2)
    expect(shown).toContain('aria-label="Unsettled: Counter or Tally"')
    expect(renderToStaticMarkup(<CustomBlockName listed={{ ...listed!, name: 'Tally', unsettled: undefined }} candidates={[]} />)).toBe('Tally')
  })
})
