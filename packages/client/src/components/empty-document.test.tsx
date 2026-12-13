import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { hasStructure } from '@mind-meld/core/collab/blocks'
import { channelOf } from '@mind-meld/core/collab/channel'
import { readingOf } from '@mind-meld/core/collab/reading'
import { offers } from '@mind-meld/core/collab/structure-source'
import { ReadOnlyProvider } from '../collab/read-only'
import { AllBlocks } from './BlocksEditor'
import { Editing, EditButton, NothingYet } from './RecordsView'
import { StructurePanel } from './StructurePanel'

const text = (markup: string) => markup.replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'")
const buttons = (markup: string) => [...markup.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(([, attributes, inside]) => ({ label: text(inside!), disabled: / disabled=""/.test(attributes!) }))

/** A document's header button and what it shows, as someone who can change it, or with `reader` only read it, sees them. */
function seen(page: ReactNode, reader = false): { said: string; edit: string[] } {
  const markup = renderToStaticMarkup(
    <ReadOnlyProvider value={reader}>
      <EditButton editing={false} onToggle={() => {}} />
      {page}
    </ReadOnlyProvider>,
  )
  return { said: text(markup.replace(/<button[^>]*>.*?<\/button>/g, '')), edit: buttons(markup).map((button) => button.label) }
}

describe('a document that holds nothing', () => {
  it('says so once synced, offering Edit to whoever can change it and only the line to a reader', () => {
    expect(seen(<NothingYet synced />)).toEqual({ said: 'This document holds nothing yet. Choose Edit to add to it.', edit: ['Edit'] })
    expect(seen(<NothingYet synced />, true)).toEqual({ said: 'This document holds nothing yet.', edit: [] })
  })

  it('says it is checking until this device knows it has the whole document', () => {
    expect(seen(<NothingYet synced={false} />).said).toBe('Checking for the latest version…')
    expect(seen(<NothingYet synced={false} />, true).said).toBe('Checking for the latest version…')
  })

  it('in edit mode says where its first table and block are added, and takes a table then a block through the channel', () => {
    const doc = new Y.Doc()
    const data = channelOf(doc)
    expect(
      text(
        renderToStaticMarkup(
          <Editing.Provider value>
            <NothingYet synced />
          </Editing.Provider>,
        ),
      ),
    ).toBe('This document holds nothing yet. Add a table under Structure, then a block under All blocks to show it. A block of words needs no table.')

    expect(buttons(renderToStaticMarkup(<StructurePanel doc={doc} />))).toContainEqual({ label: '+ Table', disabled: false })
    const all = () => renderToStaticMarkup(<AllBlocks reach={{ doc, data, shown: readingOf(data) }} onOpen={() => {}} />)
    expect(buttons(all())).toContainEqual({ label: '+ Block', disabled: false })
    // Until there is a table, a block of records has nothing to show, so only the blocks that need none are offered.
    expect(offers(readingOf(data), null).map((offer) => offer.kind)).toEqual(['text', 'stack', 'tabs', 'columns', 'code'])

    data.change([{ op: 'add_table', name: 'New table' }])
    const table = offers(readingOf(data), null).find((offer) => offer.kind === 'table')!
    expect(table).toBeDefined()
    data.change([{ op: 'add_block', block: table.block, in: null }])
    expect(hasStructure(doc)).toBe(true)
    expect(text(all())).toContain('New table')
  })
})
