import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { sizeOf } from './fullness'
import { attempt, atomically, NotTakenBack, type Made } from './rollback'
import { slim } from './slim'

/** A document holding maps, lists, text with formatting, XML and nested types, with things deleted since. */
function populated(): Y.Doc {
  const doc = new Y.Doc()
  const map = doc.getMap<unknown>('map')
  const list = doc.getArray<unknown>('list')
  const text = doc.getText('text')
  const xml = doc.getXmlFragment('xml')
  doc.transact(() => {
    map.set('a', 1)
    map.set('b', 'two')
    const inner = new Y.Map<unknown>()
    map.set('inner', inner)
    inner.set('x', 'x')
    inner.set('gone', 'soon')
    list.push(['one', 'two', 'three', 'four', 'five'])
    text.insert(0, 'Hello wide world 😀 again')
    const paragraph = new Y.XmlElement('paragraph')
    xml.insert(0, [paragraph])
    paragraph.insert(0, [new Y.XmlText('Some words here')])
    paragraph.setAttribute('level', '1')
  })
  ;(map.get('inner') as Y.Map<unknown>).delete('gone')
  list.delete(1, 1)
  text.format(6, 4, { bold: true })
  map.set('a', 2)
  return doc
}

/** What each top-level type of a populated document reads. */
const read = (doc: Y.Doc) => ({
  map: doc.getMap('map').toJSON(),
  list: doc.getArray('list').toJSON(),
  text: doc.getText('text').toDelta(),
  xml: doc.getXmlFragment('xml').toString(),
  newMap: doc.getMap('new map').toJSON(),
  newText: doc.getXmlFragment('new text').toString(),
})

/** Everything a later sync or a reload reads of a document. */
const standing = (doc: Y.Doc) => [Y.encodeStateAsUpdate(doc), Y.encodeStateAsUpdateV2(doc), Y.encodeStateVector(doc)].map((bytes) => Buffer.from(bytes).toString('base64'))

/** Everything a document's listeners hear while `run` runs. */
function heard(doc: Y.Doc, run: () => void) {
  const found = { updates: 0, observed: 0, busy: 0 }
  const update = () => found.updates++
  const busy = (tr: Y.Transaction) => {
    if (tr.changed.size > 0 || tr.changedParentTypes.size > 0 || tr.deleteSet.clients.size > 0 || [...tr.afterState].some(([client, clock]) => tr.beforeState.get(client) !== clock)) found.busy++
  }
  const deep = () => found.observed++
  const roots = [...doc.share.values()]
  doc.on('update', update)
  doc.on('updateV2', update)
  doc.on('afterTransaction', busy)
  for (const root of roots) root.observeDeep(deep)
  try {
    run()
  } finally {
    doc.off('update', update)
    doc.off('updateV2', update)
    doc.off('afterTransaction', busy)
    for (const root of roots) root.unobserveDeep(deep)
  }
  return found
}

const NOTHING = { updates: 0, observed: 0, busy: 0 }

