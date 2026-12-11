import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { hueAt } from './colours'
import { createHighlights, GLOW_MS, readAuthors, showIn, type Glow } from './highlights'
import { deleteRecord, renameField, richText, setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord } from '@mind-meld/document/collab/things'

const REMOTE = 'remote'
const ADA = { id: 'u-ada', name: 'Ada' }

/** Two copies of a document, with `mine` watching for what `theirs` changes. */
function copies() {
  const mine = new Y.Doc()
  const theirs = new Y.Doc()
  const highlights = createHighlights(mine, (origin) => origin === REMOTE)
  highlights.hearAuthors(`authors:${JSON.stringify([{ client: theirs.clientID, ...ADA }])}`)
  const receive = () => Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(mine)), REMOTE)
  const send = () => Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine, Y.encodeStateVector(theirs)))
  const spots = () => [...highlights.glows().keys()].sort()
  return { mine, theirs, highlights, receive, send, spots }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('a change arriving from someone else', () => {
  it('lights the cell they changed, under their name', () => {
    const { mine, theirs, highlights, receive, send } = copies()
    const field = addField(mine, { name: 'Title', kind: 'text' })
    const record = addRecord(mine)
    send()
    setValue(theirs, record.id, field.id, 'hello')
    receive()
    expect([...highlights.glows().values()]).toEqual([{ record: record.id, field: field.id, author: ADA, hue: hueAt(0), at: Date.now() }])
  })

  it('lights a whole record they added, and a field they renamed', () => {
    const { mine, theirs, receive, send, spots } = copies()
    const field = addField(mine, { name: 'Title', kind: 'text' })
    send()
    const record = addRecord(theirs)
    renameField(theirs, field.id, 'Name')
    receive()
    expect(spots()).toEqual([`${record.id}|`, `|${field.id}`].sort())
  })

  it('lights the cell of a formatted text they typed in', () => {
    const { mine, theirs, receive, send, spots } = copies()
    const field = addField(mine, { name: 'Notes', kind: 'richtext' })
    const record = addRecord(mine)
    send()
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText('typed')])
    richText(theirs, record.id, field.id).insert(0, [paragraph])
    receive()
    expect(spots()).toEqual([`${record.id}|${field.id}`])
  })

  it('lights nothing for a record they deleted', () => {
    const { mine, theirs, receive, send, spots } = copies()
    const record = addRecord(mine)
    send()
    deleteRecord(theirs, record.id)
    receive()
    expect(spots()).toEqual([])
  })

  it('shows no name for an editor nobody was named for', () => {
    const { mine, highlights, send } = copies()
    const field = addField(mine, { name: 'Count', kind: 'number' })
    const record = addRecord(mine)
    send()
    const stranger = new Y.Doc()
    Y.applyUpdate(stranger, Y.encodeStateAsUpdate(mine))
    setValue(stranger, record.id, field.id, 1)
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(stranger), REMOTE)
    expect([...highlights.glows().values()].map((glow) => glow.author)).toEqual([null])
  })
})

describe('what is not someone else changing the document now', () => {
  it('lights nothing for a change made on this copy', () => {
    const { mine, spots } = copies()
    addRecord(mine)
    expect(spots()).toEqual([])
  })

  it('lights nothing for changes loaded while catching up', () => {
    const { mine, theirs, spots } = copies()
    addRecord(theirs)
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs), 'catching up')
    expect(spots()).toEqual([])
  })
})

describe('fading', () => {
  it('ends a highlight ten seconds after the last change to its spot, and tells whoever is watching', () => {
    const { mine, theirs, highlights, receive, send, spots } = copies()
    const field = addField(mine, { name: 'Title', kind: 'text' })
    const record = addRecord(mine)
    send()
    const heard = vi.fn()
    highlights.subscribe(heard)

    setValue(theirs, record.id, field.id, 'a')
    receive()
    vi.advanceTimersByTime(GLOW_MS - 1000)
    setValue(theirs, record.id, field.id, 'ab')
    receive()
    vi.advanceTimersByTime(GLOW_MS - 1)
    expect(spots()).toEqual([`${record.id}|${field.id}`])
    vi.advanceTimersByTime(1)
    expect(spots()).toEqual([])
    expect(heard).toHaveBeenCalledTimes(3)
  })
})

describe('reading who is behind each editor', () => {
  it('reads the server’s message and ignores any other', () => {
    expect(readAuthors('authors:[{"client":7,"id":"u1","name":"Ada"}]')).toEqual(new Map([[7, { id: 'u1', name: 'Ada' }]]))
    expect(readAuthors('copies:2')).toBeNull()
    expect(readAuthors('authors:nonsense')).toEqual(new Map())
  })

})

describe('where a highlight shows in a table', () => {
  const glow = (record: string | null, field: string | null): [string, Glow] => [
    `${record}|${field}`,
    { record, field, author: ADA, hue: 0, at: 1 },
  ]
  const top = (over: Partial<Parameters<typeof showIn>[1]> = {}) => ({
    holds: (record: string) => record === 'task',
    showsField: () => true,
    isOpen: () => false,
    ...over,
  })

  it('lights the changed cell when its field is showing, and the whole row when it is hidden', () => {
    const glows = new Map([glow('task', 'title')])
    expect([...showIn(glows, top()).cells.keys()]).toEqual(['task:title'])
    expect([...showIn(glows, top({ showsField: () => false })).rows.keys()]).toEqual(['task'])
  })

  it('lights the row of a record changed as a whole, and the heading of a changed field', () => {
    const shown = showIn(new Map([glow('task', null), glow(null, 'title')]), top())
    expect([...shown.rows.keys()]).toEqual(['task'])
    expect([...shown.headings.keys()]).toEqual(['title'])
  })

  it('leaves a change to a text opened beneath the row to the text itself', () => {
    const shown = showIn(new Map([glow('task', 'notes')]), top({ isOpen: () => true }))
    expect([shown.cells.size, shown.rows.size]).toEqual([0, 0])
  })

  it('shows nothing for a change to a record of another table', () => {
    const shown = showIn(new Map([glow('order', 'title'), glow('order', null)]), top())
    expect([shown.cells.size, shown.rows.size]).toEqual([0, 0])
  })
})
