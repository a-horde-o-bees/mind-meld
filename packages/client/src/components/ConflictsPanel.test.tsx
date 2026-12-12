import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { channelOf } from '@mind-meld/document/collab/channel'
import { addPlaceConflict } from '@mind-meld/document/collab/place-conflicts'
import { readingOf } from '@mind-meld/document/collab/reading'
import { addConflict } from '@mind-meld/document/collab/records'
import { addField, addRecord } from '@mind-meld/document/collab/things'
import { learn, nameWriter, WriterNames } from '../lib/writer-names'
import { ConflictsBadge } from './ConflictsPanel'

const text = (markup: string) => markup.replace(/<\/(div|section|h3|p)>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').replace(/ \n/g, '\n').trim()

/** The list of conflicts, open, with each writer named from what the app learned. */
function panel(doc: Y.Doc, learned = learn({}, [{ userId: 'u-ana', name: 'Ana' }, { userId: 'u-ben', name: 'Ben' }], { accounts: ['u-cleo', 'u-gone'], people: { 'u-cleo': 'Cleo' } })) {
  const data = channelOf(doc)
  return text(
    renderToStaticMarkup(
      <WriterNames.Provider value={(writer) => nameWriter(writer, learned)}>
        <ConflictsBadge data={data} shown={readingOf(data)} readOnly={false} open={{ records: [] }} onOpen={() => {}} />
      </WriterNames.Provider>,
    ),
  )
}

describe('the list of conflicts', () => {
  it('names who set each value as the app calls them today, never leaving one blank', () => {
    const doc = new Y.Doc()
    const name = addField(doc, { name: 'Name', kind: 'text' })
    const record = addRecord(doc, { values: { [name.id]: 'Sweep' } })
    addConflict(doc, record.id, name.id, [
      { value: 'Mop', by: 'u-ana' },
      { value: 'Dust', by: 'agent:u-ben' },
      { value: 'Wipe', by: 'u-cleo' },
      { value: 'Scrub', by: 'u-gone' },
      { value: 'Polish', by: 'agent' },
    ])
    addPlaceConflict(doc, { map: 'fields', id: name.id, key: 'description' }, [{ value: 'What to do', by: 'u-ben' }])
    doc.getMap('collisions').set(`fields|${name.id}|description|old`, { value: 'Chores', by: 'Ana' })
    const shown = panel(doc)
    for (const line of ['Mop Ana', 'Dust Agent of Ben', 'Wipe Cleo', 'Scrub Deleted account', 'Polish An agent', 'Sweep Unknown', 'What to do Ben', 'Chores Unknown']) expect(shown).toContain(`${line} Keep`)
    expect(shown).toContain('Takes no effect until one is kept')
  })

  it('names a writer by the name they have now', () => {
    const doc = new Y.Doc()
    const name = addField(doc, { name: 'Name', kind: 'text' })
    const record = addRecord(doc, { values: { [name.id]: 'Sweep' } })
    addConflict(doc, record.id, name.id, [{ value: 'Mop', by: 'u-ana' }])
    expect(panel(doc, learn({}, [{ userId: 'u-ana', name: 'Anabel' }]))).toContain('Mop Anabel Keep')
  })

  it('says a position is where its writer put it, and where nobody was recorded, where it is now', () => {
    const doc = new Y.Doc()
    addRecord(doc, {})
    const record = addRecord(doc, {})
    addPlaceConflict(doc, { map: 'records', id: record.id, key: '$order' }, [{ value: 'a0', by: 'u-ana' }])
    expect(panel(doc)).toContain('Where Ana put it Ana Keep')
    expect(panel(doc)).toContain('Where it is now Unknown · showing now Keep')
  })
})
