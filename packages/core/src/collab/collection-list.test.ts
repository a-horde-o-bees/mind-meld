import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  adoptListed,
  createFolder,
  listDocument,
  deleteTemplate,
  listTemplates,
  saveTemplate,
  deleteFolder,
  folderContents,
  getListed,
  listChildren,
  listFolders,
  listedDocuments,
  moveFolder,
  moveListed,
  plantFolders,
  updateListed,
} from './collection-list'

function pair(seed: (doc: Y.Doc) => void): [Y.Doc, Y.Doc] {
  const a = new Y.Doc()
  seed(a)
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  return [a, b]
}

function sync(a: Y.Doc, b: Y.Doc): void {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
}

const inFolder = (doc: Y.Doc, folder: string | null) =>
  listedDocuments(doc)
    .filter((listed) => listed.folder === folder)
    .map((listed) => listed.title)

describe('folders in a collection', () => {
  it('nest to any depth and keep their order among siblings', () => {
    const doc = new Y.Doc()
    const trips = createFolder(doc, 'Trips')
    const japan = createFolder(doc, 'Japan', trips.id)
    const tokyo = createFolder(doc, 'Tokyo', japan.id)
    createFolder(doc, 'Work')
    const parents = Object.fromEntries(listFolders(doc).map((folder) => [folder.title, folder.parent]))
    expect(parents).toEqual({ Trips: null, Japan: trips.id, Tokyo: japan.id, Work: null })
    expect(listFolders(doc).filter((folder) => folder.parent === null).map((folder) => folder.title)).toEqual(['Trips', 'Work'])
    expect(listFolders(doc).find((folder) => folder.id === tokyo.id)!.parent).toBe(japan.id)
  })

  it('files a document into a folder and orders it among that folder\'s documents', () => {
    const doc = new Y.Doc()
    const trips = createFolder(doc, 'Trips')
    listDocument(doc, 'document', 'Packing', 'u', trips.id)
    listDocument(doc, 'document', 'Budget', 'u', trips.id)
    const loose = listDocument(doc, 'document', 'Itinerary', 'u')
    expect(inFolder(doc, null)).toEqual(['Itinerary'])
    moveListed(doc, loose.id, 1, trips.id)
    expect(inFolder(doc, trips.id)).toEqual(['Packing', 'Itinerary', 'Budget'])
    moveListed(doc, loose.id, 0)
    expect(inFolder(doc, trips.id)).toEqual(['Itinerary', 'Packing', 'Budget'])
    moveListed(doc, loose.id, 0, null)
    expect(inFolder(doc, null)).toEqual(['Itinerary'])
  })

  it('refuses to put a folder inside itself or one of its own folders', () => {
    const doc = new Y.Doc()
    const trips = createFolder(doc, 'Trips')
    const japan = createFolder(doc, 'Japan', trips.id)
    expect(moveFolder(doc, trips.id, trips.id, 0)).toBe(false)
    expect(moveFolder(doc, trips.id, japan.id, 0)).toBe(false)
    expect(moveFolder(doc, japan.id, null, 0)).toBe(true)
    expect(listFolders(doc).map((folder) => folder.title)).toEqual(['Japan', 'Trips'])
  })

  it('keeps what a deleted folder held, moving it up one level', () => {
    const doc = new Y.Doc()
    const trips = createFolder(doc, 'Trips')
    const japan = createFolder(doc, 'Japan', trips.id)
    const tokyo = createFolder(doc, 'Tokyo', japan.id)
    listDocument(doc, 'document', 'Rail pass', 'u', japan.id)
    deleteFolder(doc, japan.id)
    expect(listFolders(doc).find((folder) => folder.id === tokyo.id)!.parent).toBe(trips.id)
    expect(inFolder(doc, trips.id)).toEqual(['Rail pass'])
  })

  it('shows a document at the top when its folder was deleted on another device', () => {
    let trips = ''
    let listed = ''
    const [a, b] = pair((doc) => {
      trips = createFolder(doc, 'Trips').id
      listed = listDocument(doc, 'document', 'Budget', 'u').id
    })
    moveListed(a, listed, 0, trips)
    deleteFolder(b, trips)
    sync(a, b)
    expect(inFolder(a, null)).toEqual(['Budget'])
    expect(inFolder(b, null)).toEqual(['Budget'])
  })

  it('settles two moves that put folders inside each other the same way on both devices', () => {
    let one = ''
    let two = ''
    const [a, b] = pair((doc) => {
      one = createFolder(doc, 'One').id
      two = createFolder(doc, 'Two').id
    })
    expect(moveFolder(a, one, two, 0)).toBe(true)
    expect(moveFolder(b, two, one, 0)).toBe(true)
    sync(a, b)
    const tree = (doc: Y.Doc) => listFolders(doc).map((folder) => [folder.id, folder.parent, folder.unplaced])
    expect(tree(a)).toEqual(tree(b))
    const lifted = listFolders(a).filter((folder) => folder.unplaced === 'loop')
    expect(lifted.map((folder) => folder.id)).toEqual([one < two ? one : two])
    expect(lifted[0]!.parent).toBeNull()
  })

  it('flags a folder whose parent was deleted while it was moved in', () => {
    let trips = ''
    let japan = ''
    const [a, b] = pair((doc) => {
      trips = createFolder(doc, 'Trips').id
      japan = createFolder(doc, 'Japan').id
    })
    moveFolder(a, japan, trips, 0)
    deleteFolder(b, trips)
    sync(a, b)
    expect(listFolders(a).map((folder) => [folder.title, folder.parent, folder.unplaced])).toEqual([['Japan', null, 'orphan']])
  })

  it('leaves the folder behind when a document moves to another collection', () => {
    const from = new Y.Doc()
    const to = new Y.Doc()
    const trips = createFolder(from, 'Trips')
    const moved = listDocument(from, 'document', 'Budget', 'u', trips.id)
    adoptListed(to, moved)
    expect(listedDocuments(to)[0]).toMatchObject({ id: moved.id, folder: null })
  })

  it('orders folders and documents together, wherever each is dropped', () => {
    const doc = new Y.Doc()
    const budget = listDocument(doc, 'document', 'Budget', 'u')
    const trips = createFolder(doc, 'Trips')
    listDocument(doc, 'document', 'Notes', 'u')
    const names = () => listChildren(doc, null).map((child) => (child.kind === 'folder' ? child.folder.title : child.listed.title))
    expect(names()).toEqual(['Budget', 'Trips', 'Notes'])
    moveFolder(doc, trips.id, null, 0)
    expect(names()).toEqual(['Trips', 'Budget', 'Notes'])
    moveListed(doc, budget.id, 2)
    expect(names()).toEqual(['Trips', 'Notes', 'Budget'])
  })

  it('can still place an entry beside two that were given the same key on different devices', () => {
    const [a, b] = pair((doc) => {
      listDocument(doc, 'document', 'First', 'u')
    })
    listDocument(a, 'document', 'From a', 'u')
    createFolder(b, 'From b')
    sync(a, b)
    const tied = listChildren(a, null)
    expect(tied[1]!.order).toBe(tied[2]!.order)
    const first = tied[0]!.id
    moveListed(a, first, 2)
    sync(a, b)
    expect(listChildren(a, null).map((child) => child.id)).toEqual(listChildren(b, null).map((child) => child.id))
    expect(listChildren(a, null).at(-1)!.id).toBe(first)
  })

  it('lists a new document under the icon it was created with', () => {
    const doc = new Y.Doc()
    const made = listDocument(doc, 'document', 'New task list', 'u1', null, '✅')
    expect(listedDocuments(doc).find((listed) => listed.id === made.id)?.icon).toBe('✅')
  })
})

