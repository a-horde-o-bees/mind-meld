import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { channelOf } from '@mind-meld/document/collab/channel'
import { DOCUMENT_FULL } from '@mind-meld/document/collab/fullness'
import { applyChanges, NoRoom } from '@mind-meld/document/collab/operations'
import { readingOf } from '@mind-meld/document/collab/reading'
import { NO_WATCH, RoomProvider, type RoomWatch } from '../collab/fullness'
import { Refused } from '../lib/saving'
import { AddBlock } from './BlocksEditor'
import { restored } from './HistoryView'
import { StructurePanel } from './StructurePanel'

const FULL: RoomWatch = { ...NO_WATCH, current: () => ({ kind: 'document-full', bytes: 1, limit: 1 }), refusal: (reason) => new Refused(reason, null) }

/** A document with one table and one field. */
function structured() {
  const doc = new Y.Doc()
  applyChanges(doc, [
    { op: 'add_table', name: 'Tasks', as: 't' },
    { op: 'add_field', table: '@t', name: 'Title', kind: 'text' },
  ])
  return doc
}

/** The buttons drawn, each with whether it can be pressed and what it says it does. */
function buttons(markup: string): { label: string; disabled: boolean; title: string | null }[] {
  return [...markup.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(([, attributes, inside]) => ({
    label: inside!.replace(/<[^>]+>/g, ''),
    disabled: / disabled=""/.test(attributes!),
    title: / title="([^"]*)"/.exec(attributes!)?.[1]?.replace(/&#x27;/g, "'").replace(/&quot;/g, '"') ?? null,
  }))
}

describe('controls that add while the document or its collection is full', () => {
  it('leave adding a table, a field or a block unavailable, saying why', () => {
    const doc = structured()
    const data = channelOf(doc)
    const drawn = (watch: RoomWatch | null) =>
      buttons(
        renderToStaticMarkup(
          <RoomProvider value={watch}>
            <StructurePanel doc={doc} />
            <AddBlock reach={{ doc, data, shown: readingOf(data) }} holder={null} />
          </RoomProvider>,
        ),
      ).filter((button) => ['+ Table', '+ Field', '+ Block'].includes(button.label))
    expect(drawn(FULL)).toEqual([
      { label: '+ Field', disabled: true, title: DOCUMENT_FULL },
      { label: '+ Table', disabled: true, title: DOCUMENT_FULL },
      { label: '+ Block', disabled: true, title: DOCUMENT_FULL },
    ])
    expect(drawn(null).every((button) => !button.disabled)).toBe(true)
    expect(drawn(null).map((button) => button.label)).toEqual(['+ Field', '+ Table', '+ Block'])
  })

  it('leave removing available', () => {
    const doc = structured()
    const markup = renderToStaticMarkup(
      <RoomProvider value={FULL}>
        <StructurePanel doc={doc} />
      </RoomProvider>,
    )
    expect(buttons(markup).filter((button) => button.label === 'Delete')).toEqual([{ label: 'Delete', disabled: false, title: null }])
  })
})

describe('a restore refused for want of room', () => {
  it('is let through to be said, where any other refusal answers that nothing was restored', () => {
    const doc = structured()
    const past = { doc: structured(), at: 1 }
    const full = channelOf(doc, () => ({ collectionFull: 'Household stores all it may.', past: () => past }))
    expect(() => restored(full, { op: 'restore_version', version: 1 })).toThrow(NoRoom)
    const missing = channelOf(doc, () => ({ past: () => undefined }))
    expect(restored(missing, { op: 'restore_version', version: 1 })).toBe(false)
  })
})
