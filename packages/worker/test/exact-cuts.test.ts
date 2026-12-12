import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { deleteRecord, richText, setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { History, SESSION_GAP_MS } from '../src/history'
import { SavedDocument } from '../src/saved-document'
import { memoryStorage } from './history-storage'

afterEach(() => {
  vi.restoreAllMocks()
})

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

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

/** One room's storage and the room waking over it, written to by whoever the change came from; each copy's number drawn from `client`. */
function world(client: () => number) {
  const store = memoryStorage()
  const start = Date.UTC(2026, 10, 2)
  let now = start
  let previous: SavedDocument | null = null
  const wake = async () => {
    await previous?.whenFilled()
    const doc = new Y.Doc()
    doc.clientID = client()
    const history = new History(store)
    const saved = new SavedDocument(store, history, () => 'doc_a', () => {})
    await saved.load(doc, () => now)
    history.watch(doc, (origin) => (typeof origin === 'string' ? origin : 'room'), () => now)
    previous = saved
    return { doc, history, saved }
  }
  return { store, start, wake, now: () => now, pass: (ms: number) => (now += ms), at: (time: number) => (now = Math.max(now, time)) }
}

type World = ReturnType<typeof world>

/** Each cut the figures offer, with what they say it frees and what a discard on a copy of the storage frees. */
async function cutsOffered(room: World) {
  const woken = await room.wake()
  await woken.saved.startFill()
  const sizes = await woken.saved.historySizes(woken.doc, room.now())
  const kept = new Map([...room.store.data].map(([key, value]) => [key, structuredClone(value)]))
  const restore = () => {
    room.store.data.clear()
    for (const [key, value] of kept) room.store.data.set(key, structuredClone(value))
  }
  const cuts: { day: string; predicted: number | null; freed: number }[] = []
  for (const [day, before, predicted] of [...sizes.days.map((each) => [each.day, each.start, each.frees] as const), ['all', room.now(), sizes.stored - sizes.contents] as const]) {
    const copy = await room.wake()
    const was = copy.saved.bytes
    await copy.saved.discardHistory(copy.doc, before, room.now())
    cuts.push({ day, predicted, freed: was - (await room.wake()).saved.bytes })
    restore()
  }
  return { sizes, cuts }
}

/**
 * Several people at once over `days` days, each on a copy of their own that
 * goes offline now and then: records added, values overwritten and cleared,
 * records deleted, rich text typed, cut and formatted, a stretch now and then
 * running across midnight, the room sleeping between stretches and thinning
 * its history as a room does.
 */
async function busy(seed: number, days: number, keep: number) {
  const r = random(seed)
  // Ids drawn from the seed too, so a seed makes the same history every time.
  const ids = random(seed + 7919)
  vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
    const bytes = new Uint8Array(array!.buffer, array!.byteOffset, array!.byteLength)
    for (let index = 0; index < bytes.length; index++) bytes[index] = ids.int(0, 255)
    return array
  })
  const room = world(() => r.int(1, 2 ** 31))
  room.pass(9 * HOUR)
  let woken = await room.wake()
  const name = addField(woken.doc, { name: 'Name', kind: 'text' }).id
  const notes = addField(woken.doc, { name: 'Notes', kind: 'text' }).id
  const body = addField(woken.doc, { name: 'Body', kind: 'richtext' }).id
  await woken.saved.save(woken.doc)
  const people = ['ana', 'ben', 'cy'].map((who) => {
    const doc = new Y.Doc()
    doc.clientID = r.int(1, 2 ** 31)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(woken.doc))
    const copy = { who, doc, online: true, outbox: [] as Uint8Array[], inbox: [] as Uint8Array[] }
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'remote') copy.outbox.push(update)
    })
    return copy
  })
  const word = () => r.pick(['plum', 'fig', 'oak', 'tern', 'kiln', 'moss', 'reed', 'quay'])
  const words = (most: number) => Array.from({ length: r.int(1, most) }, word).join(' ')
  const save = async () => {
    await woken.saved.save(woken.doc)
    if (woken.history.compactDue(room.now())) await woken.saved.thinHistory(room.now(), keep)
  }
  const act = (doc: Y.Doc) => {
    const ids = listRecords(doc).map((record) => record.id)
    const roll = r.next()
    if (roll < 0.25 || ids.length < 4) addRecord(doc, { values: { [name]: words(3), [notes]: words(6) } })
    else if (roll < 0.55) setValue(doc, r.pick(ids), r.pick([name, notes]), r.next() < 0.15 ? null : words(5))
    else if (roll < 0.65) deleteRecord(doc, r.pick(ids))
    else {
      const fragment = richText(doc, r.pick(ids), body)
      doc.transact(() => {
        if (fragment.length === 0 || r.next() < 0.1) {
          const paragraph = new Y.XmlElement('paragraph')
          const text = new Y.XmlText()
          paragraph.insert(0, [text])
          fragment.insert(fragment.length, [paragraph])
          text.insert(0, words(8))
          return
        }
        const text = (fragment.get(r.int(0, fragment.length - 1)) as Y.XmlElement).get(0) as Y.XmlText
        const roll = r.next()
        if (roll < 0.55) text.insert(r.int(0, text.length), `${words(3)} `)
        else if (roll < 0.85 && text.length > 6) {
          const length = r.int(1, 5)
          text.delete(r.int(0, text.length - length), length)
        } else if (roll < 0.95) text.format(0, Math.min(text.length, 5), { strong: {} })
        else fragment.delete(r.int(0, fragment.length - 1), 1)
      })
    }
  }
  const deliver = async (person: (typeof people)[number]) => {
    for (const update of person.outbox) {
      Y.applyUpdate(woken.doc, update, person.who)
      for (const other of people) if (other !== person) other.inbox.push(update)
      room.pass(r.int(1, 90) * 1000)
      if (r.next() < 0.4) await save()
    }
    person.outbox = []
  }
  /**
   * One or two people each typing into a value of their own across midnight,
   * their keystrokes interleaved, the second sometimes starting only after
   * midnight, the room sleeping on the way now and then: runs that overlap
   * and run into the next day.
   */
  const across = async () => {
    const typists = people.slice(0, r.next() < 0.6 ? 2 : 1).filter((person) => person.online)
    const midnight = Math.ceil(room.now() / DAY) * DAY
    const late = r.next() < 0.5 ? midnight + r.int(1, 10) * 60_000 : 0
    const records = typists.map((person) => {
      for (const update of person.inbox) Y.applyUpdate(person.doc, update, 'remote')
      person.inbox = []
      const ids = listRecords(person.doc).map((record) => record.id)
      return ids.length === 0 ? null : r.pick(ids)
    })
    for (let typed = 1; room.now() < midnight + r.int(1, 20) * 60_000; typed++) {
      for (const [index, person] of typists.entries()) {
        if (records[index] === null || (index === 1 && room.now() < late)) continue
        setValue(person.doc, records[index]!, name, `${person.who} typed ${typed}`)
        await deliver(person)
      }
      room.pass(r.int(1, 5) * 60_000)
      if (r.next() < 0.1) {
        await save()
        woken = await room.wake()
      }
    }
  }
  for (let day = 0; day < days; day++) {
    for (const at of [9 * HOUR, 14 * HOUR, r.next() < 0.4 ? DAY - r.int(1, 40) * 60_000 : 20 * HOUR]) {
      if (r.next() < 0.25) continue
      room.at(room.start + day * DAY + at)
      if (r.next() < 0.5) {
        await save()
        woken = await room.wake()
      }
      for (const person of people) if (r.next() < 0.15) person.online = !person.online
      people[0]!.online = true
      for (let count = r.int(5, 40); count > 0; count--) {
        const person = r.pick(people)
        if (person.online) {
          for (const update of person.inbox) Y.applyUpdate(person.doc, update, 'remote')
          person.inbox = []
        }
        act(person.doc)
        if (person.online) await deliver(person)
      }
      if (at > 20 * HOUR && r.next() < 0.6) await across()
      await save()
      if (r.next() < 0.3) room.pass(2 * SESSION_GAP_MS)
    }
  }
  for (const person of people) {
    for (const update of person.inbox) Y.applyUpdate(person.doc, update, 'remote')
    person.inbox = []
    await deliver(person)
  }
  await save()
  room.at(room.start + (days + 1) * DAY + 9 * HOUR)
  return room
}