describe('carrying a folder to another collection', () => {
  const tree = () => {
    const from = new Y.Doc()
    const trips = createFolder(from, 'Trips')
    const spain = createFolder(from, 'Spain', trips.id)
    createFolder(from, 'Elsewhere')
    const plan = listDocument(from, 'document', 'Plan', 'u1', trips.id)
    const hotels = listDocument(from, 'document', 'Hotels', 'u1', spain.id)
    listDocument(from, 'document', 'Loose', 'u1')
    return { from, trips, spain, plan, hotels }
  }

  it('finds every folder and document under it, at any depth, and nothing beside it', () => {
    const { from, trips } = tree()
    const { folders, documents } = folderContents(from, trips.id)
    expect(folders.map((folder) => folder.title)).toEqual(['Trips', 'Spain'])
    expect(documents.map((listed) => listed.title).sort()).toEqual(['Hotels', 'Plan'])
  })

  it('recreates the folders with their names and nesting, last at the top of the other collection', () => {
    const { from, trips, spain } = tree()
    const to = new Y.Doc()
    createFolder(to, 'Already here')
    const ids = plantFolders(to, folderContents(from, trips.id).folders)
    const planted = listFolders(to)
    expect(listChildren(to, null).map((child) => child.id)).toEqual([planted.find((folder) => folder.title === 'Already here')!.id, ids.get(trips.id)])
    expect(planted.find((folder) => folder.id === ids.get(spain.id))).toMatchObject({ title: 'Spain', parent: ids.get(trips.id) })
  })

  it('files an arriving document in the folder that came with it, where it was', () => {
    const { from, trips, plan } = tree()
    const to = new Y.Doc()
    const ids = plantFolders(to, folderContents(from, trips.id).folders)
    adoptListed(to, plan, { folder: ids.get(trips.id)!, order: plan.order })
    expect(getListed(to, plan.id)).toMatchObject({ title: 'Plan', folder: ids.get(trips.id), order: plan.order })
  })
})

