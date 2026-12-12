import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { normalize } from './normalize'
import { deleteRecord, richText, setValue } from './records'
import { slim } from './slim'
import { addField, addRecord, listRecords } from './things'

/** A seeded stream of numbers in [0, 1). */
function random(seed: number) {
  let state = seed >>> 0 || 1
  const next = () => {
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    return state / 2 ** 32
  }
  return { next, int: (low: number, high: number) => low + Math.floor(next() * (high - low + 1)), pick: <T>(list: T[]) => list[Math.floor(next() * list.length)]! }
}

const encoded = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc)

/** What each of `source`'s top-level types reads as in `doc`, each read as what it is. */
const read = (doc: Y.Doc, source: Y.Doc) => Object.fromEntries([...source.share.keys()].sort().map((name) => [name, name.startsWith('rt|') ? doc.getXmlFragment(name).toJSON() : doc.getMap(name).toJSON()]))

function loaded(update: Uint8Array): Y.Doc {
  const doc = new Y.Doc({ gc: true })
  Y.applyUpdate(doc, update)
  return doc
}

/** Each struct of each writer as its kind, clock and length, the way the document lays them out. */
const layout = (doc: Y.Doc) => [...doc.store.clients.entries()].sort(([a], [b]) => a - b).map(([, structs]) => structs.map((struct) => `${struct.constructor.name} ${struct.id.clock}+${struct.length}`))

/**
 * A room's document as it takes one person's record, a value both people
 * rewrite, and the second person's deletion of the record, each a change of
 * its own: the first person's values end up as removed structs side by side
 * that no change merged, which a copy loaded from the encoding holds merged.
 */
function unmerged(): Y.Doc {
  const ana = new Y.Doc()
  ana.clientID = 1
  const ben = new Y.Doc()
  ben.clientID = 2
  const room = new Y.Doc({ gc: true })
  const send = (from: Y.Doc, change: () => void) => {
    const before = Y.encodeStateVector(from)
    change()
    Y.applyUpdate(room, Y.encodeStateAsUpdate(from, before))
  }
  send(ana, () =>
    ana.transact(() => {
      const record = new Y.Map()
      ana.getMap('records').set('r0', record)
      record.set('a', 'x')
    }),
  )
  send(ana, () => (ana.getMap('records').get('r0') as Y.Map<string>).set('b', 'y'))
  Y.applyUpdate(ben, encoded(room))
  send(ben, () => (ben.getMap('records').get('r0') as Y.Map<string>).set('b', 'z'))
  send(ben, () => (ben.getMap('records').get('r0') as Y.Map<string>).set('a', 'z'))
  send(ben, () => ben.getMap('records').delete('r0'))
  return room
}

/**
 * Three people's copies over `steps` changes, synced to a room's document
 * now and then and out of order: records added, values rewritten and
 * cleared, records deleted with what they hold, rich text typed, cut and
 * formatted. Answers the room's document and every update it took, in order.
 */
function worked(seed: number, steps: number) {
  const r = random(seed)
  const room = new Y.Doc({ gc: true })
  const updates: Uint8Array[] = []
  room.on('update', (update: Uint8Array) => updates.push(update))
  const name = addField(room, { name: 'Name', kind: 'text' }).id
  const body = addField(room, { name: 'Body', kind: 'richtext' }).id
  const people = [1, 2, 3].map((client) => {
    const doc = new Y.Doc({ gc: true })
    doc.clientID = client * 1000
    Y.applyUpdate(doc, encoded(room))
    return { doc, sent: Y.encodeStateVector(doc) }
  })
  const word = () => r.pick(['plum', 'fig', 'oak', 'tern', 'kiln', 'moss'])
  for (let step = 0; step < steps; step++) {
    const person = r.pick(people)
    const doc = person.doc
    if (r.next() < 0.5) Y.applyUpdate(doc, Y.encodeStateAsUpdate(room, Y.encodeStateVector(doc)))
    const ids = listRecords(doc).map((record) => record.id)
    const roll = r.next()
    if (roll < 0.25 || ids.length < 3) addRecord(doc, { values: { [name]: `${word()} ${word()}` } })
    else if (roll < 0.5) setValue(doc, r.pick(ids), name, r.next() < 0.2 ? null : `${word()} ${word()} ${word()}`)
    else if (roll < 0.62) deleteRecord(doc, r.pick(ids))
    else {
      const fragment = richText(doc, r.pick(ids), body)
      doc.transact(() => {
        if (fragment.length === 0) {
          const paragraph = new Y.XmlElement('paragraph')
          const text = new Y.XmlText()
          paragraph.insert(0, [text])
          fragment.insert(0, [paragraph])
          text.insert(0, `${word()} ${word()} ${word()}`)
          return
        }
        const text = (fragment.get(r.int(0, fragment.length - 1)) as Y.XmlElement).get(0) as Y.XmlText
        const roll = r.next()
        if (roll < 0.5) text.insert(r.int(0, text.length), `${word()} `)
        else if (roll < 0.8 && text.length > 4) text.delete(r.int(0, text.length - 3), r.int(1, 3))
        else text.format(0, Math.min(3, text.length), { strong: {} })
      })
    }
    if (r.next() < 0.7) {
      Y.applyUpdate(room, Y.encodeStateAsUpdate(doc, person.sent))
      person.sent = Y.encodeStateVector(doc)
    }
  }
  for (const person of people) Y.applyUpdate(room, Y.encodeStateAsUpdate(person.doc, person.sent))
  return { room, updates }
}

/**
 * The room's state rebuilt the ways a history rebuilds it: from a state
 * encoded part-way, as an oldest state is, then every update after it, some
 * gathered into one, as a step that grew or a day's steps merged are.
 */
