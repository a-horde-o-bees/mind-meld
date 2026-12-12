import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addBlock, changeBlock, getBlock } from '@mind-meld/document/collab/blocks'
import { channelOf } from '@mind-meld/document/collab/channel'
import { readingOf } from '@mind-meld/document/collab/reading'
import { saveBlock, liftBlock, listSaved, originOf, placeBlock, recordSavers, setOrigin, type SavedBlock } from '@mind-meld/document/collab/saved-blocks'
import { learn, nameWriter } from '../lib/writer-names'
import { CodeNotice, codeSaid, SavedSets, type SavedSet } from './SavedBlocks'

const learned = learn({}, [
  { userId: 'u-ana', name: 'Ana' },
  { userId: 'u-ben', name: 'Ben' },
])

function coded(script = "render('0')"): SavedBlock {
  const doc = new Y.Doc()
  return liftBlock(doc, addBlock(doc, { kind: 'code', name: 'Tally', script }).id).saved
}

/** A collection's list holding one saved block with code, written under number 1, which the room records as `writer`'s, or records nobody for. */
function savedSetWith(writer: string | null, me = 'u-ana', saved = coded()): SavedSet {
  const list = new Y.Doc()
  list.clientID = 1
  saveBlock(list, saved)
  if (writer !== null) recordSavers(list, () => writer)
  return { collection: 'c1', label: 'Household', list, room: 'collection_c1', canSave: true, me, entries: listSaved(list), nameOf: (writer) => nameWriter(writer, learned) }
}

/** A document holding a copy placed from the saved set's saved block, and the notice drawn on it. */
function placed(savedSet: SavedSet) {
  const doc = new Y.Doc()
  const entry = savedSet.entries[0]!
  const [copy] = placeBlock(doc, entry.saved, {}, { from: { collection: savedSet.collection, block: entry.id, version: entry.version } })
  const notice = (savedSets = [{ ...savedSet, entries: listSaved(savedSet.list) }]) => {
    const data = channelOf(doc)
    const reach = { doc, data, shown: readingOf(data) }
    return renderToStaticMarkup(
      <SavedSets.Provider value={savedSets}>
        <CodeNotice reach={reach} block={getBlock(doc, copy!)!} />
      </SavedSets.Provider>,
    ).replace(/<[^>]+>/g, '')
  }
  return { doc, copy: copy!, notice }
}

describe('who saved a block with code', () => {
  it('is named on its copy as the room recorded them', () => {
    expect(placed(savedSetWith('u-ben')).notice()).toBe('Contains code, saved to Household by Ben. It runs apart from the app and reaches only the tables it is wired to.')
    expect(placed(savedSetWith('agent:u-ana')).notice()).toContain('saved to Household by Agent of Ana.')
  })

  it('leaves the warning out only for a copy of code the person looking was recorded saving themselves', () => {
    expect(placed(savedSetWith('u-ana')).notice()).toBe('')
    // Saved by her agent, it is not taken as hers.
    expect(placed(savedSetWith('agent:u-ana')).notice()).not.toBe('')
  })

  it('warns where an app wrote that the person looking saved it and the room recorded someone else', () => {
    const savedSet = savedSetWith('u-ben')
    const entry = savedSet.list.getMap<Y.Map<unknown>>('blocks').get(savedSet.entries[0]!.id)!
    entry.set('by', JSON.stringify({ id: 'u-ana', name: 'Ana' }))
    expect(placed(savedSet).notice()).toContain('by Ben.')
  })

  it('warns on code put under an origin that points at the person’s own saved block', () => {
    const savedSet = savedSetWith('u-ana')
    const { doc, copy, notice } = placed(savedSet)
    changeBlock(doc, copy, { script: 'render(1)' })
    expect(notice()).toContain('saved to Household by you.')
    // A coded block of someone else's given the same origin.
    const other = addBlock(doc, { kind: 'code', name: 'Other', script: 'render(2)' })
    setOrigin(doc, other.id, { ...originOf(doc, copy)!, pieces: [other.id] })
    const data = channelOf(doc)
    const markup = renderToStaticMarkup(
      <SavedSets.Provider value={[savedSet]}>
        <CodeNotice reach={{ doc, data, shown: readingOf(data) }} block={getBlock(doc, other.id)!} />
      </SavedSets.Provider>,
    )
    expect(markup).toContain('Contains code')
  })

  it('reads Unknown, and warns, where nobody was recorded saving it or that is not known yet', () => {
    expect(placed(savedSetWith(null)).notice()).toContain('saved to Household by Unknown.')
    expect(placed(savedSetWith('unknown')).notice()).toContain('saved to Household by Unknown.')
    // A copy of the person's own, while her collection's saved blocks are not at hand.
    expect(placed(savedSetWith('u-ana')).notice([])).toBe('Contains code, saved by Unknown. It runs apart from the app and reaches only the tables it is wired to.')
  })

  it('is "you" in the line a saved block is listed with, for the person who saved it', () => {
    expect(codeSaid(savedSetWith('u-ana'), 'u-ana')).toBe('Contains code, saved to Household by you. It runs apart from the app and reaches only the tables it is wired to.')
    expect(codeSaid(savedSetWith('u-ben'), 'u-ben')).toContain('by Ben.')
    expect(codeSaid(savedSetWith(null), undefined)).toContain('by Unknown.')
  })
})