/** Each edit, made on a populated document. */
const EDITS: [string, (doc: Y.Doc) => void][] = [
  ['setting a new key', (doc) => doc.getMap('map').set('c', { deep: [1, 2] })],
  ['setting a key that holds a value', (doc) => doc.getMap('map').set('a', 3)],
  ['setting a key twice', (doc) => (doc.getMap('map').set('b', 'three'), doc.getMap('map').set('b', 'four'))],
  ['deleting a key', (doc) => doc.getMap('map').delete('b')],
  ['deleting a nested map that holds what was deleted before', (doc) => doc.getMap('map').delete('inner')],
  ['writing into a nested map', (doc) => (doc.getMap('map').get('inner') as Y.Map<unknown>).set('y', 'why')],
  ['adding a nested map with values', (doc) => {
    const made = new Y.Map<unknown>()
    doc.getMap('map').set('fresh', made)
    made.set('k', 'v')
    made.delete('k')
    made.set('k', 'w')
  }],
  ['inserting into the middle of what one write added', (doc) => doc.getArray('list').insert(2, ['new'])],
  ['inserting at the start and the end of a list', (doc) => (doc.getArray('list').insert(0, ['first']), doc.getArray('list').push(['last']))],
  ['deleting across what several writes added', (doc) => doc.getArray('list').delete(1, 3)],
  ['adding and deleting in one list', (doc) => (doc.getArray('list').insert(1, ['a', 'b']), doc.getArray('list').delete(0, 4))],
  ['typing into the middle of text', (doc) => doc.getText('text').insert(3, 'p, h')],
  ['deleting from the middle of text', (doc) => doc.getText('text').delete(2, 9)],
  ['formatting text', (doc) => doc.getText('text').format(0, 5, { italic: true })],
  ['putting an embed into text', (doc) => doc.getText('text').insertEmbed(1, { image: 'x' })],
  ['typing and then deleting what was typed', (doc) => (doc.getText('text').insert(5, 'abc'), doc.getText('text').delete(4, 5))],
  ['adding an XML element with text', (doc) => {
    const element = new Y.XmlElement('heading')
    doc.getXmlFragment('xml').insert(1, [element])
    element.insert(0, [new Y.XmlText('Title')])
  }],
  ['changing the attributes and text of an XML element', (doc) => {
    const paragraph = doc.getXmlFragment('xml').get(0) as Y.XmlElement
    paragraph.setAttribute('level', '2')
    paragraph.removeAttribute('level')
    ;(paragraph.get(0) as Y.XmlText).insert(4, ' more', { bold: true })
  }],
  ['writing to top-level types the document did not have', (doc) => {
    doc.getMap('new map').set('k', 1)
    doc.getXmlFragment('new text').insert(0, [new Y.XmlText('words')])
  }],
  ['deleting everything', (doc) => {
    doc.getMap('map').clear()
    doc.getArray('list').delete(0, doc.getArray('list').length)
    doc.getText('text').delete(0, doc.getText('text').length)
    doc.getXmlFragment('xml').delete(0, doc.getXmlFragment('xml').length)
  }],
]

const nothingKept = () => false

describe('taking a change back', () => {
  it.each(EDITS)('leaves the document as it was after %s, and tells nobody', (_, edit) => {
    const doc = populated()
    const roots = [...doc.share.keys()]
    const before = standing(doc)
    const json = JSON.stringify(doc.toJSON())
    expect(heard(doc, () => attempt(doc, () => edit(doc), nothingKept))).toEqual(NOTHING)
    expect(standing(doc)).toEqual(before)
    expect([...doc.share.keys()]).toEqual(roots)
    expect(JSON.stringify(doc.toJSON())).toBe(json)
    // Every type reads and is written as it was: the same edit, kept, makes what it makes on a copy.
    const copy = new Y.Doc()
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
    attempt(doc, () => edit(doc), () => true)
    edit(copy)
    expect(read(doc)).toEqual(read(copy))
  })

  it.each(EDITS)('takes everything back when the change throws after %s', (_, edit) => {
    const doc = populated()
    const before = standing(doc)
    expect(() =>
      attempt(
        doc,
        () => {
          edit(doc)
          throw new Error('refused')
        },
        () => true,
      ),
    ).toThrow('refused')
    expect(standing(doc)).toEqual(before)
  })

  it('takes back a list of edits that build on each other, and leaves a peer nothing new to sync', () => {
    const doc = populated()
    const peer = new Y.Doc()
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc))
    const owed = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(peer))
    const before = standing(doc)
    attempt(
      doc,
      () =>
        EDITS.forEach(([, edit]) => {
          // An edit of something an earlier one deleted fails part way, and the list goes on.
          try {
            edit(doc)
          } catch {}
        }),
      nothingKept,
    )
    expect(standing(doc)).toEqual(before)
    expect(Y.encodeStateAsUpdate(doc, Y.encodeStateVector(peer))).toEqual(owed)
    // And the document goes on: what it is sent and sends still meets.
    peer.getArray('list').insert(0, ['from the peer'])
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)))
    doc.getText('text').insert(0, 'Here: ')
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(peer)))
    expect(read(peer)).toEqual(read(doc))
  })

  it('keeps a change it is told to keep, sending it as one update', () => {
    const doc = populated()
    const sent: Uint8Array[] = []
    doc.on('update', (update: Uint8Array) => sent.push(update))
    attempt(doc, () => (doc.getMap('map').set('kept', true), doc.getText('text').insert(0, '!')), () => true)
    expect(sent).toHaveLength(1)
    expect(doc.getMap('map').get('kept')).toBe(true)
  })
})