describe('when a document last changed', () => {
  const entryOf = (doc: Y.Doc, id: string) => doc.getMap<Y.Map<unknown>>('documents').get(id)!

  it('is not stored in the list as a document is listed, renamed or given another icon', () => {
    const doc = new Y.Doc()
    const listed = listDocument(doc, 'document', 'Plan', 'u1')
    expect(listed).not.toHaveProperty('updatedAt')
    expect(entryOf(doc, listed.id).has('updatedAt')).toBe(false)
    updateListed(doc, listed.id, { title: 'Packing', icon: '🧳' })
    expect(entryOf(doc, listed.id).has('updatedAt')).toBe(false)
  })

  it('is left unread where a list stored it on an entry, which reads as before otherwise', () => {
    const doc = new Y.Doc()
    const listed = listDocument(doc, 'document', 'Plan', 'u1')
    const before = getListed(doc, listed.id)
    entryOf(doc, listed.id).set('updatedAt', 1_700_000_000_000)
    expect(getListed(doc, listed.id)).toEqual(before)
    expect(listedDocuments(doc)).toEqual([before])
  })
})

describe('custom templates', () => {
  it('lists what each of two people saved while apart, and drops one that is deleted', () => {
    const [a, b] = pair(() => {})
    const packing = saveTemplate(a, { title: 'Packing', icon: '🧳', base: 'list', structure: '{}' })
    saveTemplate(b, { title: 'Journal', icon: '📓', base: 'markdown', structure: '{}' })
    sync(a, b)
    expect(listTemplates(b).map((template) => [template.title, template.base]).sort()).toEqual([['Journal', 'markdown'], ['Packing', 'list']])
    deleteTemplate(b, packing.id)
    sync(a, b)
    expect(listTemplates(a).map((template) => template.title)).toEqual(['Journal'])
  })

  it('remembers the plain kind a document started as, through a move to another collection', () => {
    const from = new Y.Doc()
    const listed = listDocument(from, 'document', 'Groceries', 'ana', null, '📋', 'list')
    expect(getListed(from, listed.id)!.base).toBe('list')
    const to = new Y.Doc()
    adoptListed(to, getListed(from, listed.id)!)
    expect(getListed(to, listed.id)!.base).toBe('list')
    expect(listDocument(from, 'document', 'Old', 'ana').base).toBeUndefined()
  })
})


describe('listing a new document', () => {
  it('lists it under an id chosen beforehand, as one registered with the server before it is listed is', () => {
    const doc = new Y.Doc()
    const created = listDocument(doc, 'document', 'Chores', 'u', null, undefined, undefined, 'chosen')
    expect(created.id).toBe('chosen')
    expect(getListed(doc, 'chosen')).toMatchObject({ title: 'Chores' })
  })
})
