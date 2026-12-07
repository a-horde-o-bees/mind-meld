import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { dropVerdict, type TreeDrag } from './document-drag'
import type { CollectionItem } from './types'

const item = { id: 'd1', type: 'doc', title: 'Plan' } as CollectionItem
const documentDrag: TreeDrag = { collectionId: 'a', document: { item, index: new Y.Doc() } }
const folderDrag: TreeDrag = { collectionId: 'a', document: null }

describe('dropVerdict', () => {
  it('leaves a drag inside its own collection to the tree', () => {
    expect(dropVerdict(documentDrag, { id: 'a', writable: true })).toBe('own')
    expect(dropVerdict(folderDrag, { id: 'a', writable: true })).toBe('own')
    expect(dropVerdict(null, { id: 'b', writable: true })).toBe('own')
  })

  it('takes a document dragged onto another collection the account can write in', () => {
    expect(dropVerdict(documentDrag, { id: 'b', writable: true })).toBe('accept')
  })

  it('refuses a document over a collection the account can only read', () => {
    expect(dropVerdict(documentDrag, { id: 'b', writable: false })).toBe('refuse')
  })

  it('refuses a folder dragged to another collection', () => {
    expect(dropVerdict(folderDrag, { id: 'b', writable: true })).toBe('refuse')
  })
})