describe('what the figures say a cut frees', () => {
  it('is to the byte what the cut frees, for every cut they offer, in histories of several people at once', async () => {
    const off: string[] = []
    let crossed = 0
    // Steps begun after midnight while a run from before it went on, which belong to the day before.
    let laterBegun = 0
    for (const seed of [1, 2, 3, 4, 5]) {
      const room = await busy(seed, 16, 8)
      const steps = (await (await room.wake()).history.whole()).steps
      crossed += steps.filter((step) => Math.floor(step.from / DAY) !== Math.floor(step.to / DAY)).length
      const entries = [...room.store.data].filter(([key]) => key.startsWith('history:entry:')).map(([, entry]) => entry as { from: number; day: number })
      laterBegun += entries.filter((entry) => entry.day < Math.floor(entry.from / DAY) * DAY).length
      const { cuts } = await cutsOffered(room)
      for (const cut of cuts) if (cut.predicted !== cut.freed) off.push(`seed ${seed} ${cut.day}: says ${cut.predicted}, frees ${cut.freed}`)
      // No discard stores more than before.
      for (const cut of cuts) expect(cut.freed).toBeGreaterThanOrEqual(0)
    }
    expect(off).toEqual([])
    expect(crossed).toBeGreaterThan(0)
    expect(laterBegun).toBeGreaterThan(0)
  }, 60_000)
})

describe('closing a day', () => {
  it('records every day steps belong to on the room’s own document, the last as the room wakes the day after, leaving nothing for a fill', async () => {
    for (const seed of [6, 7]) {
      const room = await busy(seed, 12, 8)
      const woken = await room.wake()
      expect(woken.history.daysUnrecorded).toBe(false)
      const belong = [...new Set([...room.store.data].filter(([key]) => key.startsWith('history:entry:')).map(([, entry]) => (entry as { day: number }).day))].sort()
      const recorded = [...room.store.data.keys()].filter((key) => key.startsWith('history:day:')).map((key) => Number(key.slice('history:day:'.length)))
      expect(recorded.filter((day) => belong.includes(day)).sort()).toEqual(belong)
    }
  }, 60_000)
})
