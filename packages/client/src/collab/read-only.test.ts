import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { guardReadOnly } from './read-only'

describe('guardReadOnly', () => {
  it('reverts a local change as it is made', () => {
    const doc = new Y.Doc()
    doc.getMap('items').set('a', 1)
    guardReadOnly(doc)

    doc.getMap('items').set('a', 2)
    doc.getMap('items').set('b', 3)
    doc.getMap('items').delete('a')
    expect(doc.getMap('items').toJSON()).toEqual({ a: 1 })
  })

  it('reverts changes made under an editor’s own origin', () => {
    const doc = new Y.Doc()
    guardReadOnly(doc)
    doc.transact(() => doc.getText('body').insert(0, 'typed'), { editor: true })
    expect(doc.getText('body').toString()).toBe('')
  })

  it('reverts changes to a type first used after the guard was set', () => {
    const doc = new Y.Doc()
    guardReadOnly(doc)
    doc.getArray('late').push(['x'])
    expect(doc.getArray('late').toJSON()).toEqual([])
  })

  it('reverts changes nested inside shared types', () => {
    const doc = new Y.Doc()
    const row = new Y.Map<unknown>()
    doc.getMap('rows').set('r1', row)
    row.set('title', 'kept')
    guardReadOnly(doc)

    row.set('title', 'changed')
    expect(row.get('title')).toBe('kept')
  })

  it('lets changes from other people through', () => {
    const theirs = new Y.Doc()
    const mine = new Y.Doc()
    guardReadOnly(mine)

    theirs.getText('body').insert(0, 'from the owner')
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs), 'server')
    expect(mine.getText('body').toString()).toBe('from the owner')
  })

  it('leaves what others wrote intact when a local change is reverted', () => {
    const theirs = new Y.Doc()
    const mine = new Y.Doc()
    theirs.getText('body').insert(0, 'hello')
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs), 'server')
    guardReadOnly(mine)

    mine.getText('body').delete(0, 5)
    mine.getText('body').insert(0, 'mine ')
    expect(mine.getText('body').toString()).toBe('hello')
  })

  it('stops reverting once released', () => {
    const doc = new Y.Doc()
    const release = guardReadOnly(doc)
    release()
    doc.getMap('items').set('a', 1)
    expect(doc.getMap('items').toJSON()).toEqual({ a: 1 })
  })
})

describe('a document or collection that is full', () => {
  it.todo('a text editor takes no typing while its document or collection is full')
})