describe('what a change is read as before it is kept', () => {
  /** What `made` says of an edit, and the update the edit sends once kept. */
  function measured(edit: (doc: Y.Doc) => void) {
    const doc = populated()
    let said: { wrote: boolean; bytes: number } | null = null
    const sent: Uint8Array[] = []
    doc.on('update', (update: Uint8Array) => sent.push(update))
    attempt(doc, () => edit(doc), (_, made: Made) => ((said = { wrote: made.wrote(), bytes: made.bytes() }), true))
    return { said: said!, sent: sent[0] }
  }

  it.each(EDITS)('counts no fewer bytes than the update %s sends', (_, edit) => {
    const { said, sent } = measured(edit)
    expect(said.bytes).toBeGreaterThanOrEqual(sent!.byteLength)
    expect(said.wrote).toBe(Y.decodeUpdate(sent!).structs.length > 0)
  })

  it('counts exactly the update of a change Yjs merges and collects nothing of', () => {
    for (const edit of [(doc: Y.Doc) => doc.getMap('map').set('c', 'x'), (doc: Y.Doc) => doc.getArray('list').delete(0, 2), (doc: Y.Doc) => doc.getMap('map').delete('inner')]) {
      const { said, sent } = measured(edit)
      expect(said.bytes).toBe(sent!.byteLength)
    }
  })

  it('counts nothing for a change that makes nothing', () => {
    expect(measured(() => {}).said).toEqual({ wrote: false, bytes: 0 })
  })

  it('finds where a change wrote in what was there before, and nothing inside what it made or deleted', () => {
    const doc = populated()
    attempt(
      doc,
      () => {
        doc.getMap('map').set('a', 5)
        const made = new Y.Map<unknown>()
        doc.getMap('map').set('fresh', made)
        made.set('k', 1)
        ;(doc.getMap('map').get('inner') as Y.Map<unknown>).set('x', 'changed')
        doc.getMap('map').delete('inner')
        doc.getText('text').insert(0, '!')
      },
      (_, made) => {
        const places = made.places().map(([type, key]) => [type === doc.getMap('map') ? 'map' : type === doc.getText('text') ? 'text' : 'other', key])
        expect(places.sort()).toEqual([['map', 'a'], ['map', 'fresh'], ['map', 'inner'], ['text', null]].sort())
        return false
      },
    )
  })
})

