import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { adoptListed, createFolder, listDocument, listFolders, listedDocuments, saveTemplate } from '@mind-meld/core/collab/collection-list'
import { readTemplates, UNSETTLED_TEMPLATE } from '@mind-meld/core/collab/contents'
import { CONTENTS_PLACES } from '@mind-meld/core/collab/contents-conflicts'
import { addPlaceConflict } from '@mind-meld/core/collab/place-conflicts'
import { addField, addRecord, listRecords } from '@mind-meld/core/collab/things'
import { applyTemplate, readTemplateStructure, TEMPLATES } from '@mind-meld/core/collab/templates'
import { COPY_TOO_LARGE, DOCUMENT_LIMIT } from '@mind-meld/core/collab/fullness'
import type { Copying } from '@mind-meld/core/collab/collection-channel'
import { Refused } from '../lib/saving'
import { copyDocument, createDocument, starterOf, starterOfCustom, transferFolder } from './transfer'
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
// `copying` lists what each copy registered was said to take from the document it copies.
let answer: (copying?: Copying) => Promise<Response>
const registering: string[] = []
const copying: Copying[] = []
// What the server answers a read of what a folder's copy takes; `copyRead` lists the reads asked.
let folderCopy: () => Response
const copyRead: string[] = []
vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
  if (url.includes('/reads?')) {
    copyRead.push(decodeURIComponent(url))
    return folderCopy()
  }
  if (!init) throw new Error(`unexpected request ${url}`)
  const body = JSON.parse(init.body as string) as { collectionId: string; copying?: Copying }
  registering.push(`${decodeURIComponent(url.slice('/api/rooms/'.length))} ${body.collectionId}`)
  if (body.copying) copying.push(body.copying)
  return answer(body.copying)
})

beforeEach(() => {
  rooms.clear()
  made.length = 0
  registering.length = 0
  copying.length = 0
  copyRead.length = 0
  answer = async () => Response.json({ collectionId: 'c1' })
  folderCopy = () => Response.json({ folders: [], documents: [] })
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
    const list = new Y.Doc()
    const template = saveTemplate(list, { title: 'Chores', icon: TASKS.icon, base: TASKS.base, structure: JSON.stringify(structure) })
    const created = await createDocument(list, 'c1', starterOfCustom(template), 'u1')
    const room = roomFor('document', created.id)
    expect(made).toEqual([room])
    expect(readTemplateStructure(rooms.get(room)!)).toEqual(structure)
  })

  it('refuses to start a document from a custom template in conflict, saying why, and makes nothing', async () => {
    const list = new Y.Doc()
    const template = saveTemplate(list, { title: 'Chores', icon: TASKS.icon, base: TASKS.base, structure: '{}' })
    addPlaceConflict(list, { map: 'templates', id: template.id, key: 'structure' }, [{ value: '{"fields":{}}', by: 'u2' }], CONTENTS_PLACES)
    await expect(createDocument(list, 'c1', starterOfCustom(readTemplates(list)[0]!), 'u1')).rejects.toThrow(UNSETTLED_TEMPLATE)
    expect(made).toEqual([])
    expect(listedDocuments(list)).toEqual([])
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

describe('a copy made in another collection', () => {
  it('asks the server for its title, with the copy ending, and its icon, each with any conflict over it, and is listed as the server answers', async () => {
    const listed = listDocument(new Y.Doc(), 'document', 'Plan', 'u1')
    answer = async () => Response.json({ collectionId: 'c2', start: { title: 'Plan B copy', icon: '📝' } })
    const copied = await copyDocument(listed, 'c1', 'c2', 'u1')
    expect(copying).toEqual([{ source: listed.id, title: 'copy', icon: true }])
    expect(copied).toMatchObject({ title: 'Plan B copy', icon: '📝' })
  })

  it('keeps each document’s title as it is where a folder is copied with what is under it', async () => {
    const from = new Y.Doc()
    const folder = createFolder(from, 'Trips')
    const packing = listDocument(from, 'document', 'Packing', 'u1', folder.id)
    answer = async () => Response.json({ collectionId: 'c2', start: { title: 'Packing', icon: '🧳' } })
    const [copied] = await transferFolder('copy', folder.id, from, 'c1', 'c2', 'u1')
    expect(copying).toEqual([{ source: packing.id, title: 'same', icon: true }])
    expect(copied).toMatchObject({ title: 'Packing', icon: '🧳' })
  })

  it('asks the server whether a folder can be copied before anything is made, and makes nothing where it refuses, saying why', async () => {
    const from = new Y.Doc()
    const folder = createFolder(from, 'Work')
    listDocument(from, 'document', 'Notes', 'u1', folder.id)
    const reason = '“Notes” is in conflict over whether it is in “Work”. Settle where it sits, then copy the folder.'
    folderCopy = () => Response.json({ error: reason }, { status: 400 })
    await expect(transferFolder('copy', folder.id, from, 'c1', 'c2', 'u1')).rejects.toMatchObject({ reason })
    expect(copyRead).toEqual([`/api/collections/c1/reads?of=folder_copy&folder=${folder.id}`])
    expect(registering).toEqual([])
    expect(made).toEqual([])
  })

  it('is refused offline, listing nothing, since only the server can give it what it carries', async () => {
    const listed = listDocument(new Y.Doc(), 'document', 'Plan', 'u1')
    answer = () => Promise.reject(new TypeError('Failed to fetch'))
    await expect(copyDocument(listed, 'c1', 'c2', 'u1')).rejects.toThrow('The server could not be reached. Try again when you are online.')
    expect(listedDocuments(rooms.get('collection_c2')!)).toEqual([])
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
