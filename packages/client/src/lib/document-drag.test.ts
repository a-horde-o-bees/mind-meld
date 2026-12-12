import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { dropVerdict, type TreeDrag } from './document-drag'
import type { ListedDocument } from '@mind-meld/document/lib/types'

const listed = { id: 'd1', type: 'document', title: 'Plan' } as ListedDocument
const folder = { id: 'f1', title: 'Trips', order: 'a', parent: null, flag: null }
const documentDrag: TreeDrag = { collectionId: 'a', list: new Y.Doc(), entry: { kind: 'doc', listed } }
const folderDrag: TreeDrag = { collectionId: 'a', list: new Y.Doc(), entry: { kind: 'folder', folder } }

describe('dropVerdict', () => {
  it('leaves a drag inside its own collection to the tree', () => {
    expect(dropVerdict(documentDrag, { id: 'a', writable: true })).toBe('own')
    expect(dropVerdict(folderDrag, { id: 'a', writable: true })).toBe('own')
    expect(dropVerdict(null, { id: 'b', writable: true })).toBe('own')
  })

  it('takes a document or a folder dragged onto another collection the account can write in', () => {
    expect(dropVerdict(documentDrag, { id: 'b', writable: true })).toBe('accept')
    expect(dropVerdict(folderDrag, { id: 'b', writable: true })).toBe('accept')
  })

  it('refuses either over a collection the account can only read', () => {
    expect(dropVerdict(documentDrag, { id: 'b', writable: false })).toBe('refuse')
    expect(dropVerdict(folderDrag, { id: 'b', writable: false })).toBe('refuse')
  })
})