describe('a change that cannot be taken back as it is', () => {
  it('is refused inside a transaction already open, before anything is made', () => {
    const doc = populated()
    const before = standing(doc)
    let ran = false
    expect(() => doc.transact(() => attempt(doc, () => (ran = true), nothingKept))).toThrow(NotTakenBack)
    expect(ran).toBe(false)
    expect(standing(doc)).toEqual(before)
  })

  it('is refused and taken back whole when changes from another copy arrive inside it, which arrive again later', () => {
    const doc = populated()
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const known = Y.encodeStateVector(other)
    other.getMap('map').set('theirs', 1)
    other.getText('text').delete(0, 3)
    const theirs = Y.encodeStateAsUpdate(other, known)
    const before = standing(doc)
    for (const keep of [true, false]) {
      expect(() => attempt(doc, () => (doc.getMap('map').set('mine', 1), Y.applyUpdate(doc, theirs)), () => keep)).toThrow(NotTakenBack)
      expect(standing(doc)).toEqual(before)
    }
    Y.applyUpdate(doc, theirs)
    expect(doc.getMap('map').get('theirs')).toBe(1)
  })

  it('is refused and taken back whole when changes from another copy that cannot yet be placed arrive inside it', () => {
    const doc = populated()
    const other = new Y.Doc()
    other.getMap('map').set('first', 1)
    const known = Y.encodeStateVector(other)
    other.getMap('map').set('second', 2)
    const later = Y.encodeStateAsUpdate(other, known)
    const before = standing(doc)
    expect(() => attempt(doc, () => Y.applyUpdate(doc, later), () => true)).toThrow(NotTakenBack)
    expect(standing(doc)).toEqual(before)
    expect(doc.store.pendingStructs).toBeNull()
  })

  it('is refused and taken back whole when it puts a document inside the document', () => {
    const doc = populated()
    const before = standing(doc)
    expect(() => attempt(doc, () => doc.getMap('map').set('sub', new Y.Doc()), () => true)).toThrow(NotTakenBack)
    expect(standing(doc)).toEqual(before)
    expect(doc.subdocs.size).toBe(0)
  })

  it('is kept whole, never half taken back, where what it deleted is not shaped as Yjs leaves it', () => {
    const doc = populated()
    const sent: Uint8Array[] = []
    doc.on('update', (update: Uint8Array) => sent.push(update))
    const [item] = [...(doc.store.clients.values() as Iterable<(Y.Item | Y.GC)[]>)].flat().filter((each): each is Y.Item => each instanceof Y.Item && !each.deleted && each.length > 1)
    expect(() =>
      attempt(
        doc,
        () => {
          doc.getMap('map').set('made', 1)
          const ranges = doc._transaction!.deleteSet.clients
          ranges.set(item!.id.client, [...(ranges.get(item!.id.client) ?? []), { clock: item!.id.clock, len: 1 } as never])
        },
        nothingKept,
      ),
    ).toThrow('The change was made whole')
    expect(doc.getMap('map').get('made')).toBe(1)
    expect(sent).toHaveLength(1)
  })
})

describe('making a change whole or not at all', () => {
  it('takes back what it made when it throws, alone', () => {
    const doc = populated()
    const before = standing(doc)
    expect(() => atomically(doc, () => (doc.getMap('map').set('x', 1), doc.getArray('list').delete(0, 1), (() => { throw new Error('stop') })()))).toThrow('stop')
    expect(standing(doc)).toEqual(before)
  })

  it('is part of a transaction already open, which its opener makes whole', () => {
    const doc = populated()
    const sent: Uint8Array[] = []
    doc.on('update', (update: Uint8Array) => sent.push(update))
    doc.transact(() => {
      doc.getMap('map').set('outer', 1)
      atomically(doc, () => doc.getMap('map').set('inner part', 2))
    })
    expect(sent).toHaveLength(1)
    expect(doc.getMap('map').toJSON()).toMatchObject({ outer: 1, 'inner part': 2 })
  })
})