function replayed(seed: number, updates: Uint8Array[]): Y.Doc {
  const r = random(seed)
  const from = r.int(0, updates.length)
  const doc = new Y.Doc({ gc: true })
  if (from > 0) Y.applyUpdate(doc, encoded(loaded(Y.mergeUpdates(updates.slice(0, from)))))
  for (let index = from; index < updates.length; ) {
    const length = r.int(1, 4)
    Y.applyUpdate(doc, Y.mergeUpdates(updates.slice(index, index + length)))
    index += length
  }
  return doc
}

describe('normalising a document', () => {
  it('lays the same state out the same way, however a document came to hold it', () => {
    let differed = 0
    for (let seed = 1; seed <= 40; seed++) {
      const { room, updates } = worked(seed, 120)
      const replay = replayed(seed, updates)
      if (encoded(room).byteLength !== encoded(replay).byteLength) differed++
      normalize(room)
      normalize(replay)
      expect(encoded(room)).toEqual(encoded(replay))
      expect(layout(room)).toEqual(layout(replay))
    }
    // The case it is for: copies of one state that encode differently before it.
    expect(differed).toBeGreaterThan(0)
  })

  it('changes nothing a document holds, reads or syncs', () => {
    const { room } = worked(7, 150)
    const before = { json: read(room, room), vector: Y.encodeStateVector(room), snapshot: Y.snapshot(room) }
    const peer = loaded(encoded(room))
    normalize(room)
    expect(read(room, room)).toEqual(before.json)
    expect(Y.encodeStateVector(room)).toEqual(before.vector)
    expect(Y.equalSnapshots(Y.snapshot(room), before.snapshot)).toBe(true)
    const reloaded = loaded(encoded(room))
    expect(read(reloaded, room)).toEqual(before.json)
    expect(Y.equalSnapshots(Y.snapshot(reloaded), before.snapshot)).toBe(true)

    // Both go on changing, and meet.
    const name = addField(peer, { name: 'Later', kind: 'text' }).id
    addRecord(room, {})
    const [first] = listRecords(peer)
    setValue(peer, first!.id, name, 'from the peer')
    deleteRecord(room, listRecords(room)[1]!.id)
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(room, Y.encodeStateVector(peer)))
    Y.applyUpdate(room, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(room)))
    expect(read(room, room)).toEqual(read(peer, room))
    expect(Y.equalSnapshots(Y.snapshot(room), Y.snapshot(peer))).toBe(true)
  })

  it('is done once: normalising again merges nothing, and a copy loaded from the encoding encodes to it', () => {
    const { room } = worked(3, 150)
    normalize(room)
    const once = encoded(room)
    expect(normalize(room)).toBe(0)
    expect(encoded(room)).toEqual(once)
    expect(encoded(loaded(once))).toEqual(once)
  })

  it('leaves a slimmed document slimmed: it encodes, reads and takes later changes as one only normalised', () => {
    const { room } = worked(5, 150)
    const plain = loaded(encoded(room))
    const slimmed = loaded(encoded(room))
    slim(slimmed)
    normalize(plain)
    normalize(slimmed)
    expect(encoded(slimmed)).toEqual(encoded(plain))
    // A merge joins two items' values into a new array, so no item shares one with another.
    const arrays = [...slimmed.store.clients.values()].flatMap((structs) => structs.flatMap((struct) => (struct instanceof Y.Item && struct.content instanceof Y.ContentAny ? [(struct.content as unknown as { arr: unknown[] }).arr] : [])))
    expect(arrays.length).toBeGreaterThan(10)
    expect(new Set(arrays).size).toBe(arrays.length)

    const later = loaded(encoded(room))
    addRecord(later, { values: { [addField(later, { name: 'Later', kind: 'text' }).id]: 'arrived' } })
    const change = Y.encodeStateAsUpdate(later, Y.encodeStateVector(room))
    Y.applyUpdate(plain, change)
    Y.applyUpdate(slimmed, change)
    expect(encoded(slimmed)).toEqual(encoded(plain))
    expect(read(slimmed, room)).toEqual(read(plain, room))
  })
})

describe('the parts of Yjs that normalising relies on', () => {
  // Checked against yjs 13.6.32. If one of these fails, read `normalize.ts` against the new Yjs before changing either.
  it('still leaves neighbours unmerged that a loaded copy holds merged, and merges them as Yjs merges its own', () => {
    const room = unmerged()
    expect(room.store.clients).toBeInstanceOf(Map)
    expect(layout(room)).toEqual([['Item 0+1', 'GC 1+1', 'GC 2+1'], ['GC 0+2']])
    const copy = loaded(encoded(room))
    expect(layout(copy)).toEqual([['Item 0+1', 'GC 1+2'], ['GC 0+2']])
    expect(encoded(room).byteLength).toBeGreaterThan(encoded(copy).byteLength)

    expect(normalize(room)).toBe(1)
    expect(layout(room)).toEqual(layout(copy))
    expect(encoded(room)).toEqual(encoded(copy))
  })

  it('still keeps under each key of a map an item the document holds', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const replay = replayed(seed, worked(seed, 120).updates)
      normalize(replay)
      for (const structs of replay.store.clients.values()) {
        for (const struct of structs) {
          if (!(struct instanceof Y.Item) || !(struct.content instanceof Y.ContentType)) continue
          for (const item of struct.content.type._map.values()) {
            const held = replay.store.clients.get(item.id.client)!
            expect(held[Y.findIndexSS(held, item.id.clock)]).toBe(item)
          }
        }
      }
    }
  })
})
