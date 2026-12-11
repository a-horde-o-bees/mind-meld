import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { adoptItem, createItem, listItems } from '@mind-meld/document/collab/collection-index'
import { addBlock, listBlocks } from '@mind-meld/document/collab/blocks'
import { addTable, richText, setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listFields, listRecords } from '@mind-meld/document/collab/things'
import { fragmentText } from '@mind-meld/document/collab/rich-text'
import { applyTemplate, readShape, TEMPLATES } from '@mind-meld/document/collab/templates'
import { copyDocument, createDocument, seedCopy, starterOf, starterOfSaved } from './transfer'
import { roomFor } from './docs'

// Each room is a document in memory that the server has already synced. `made` lists the rooms in the order they were first opened.
const rooms = new Map<string, Y.Doc>()
const made: string[] = []
vi.mock('./docs', async (importActual) => ({
  ...(await importActual<typeof import('./docs')>()),
  acquireDoc: (room: string) => {
    if (!rooms.has(room)) {
      rooms.set(room, new Y.Doc())
      made.push(room)
    }
    return { room, doc: rooms.get(room)!, whenSynced: Promise.resolve() }
  },
  releaseDoc: () => {},
}))

beforeEach(() => {
  rooms.clear()
  made.length = 0
})

const TASKS = TEMPLATES.find((each) => each.key === 'tasks')!

function shaped(fill: (doc: Y.Doc) => void) {
  const doc = new Y.Doc()
  fill(doc)
  return readShape(doc)
}

describe('making a document with its starting contents', () => {
  it('fills only the document the call makes, from one of the app\'s starting shapes', () => {
    const index = new Y.Doc()
    const created = createDocument(index, 'c1', starterOf(TASKS), 'u1')
    const room = roomFor('doc', created.id)
    expect(made).toEqual([room])
    expect(readShape(rooms.get(room)!)).toEqual(shaped((doc) => applyTemplate(doc, TASKS)))
    expect(listItems(index).map((item) => item.id)).toEqual([created.id])
  })

  it('fills only the document the call makes, from a shape saved in the collection', () => {
    const shape = shaped((doc) => applyTemplate(doc, TASKS))
    const created = createDocument(new Y.Doc(), 'c1', starterOfSaved({ id: 's1', title: 'Chores', icon: TASKS.icon, base: TASKS.base, shape: JSON.stringify(shape), order: 'a0' }), 'u1')
    const room = roomFor('doc', created.id)
    expect(made).toEqual([room])
    expect(readShape(rooms.get(room)!)).toEqual(shape)
  })

  it('fills a new document as a copy, and leaves the one it copies as it was', async () => {
    const item = createItem(new Y.Doc(), 'doc', 'Groceries', 'u1')
    const sourceRoom = roomFor('doc', item.id)
    const source = new Y.Doc()
    rooms.set(sourceRoom, source)
    const name = addField(source, { name: 'Name', kind: 'text' })
    addRecord(source, { values: { [name.id]: 'Milk' } })
    const before = Y.encodeStateVector(source)

    const copied = await copyDocument(item, 'c1', 'c2', 'u1')
    const copyRoom = roomFor('doc', copied.id)
    expect(copied.id).not.toBe(item.id)
    expect(made).toContain(copyRoom)
    expect(made).not.toContain(sourceRoom)
    expect(listRecords(rooms.get(copyRoom)!)[0]!.values[name.id]).toBe('Milk')
    expect(Y.encodeStateVector(source)).toEqual(before)
  })
})

describe('copying a document', () => {
  it('carries fields, records, blocks and text, and then goes its own way', () => {
    const source = new Y.Doc()
    const name = addField(source, { name: 'Name', kind: 'text' })
    const notes = addField(source, { name: 'Notes', kind: 'richtext' })
    const record = addRecord(source, { values: { [name.id]: 'Milk' } })
    addBlock(source, { kind: 'table', name: 'Mine', of: addTable(source, 'Things').id })
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText('two litres')])
    richText(source, record.id, notes.id).insert(0, [paragraph])

    const copy = new Y.Doc()
    seedCopy(source, copy)
    expect(listFields(copy).map((field) => field.name)).toEqual(['Name', 'Notes'])
    expect(listRecords(copy)[0]!.values[name.id]).toBe('Milk')
    expect(listBlocks(copy).map((block) => block.name)).toEqual(['Mine'])
    expect(fragmentText(richText(copy, record.id, notes.id))).toContain('two litres')

    setValue(copy, record.id, name.id, 'Oat milk')
    expect(listRecords(source)[0]!.values[name.id]).toBe('Milk')
  })
})

describe('moving a document between sidebar lists', () => {
  it('keeps its id, title and icon, and goes to the end of the new list', () => {
    const from = new Y.Doc()
    const to = new Y.Doc()
    createItem(to, 'doc', 'Already here', 'u1')
    const moved = createItem(from, 'doc', 'Budget', 'u1')
    adoptItem(to, moved)
    adoptItem(to, moved)
    const listed = listItems(to)
    expect(listed.map((item) => item.title)).toEqual(['Already here', 'Budget'])
    expect(listed[1]).toMatchObject({ id: moved.id, icon: moved.icon, createdBy: 'u1' })
  })
})
