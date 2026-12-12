import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { adoptListed, createFolder, listDocument, listFolders, listedDocuments } from '@mind-meld/document/collab/collection-list'
import { addBlock, listBlocks } from '@mind-meld/document/collab/blocks'
import { addTable, richText, setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listFields, listRecords } from '@mind-meld/document/collab/things'
import { fragmentText } from '@mind-meld/document/collab/rich-text'
import { applyTemplate, readTemplateStructure, TEMPLATES } from '@mind-meld/document/collab/templates'
import { COPY_TOO_LARGE, DOCUMENT_LIMIT } from '@mind-meld/document/collab/fullness'
import { Refused } from '../lib/saving'
import { copyDocument, createDocument, seedCopy, starterOf, starterOfSaved, transferFolder } from './transfer'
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

// What the server answers a new document's registration; `registering` lists the rooms it was asked to register, with their collection.
let answer: () => Promise<Response>
const registering: string[] = []
vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
  registering.push(`${decodeURIComponent(url.slice('/api/rooms/'.length))} ${(JSON.parse(init.body as string) as { collectionId: string }).collectionId}`)
  return answer()
})

beforeEach(() => {
  rooms.clear()
  made.length = 0
  registering.length = 0
  answer = async () => Response.json({ collectionId: 'c1' })
})

const FULL = 'This collection has no room for another document: it has used the 100 MB a collection can store. Free some of its storage to make one.'

const TASKS = TEMPLATES.find((each) => each.key === 'tasks')!

function structured(fill: (doc: Y.Doc) => void) {
  const doc = new Y.Doc()
  fill(doc)
  return readTemplateStructure(doc)
}

describe('making a document with its starting contents', () => {
  it('fills only the document the call makes, from one of the app\'s templates, registered in its collection first', async () => {
    const list = new Y.Doc()
    const created = await createDocument(list, 'c1', starterOf(TASKS), 'u1')
    const room = roomFor('document', created.id)
    expect(registering).toEqual([`${room} c1`])
    expect(made).toEqual([room])
    expect(readTemplateStructure(rooms.get(room)!)).toEqual(structured((doc) => applyTemplate(doc, TASKS)))
    expect(listedDocuments(list).map((each) => each.id)).toEqual([created.id])
  })

  it('fills only the document the call makes, from a template saved in the collection', async () => {
    const structure = structured((doc) => applyTemplate(doc, TASKS))
    const created = await createDocument(new Y.Doc(), 'c1', starterOfSaved({ id: 's1', title: 'Chores', icon: TASKS.icon, base: TASKS.base, structure: JSON.stringify(structure), order: 'a0' }), 'u1')
    const room = roomFor('document', created.id)
    expect(made).toEqual([room])
    expect(readTemplateStructure(rooms.get(room)!)).toEqual(structure)
  })

  it('fills a new document as a copy, and leaves the one it copies as it was', async () => {
    const listed = listDocument(new Y.Doc(), 'document', 'Groceries', 'u1')
    const sourceRoom = roomFor('document', listed.id)
    const source = new Y.Doc()
    rooms.set(sourceRoom, source)
    const name = addField(source, { name: 'Name', kind: 'text' })
    addRecord(source, { values: { [name.id]: 'Milk' } })
    const before = Y.encodeStateVector(source)

    const copied = await copyDocument(listed, 'c1', 'c2', 'u1')
    const copyRoom = roomFor('document', copied.id)
    expect(copied.id).not.toBe(listed.id)
    expect(made).toContain(copyRoom)
    expect(made).not.toContain(sourceRoom)
    expect(listRecords(rooms.get(copyRoom)!)[0]!.values[name.id]).toBe('Milk')
    expect(Y.encodeStateVector(source)).toEqual(before)
  })
})

describe('a document too large to copy', () => {
  it('is refused saying why, before anything is registered, listed or made', async () => {
    const listed = listDocument(new Y.Doc(), 'document', 'Archive', 'u1')
    const source = new Y.Doc()
    rooms.set(roomFor('document', listed.id), source)
    source.getText('filler').insert(0, 'a'.repeat(DOCUMENT_LIMIT))
    await expect(copyDocument(listed, 'c1', 'c2', 'u1')).rejects.toEqual(new Error(COPY_TOO_LARGE))
    expect(registering).toEqual([])
    expect(listedDocuments(rooms.get('collection_c2')!)).toEqual([])
    expect(made.filter((room) => room.startsWith('document_'))).toEqual([])
  })
})

describe('a collection that has no room for another document', () => {
  beforeEach(() => {
    answer = async () => Response.json({ error: FULL }, { status: 409 })
  })

  it('refuses a new one saying why, and lists and opens nothing', async () => {
    const list = new Y.Doc()
    await expect(createDocument(list, 'c1', starterOf(TASKS), 'u1')).rejects.toEqual(new Refused(FULL, 'c1'))
    expect(await createDocument(list, 'c1', starterOf(TASKS), 'u1').catch((err: unknown) => err)).toMatchObject({ collectionId: 'c1' })
    expect(listedDocuments(list)).toEqual([])
    expect(made).toEqual([])
  })

  it('refuses a copy saying why, and lists nothing in the collection it was to go to', async () => {
    const listed = listDocument(new Y.Doc(), 'document', 'Groceries', 'u1')
    await expect(copyDocument(listed, 'c1', 'c2', 'u1')).rejects.toEqual(new Refused(FULL, 'c2'))
    expect(listedDocuments(rooms.get('collection_c2')!)).toEqual([])
    expect(made.filter((room) => room.startsWith('document_'))).toEqual([roomFor('document', listed.id)])
  })

  it('refuses a folder’s copy saying why, leaving no empty folder looking copied', async () => {
    const from = new Y.Doc()
    const folder = createFolder(from, 'Trips')
    listDocument(from, 'document', 'Packing', 'u1', folder.id)
    await expect(transferFolder('copy', folder.id, from, 'c1', 'c2', 'u1')).rejects.toBeInstanceOf(Refused)
    expect(listFolders(rooms.get('collection_c2')!)).toEqual([])
    expect(listedDocuments(rooms.get('collection_c2')!)).toEqual([])
  })

  it.todo('tells the person when a document made offline is refused once its room connects')

  it('makes a document offline all the same, for its room to register on first connecting', async () => {
    answer = () => Promise.reject(new TypeError('Failed to fetch'))
    const list = new Y.Doc()
    const created = await createDocument(list, 'c1', starterOf(TASKS), 'u1')
    expect(listedDocuments(list).map((each) => each.id)).toEqual([created.id])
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
    seedCopy(Y.encodeStateAsUpdate(source), copy)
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
    listDocument(to, 'document', 'Already here', 'u1')
    const moved = listDocument(from, 'document', 'Budget', 'u1')
    adoptListed(to, moved)
    adoptListed(to, moved)
    const listed = listedDocuments(to)
    expect(listed.map((each) => each.title)).toEqual(['Already here', 'Budget'])
    expect(listed[1]).toMatchObject({ id: moved.id, icon: moved.icon, createdBy: 'u1' })
  })
})
