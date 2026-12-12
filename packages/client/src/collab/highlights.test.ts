import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { hueAt } from './colours'
import { createHighlights, GLOW_MS, readWriters, showIn, type Glow } from './highlights'
import { deleteRecord, renameField, richText, setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord } from '@mind-meld/document/collab/things'
import { writerName } from '@mind-meld/document/lib/writers'

const REMOTE = 'remote'
const ADA = { id: 'u-ada', name: 'Ada' }
const PEOPLE = { 'u-ada': 'Ada', 'u-ben': 'Ben' }
const named = (people: Record<string, string>) => (writer: string) => writerName(writer, people)
const told = (...writers: { client: number; writer: string }[]) => `writers:${JSON.stringify(writers)}`

/** Two copies of a document, with `mine` watching for what `theirs` changes. */
function copies() {
  const mine = new Y.Doc()
  const theirs = new Y.Doc()
  const highlights = createHighlights(mine, (origin) => origin === REMOTE, Date.now, undefined, named(PEOPLE))
  highlights.hearWriters(told({ client: theirs.clientID, writer: 'u-ada' }))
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
    expect([...highlights.glows().values()]).toEqual([{ record: record.id, field: field.id, writer: ADA, hue: hueAt(0), at: Date.now() }])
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

  it('names an editor the server has not named Unknown, in no person’s colour', () => {
    const { mine, highlights, send } = copies()
    const field = addField(mine, { name: 'Count', kind: 'number' })
    const record = addRecord(mine)
    send()
    const stranger = new Y.Doc()
    Y.applyUpdate(stranger, Y.encodeStateAsUpdate(mine))
    setValue(stranger, record.id, field.id, 1)
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(stranger), REMOTE)
    expect([...highlights.glows().values()].map(({ writer, hue }) => ({ writer, hue }))).toEqual([{ writer: { id: 'unknown', name: 'Unknown' }, hue: 0 }])
  })
})

describe('who a change is shown as made by', () => {
  /** `mine` watching a document that `writers` each change through a copy of their own. */
  function watching(writers: Record<string, string>, people: Record<string, string> = PEOPLE) {
    const mine = new Y.Doc()
    const highlights = createHighlights(mine, (origin) => origin === REMOTE, Date.now, undefined, named(people))
    const field = addField(mine, { name: 'Title', kind: 'text' })
    const copies = Object.fromEntries(
      Object.keys(writers).map((key) => {
        const doc = new Y.Doc()
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(mine))
        return [key, doc]
      }),
    )
    const tell = () => highlights.hearWriters(told(...Object.entries(writers).map(([key, writer]) => ({ client: copies[key]!.clientID, writer }))))
    /** `key`'s copy adds a record and sends it here; the record's glow. */
    const write = (key: string) => {
      const doc = copies[key]!
      const before = Y.encodeStateVector(mine)
      const record = addRecord(doc, { values: { [field.id]: key } })
      Y.applyUpdate(mine, Y.encodeStateAsUpdate(doc, before), REMOTE)
      return highlights.glows().get(`${record.id}|`)!
    }
    return { mine, highlights, copies, tell, write }
  }

  it('names a change written under an earlier number of theirs, when the server says it is theirs', () => {
    // A tab of Ben's since closed wrote it, and his next tab sent it on.
    const { highlights, tell, write } = watching({ earlier: 'u-ben' })
    tell()
    expect(write('earlier').writer).toEqual({ id: 'u-ben', name: 'Ben' })
    expect(highlights.writers()).toEqual(['u-ben'])
  })

  it('names a highlight already showing once the server says whose it is', () => {
    const { highlights, tell, write } = watching({ ben: 'u-ben' })
    const heard = vi.fn()
    highlights.subscribe(heard)
    const glow = write('ben')
    expect(glow.writer?.name).toBe('Unknown')
    tell()
    expect(highlights.glows().get(`${glow.record}|`)).toEqual({ ...glow, writer: { id: 'u-ben', name: 'Ben' }, hue: hueAt(0) })
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('shows a writer by today’s name on their next change', () => {
    const { highlights, tell, write } = watching({ ben: 'u-ben' })
    tell()
    expect(write('ben').writer?.name).toBe('Ben')
    highlights.nameWith(named({ 'u-ben': 'Benedict' }))
    expect(write('ben').writer?.name).toBe('Benedict')
  })

  it('shows an agent’s change as its person’s agent, in its person’s colour', () => {
    const { tell, write } = watching({ ada: 'u-ada', agent: 'agent:u-ada' })
    tell()
    const hers = write('ada')
    const agents = write('agent')
    expect(agents.writer).toEqual({ id: 'u-ada', name: 'Agent of Ada' })
    expect(agents.hue).toBe(hers.hue)
  })

  it('shows the changes of two people’s agents, one after the other, each as its own', () => {
    const { tell, write } = watching({ ada: 'agent:u-ada', ben: 'agent:u-ben' })
    tell()
    const first = write('ada')
    const second = write('ben')
    expect([first.writer?.name, second.writer?.name]).toEqual(['Agent of Ada', 'Agent of Ben'])
    expect(first.hue).not.toBe(second.hue)
  })

  it('shows the conflict entries the server writes itself as its own, in no person’s colour', () => {
    const { tell, write } = watching({ room: 'system' })
    tell()
    const glow = write('room')
    expect([glow.writer?.name, glow.hue]).toEqual(['Mind Meld', 0])
  })

  it('shows a change under the writer the server said sent it, though another wrote under its number first, and theirs again after', () => {
    const { copies, highlights, write } = watching({ shared: 'u-ada' })
    const number = copies.shared!.clientID
    highlights.hearWriters(told({ client: number, writer: 'u-ada' }))
    const hers = write('shared')
    // Ben's app writes under Ada's number, and the server says so before sending it.
    highlights.hearWriters(told({ client: number, writer: 'u-ben' }))
    const his = write('shared')
    highlights.hearWriters(told({ client: number, writer: 'u-ada' }))
    const hersAgain = write('shared')
    expect([hers, his, hersAgain].map((glow) => highlights.glows().get(`${glow.record}|`)?.writer?.name)).toEqual(['Ada', 'Ben', 'Ada'])
  })

  it('does not take a highlight already named from its writer when the server later names another under its number', () => {
    const { copies, highlights, write } = watching({ ben: 'u-ben' })
    const number = copies.ben!.clientID
    const unnamed = write('ben')
    highlights.hearWriters(told({ client: number, writer: 'u-ben' }))
    highlights.hearWriters(told({ client: number, writer: 'u-ada' }))
    expect(highlights.glows().get(`${unnamed.record}|`)?.writer?.name).toBe('Ben')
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
    expect(readWriters('writers:[{"client":7,"writer":"agent:u1"}]')).toEqual(new Map([[7, 'agent:u1']]))
    expect(readWriters('copies:2')).toBeNull()
    expect(readWriters('writers:nonsense')).toEqual(new Map())
  })

})

describe('where a highlight shows in a table', () => {
  const glow = (record: string | null, field: string | null): [string, Glow] => [
    `${record}|${field}`,
    { record, field, writer: ADA, hue: 0, at: 1 },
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
