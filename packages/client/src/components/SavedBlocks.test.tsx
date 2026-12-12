import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addBlock, changeBlock, getBlock } from '@mind-meld/document/collab/blocks'
import { channelOf } from '@mind-meld/document/collab/channel'
import { readingOf } from '@mind-meld/document/collab/reading'
import { keepBlock, liftBlock, listKept, originOf, placeBlock, recordSavers, setOrigin, type SavedBlock } from '@mind-meld/document/collab/saved-blocks'
import { learn, nameWriter } from '../lib/writer-names'
import { CodeNotice, codeSaid, Shelves, type Shelf } from './SavedBlocks'

const learned = learn({}, [
  { userId: 'u-ana', name: 'Ana' },
  { userId: 'u-ben', name: 'Ben' },
])

function coded(script = "render('0')"): SavedBlock {
  const doc = new Y.Doc()
  return liftBlock(doc, addBlock(doc, { kind: 'code', name: 'Tally', script }).id).saved
}

/** A collection's index holding one saved block with code, written under number 1, which the room records as `sender`'s, or records nobody for. */
function shelfWith(sender: string | null, me = 'u-ana', saved = coded()): Shelf {
  const index = new Y.Doc()
  index.clientID = 1
  keepBlock(index, saved)
  if (sender !== null) recordSavers(index, () => sender)
  return { collection: 'c1', label: 'Household', index, room: 'index_c1', canSave: true, me, kept: listKept(index), nameOf: (writer) => nameWriter(writer, learned) }
}

/** A document holding a copy placed from the shelf's saved block, and the notice drawn on it. */
function placed(shelf: Shelf) {
  const doc = new Y.Doc()
  const kept = shelf.kept[0]!
  const [copy] = placeBlock(doc, kept.saved, {}, { from: { collection: shelf.collection, block: kept.id, version: kept.version } })
  const notice = (shelves = [{ ...shelf, kept: listKept(shelf.index) }]) => {
    const data = channelOf(doc)
    const reach = { doc, data, shown: readingOf(data) }
    return renderToStaticMarkup(
      <Shelves.Provider value={shelves}>
        <CodeNotice reach={reach} block={getBlock(doc, copy!)!} />
      </Shelves.Provider>,
    ).replace(/<[^>]+>/g, '')
  }
  return { doc, copy: copy!, notice }
}

describe('who saved a block with code', () => {
  it('is named on its copy as the room recorded them', () => {
    expect(placed(shelfWith('u-ben')).notice()).toBe('Contains code, saved to Household by Ben. It runs apart from the app and reaches only the tables it is wired to.')
    expect(placed(shelfWith('agent:u-ana')).notice()).toContain('saved to Household by Agent of Ana.')
  })

  it('leaves the warning out only for a copy of code the person looking was recorded saving themselves', () => {
    expect(placed(shelfWith('u-ana')).notice()).toBe('')
    // Saved by her agent, it is not taken as hers.
    expect(placed(shelfWith('agent:u-ana')).notice()).not.toBe('')
  })

  it('warns where an app wrote that the person looking saved it and the room recorded someone else', () => {
    const shelf = shelfWith('u-ben')
    const entry = shelf.index.getMap<Y.Map<unknown>>('blocks').get(shelf.kept[0]!.id)!
    entry.set('by', JSON.stringify({ id: 'u-ana', name: 'Ana' }))
    expect(placed(shelf).notice()).toContain('by Ben.')
  })

  it('warns on code put under an origin that points at the person’s own saved block', () => {
    const shelf = shelfWith('u-ana')
    const { doc, copy, notice } = placed(shelf)
    changeBlock(doc, copy, { script: 'render(1)' })
    expect(notice()).toContain('saved to Household by you.')
    // A coded block of someone else's given the same origin.
    const other = addBlock(doc, { kind: 'code', name: 'Other', script: 'render(2)' })
    setOrigin(doc, other.id, { ...originOf(doc, copy)!, pieces: [other.id] })
    const data = channelOf(doc)
    const markup = renderToStaticMarkup(
      <Shelves.Provider value={[shelf]}>
        <CodeNotice reach={{ doc, data, shown: readingOf(data) }} block={getBlock(doc, other.id)!} />
      </Shelves.Provider>,
    )
    expect(markup).toContain('Contains code')
  })

  it('reads Unknown, and warns, where nobody was recorded saving it or that is not known yet', () => {
    expect(placed(shelfWith(null)).notice()).toContain('saved to Household by Unknown.')
    expect(placed(shelfWith('unknown')).notice()).toContain('saved to Household by Unknown.')
    // A copy of the person's own, while her collection's saved blocks are not at hand.
    expect(placed(shelfWith('u-ana')).notice([])).toBe('Contains code, saved by Unknown. It runs apart from the app and reaches only the tables it is wired to.')
  })

  it('is "you" in the line a saved block is listed with, for the person who saved it', () => {
    expect(codeSaid(shelfWith('u-ana'), 'u-ana')).toBe('Contains code, saved to Household by you. It runs apart from the app and reaches only the tables it is wired to.')
    expect(codeSaid(shelfWith('u-ben'), 'u-ben')).toContain('by Ben.')
    expect(codeSaid(shelfWith(null), undefined)).toContain('by Unknown.')
  })
})