describe('what else listens to a document', () => {
  it('leaves a slimmed document slim and its encoding as it was, and slims what a kept change adds', () => {
    const doc = populated()
    doc.getArray('list').push(['six', 'seven'])
    slim(doc)
    const before = standing(doc)
    attempt(doc, () => doc.getArray('list').insert(1, ['x', 'y']), nothingKept)
    expect(standing(doc)).toEqual(before)
    attempt(doc, () => doc.getArray('list').push(['kept']), () => true)
    const last = (doc.getArray('list') as unknown as { _start: Y.Item })._start
    let item: Y.Item | null = last
    while (item!.right) item = item!.right as Y.Item
    const values = (item!.content as unknown as { arr: unknown[] }).arr
    expect(values).toEqual(['six', 'seven', 'kept'])
    expect(values.length).toBe(item!.length)
  })

  it('leaves the bound on its size where it was, and adds to it what a kept change sends', () => {
    const doc = new Y.Doc()
    const size = sizeOf(doc)
    doc.getMap('map').set('a', 'x'.repeat(100))
    const bound = size.bound()
    attempt(doc, () => doc.getMap('map').set('b', 'y'.repeat(1000)), nothingKept)
    expect(size.bound()).toBe(bound)
    attempt(doc, () => doc.getMap('map').set('b', 'z'), () => true)
    expect(size.bound()).toBeGreaterThan(bound)
  })

  it('leaves an editor’s undo as it was: what was typed before still undoes', () => {
    const doc = populated()
    const text = doc.getXmlFragment('xml')
    const words = (text.get(0) as Y.XmlElement).get(0) as Y.XmlText
    const undo = new Y.UndoManager(text, { trackedOrigins: new Set(['editor']) })
    doc.transact(() => words.insert(0, 'Typed '), 'editor')
    expect(undo.undoStack).toHaveLength(1)
    attempt(doc, () => (words.insert(0, 'Agent '), text.delete(0, 1)), nothingKept)
    expect(undo.undoStack).toHaveLength(1)
    undo.undo()
    expect(words.toString()).toBe('Some words here')
    undo.redo()
    expect(words.toString()).toBe('Typed Some words here')
  })

  it('gives an undo watching the whole document, as a read-only guard does, nothing to undo', () => {
    const doc = populated()
    const guard = new Y.UndoManager(doc, { captureTimeout: 0, captureTransaction: (tr) => tr.local, trackedOrigins: new Set([null]) })
    const before = standing(doc)
    attempt(doc, () => doc.getMap('map').set('x', 1), nothingKept)
    while (guard.undoStack.length > 0) guard.undo()
    expect(standing(doc)).toEqual(before)
  })
})

describe('the Yjs this reaches into', () => {
  it('is the version it was written against, pinned exactly by every package', () => {
    const require = createRequire(import.meta.url)
    expect((require('yjs/package.json') as { version: string }).version).toBe('13.6.32')
    for (const manifest of ['../../package.json', '../../../client/package.json', '../../../worker/package.json']) {
      expect((require(manifest) as { dependencies: Record<string, string> }).dependencies.yjs).toBe('13.6.32')
    }
  })

  it('keeps the structures it reads and writes where it expects them', () => {
    const doc = populated()
    const structs = doc.store.clients.get(doc.clientID)! as (Y.Item | Y.GC)[]
    const item = structs.find((each): each is Y.Item => each instanceof Y.Item && each.parentSub === null && !each.deleted)!
    expect(item.left === null || item.left instanceof Y.Item).toBe(true)
    expect('right' in item && 'parent' in item && 'parentSub' in item && typeof item.info === 'number' && typeof item.countable === 'boolean').toBe(true)
    item.deleted = true
    expect(item.deleted).toBe(true)
    item.deleted = false
    expect(item.deleted).toBe(false)
    const list = doc.getArray('list') as unknown as Y.AbstractType<unknown>
    expect(list._start).toBeInstanceOf(Y.Item)
    expect(list._map).toBeInstanceOf(Map)
    expect(list._length).toBe(doc.getArray('list').length)
    expect(Array.isArray(list._searchMarker)).toBe(true)
    expect(doc.store.pendingStructs).toBeNull()
    expect(doc.store.pendingDs).toBeNull()
    expect(doc._transaction).toBeNull()
    doc.transact((tr) => {
      expect(doc._transaction).toBe(tr)
      expect(tr.deleteSet.clients).toBeInstanceOf(Map)
      expect(tr.changed).toBeInstanceOf(Map)
      expect(tr.changedParentTypes).toBeInstanceOf(Map)
      expect(Array.isArray(tr._mergeStructs)).toBe(true)
      expect(tr.subdocsAdded).toBeInstanceOf(Set)
      expect(tr.subdocsRemoved).toBeInstanceOf(Set)
      expect((tr as unknown as { subdocsLoaded: Set<Y.Doc> }).subdocsLoaded).toBeInstanceOf(Set)
      expect((tr as unknown as { _needFormattingCleanup: boolean })._needFormattingCleanup).toBe(false)
      expect(tr.beforeState).toBeInstanceOf(Map)
    })
    expect(typeof Y.UpdateEncoderV1).toBe('function')
    expect(typeof item.write).toBe('function')
  })
})
