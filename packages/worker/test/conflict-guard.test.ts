import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { listPlaceConflicts, settlePlaceConflict } from '@mind-meld/document/collab/place-conflicts'
import { listConflicts, renameField, setValue } from '@mind-meld/document/collab/records'
import { restoreInto } from '@mind-meld/document/collab/restore'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { addConflicts } from '../src/conflicts'
import { ConflictGuard } from '../src/conflict-guard'
import { History } from '../src/history'
import type { Loss } from '../src/history-lost'
import { memoryStorage } from './history-storage'

/**
 * A room as `Room` runs one: it adds as conflicts what its combining chose between and
 * then checks every conflict entry, writing both as itself. Copies send their changes
 * under their person's id. `wake` starts the room again from what it stored.
 */
async function room() {
  const storage = memoryStorage()
  let server = new Y.Doc()
  let history: History
  let guard: ConflictGuard
  let writing: string | null = null
  const conflictsFound: Loss[] = []
  const writerFor = (origin: unknown) => writing ?? (typeof origin === 'string' ? origin : 'unknown')
  const asRoom = (work: () => void) => {
    writing = 'system'
    try {
      work()
    } finally {
      writing = null
    }
  }
  const open = async (state: Uint8Array | null) => {
    server = new Y.Doc()
    if (state) Y.applyUpdate(server, state)
    history = new History(storage)
    await history.open(state, 0)
    history.watch(server, writerFor, () => 0, (found) => conflictsFound.push(...found))
    guard = new ConflictGuard(storage)
    await guard.load()
    guard.watch(server, writerFor, (at) => history.writerOf(at), (origin) => writerFor(origin) === 'system')
    asRoom(() => guard.review(server, (at) => history.writerOf(at)))
    await guard.flush()
  }
  await open(null)
  const settle = async () => {
    asRoom(() => addConflicts(server, conflictsFound.splice(0), (at) => history.writerOf(at)))
    asRoom(() => guard.check(server))
    await guard.flush()
  }
  const copy = () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server))
    return doc
  }
  const send = async (doc: Y.Doc, by: string) => {
    Y.applyUpdate(server, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(server)), by)
    await settle()
  }
  const receive = (doc: Y.Doc) => Y.applyUpdate(doc, Y.encodeStateAsUpdate(server, Y.encodeStateVector(doc)))
  const ana = copy()
  const name = addField(ana, { name: 'Name', kind: 'text' })
  const record = addRecord(ana, { values: { [name.id]: 'first' } })
  await send(ana, 'ana')
  const ben = copy()
  return {
    get server() {
      return server
    },
    storage,
    ana,
    ben,
    name,
    record,
    send,
    receive,
    copy,
    /** Sleep, losing whatever was not yet checked or recorded, and wake from what was saved. */
    wake: async () => {
      await history.flush()
      await open(Y.encodeStateAsUpdate(server))
    },
    asRoom,
    writers: () => guard.writers(server),
  }
}

type Room = Awaited<ReturnType<typeof room>>

/** Ana and Ben set the record's name without seeing each other's, and both copies hear of it. */
async function inConflict(at: Room) {
  setValue(at.ana, at.record.id, at.name.id, 'from ana')
  setValue(at.ben, at.record.id, at.name.id, 'from ben')
  await at.send(at.ana, 'ana')
  await at.send(at.ben, 'ben')
  at.receive(at.ana)
  at.receive(at.ben)
}

const sorted = <T extends { value: unknown }>(candidates: readonly T[] | undefined) => [...(candidates ?? [])].sort((a, b) => String(a.value).localeCompare(String(b.value)))
const candidates = (doc: Y.Doc) => sorted(listRecords(doc)[0]!.conflicts?.[Object.keys(listRecords(doc)[0]!.conflicts ?? {})[0]!])
const conflictKeys = (doc: Y.Doc) => [...doc.getMap('conflicts').keys()]

describe('the writer of each value in conflict, as the room recorded it', () => {
  it('records each value in conflict under the id of who sent it', async () => {
    const at = await room()
    await inConflict(at)
    expect(candidates(at.server)).toEqual([
      { value: 'from ana', by: 'ana' },
      { value: 'from ben', by: 'ben' },
    ])
  })

  it('adds the value that stands under who wrote it, when they wrote it without having seen the conflict', async () => {
    const at = await room()
    setValue(at.ana, at.record.id, at.name.id, 'from ana')
    setValue(at.ben, at.record.id, at.name.id, 'from ben')
    await at.send(at.ana, 'ana')
    await at.send(at.ben, 'ben')
    // Ana has Ben's value, as combining left it, and not yet the conflict.
    Y.applyUpdate(at.ana, Y.encodeStateAsUpdate(at.ben, Y.encodeStateVector(at.ana)))
    setValue(at.ana, at.record.id, at.name.id, 'again')
    await at.send(at.ana, 'ana')
    expect(listConflicts(at.server)).toHaveLength(1)
    expect(candidates(at.server)).toEqual([
      { value: 'again', by: 'ana' },
      { value: 'from ana', by: 'ana' },
      { value: 'from ben', by: 'ben' },
    ])
  })

  it('adds the name that stands under who wrote it, when they renamed without having seen the conflict', async () => {
    const at = await room()
    renameField(at.ana, at.name.id, 'Title')
    renameField(at.ben, at.name.id, 'Label')
    await at.send(at.ana, 'ana')
    await at.send(at.ben, 'ben')
    Y.applyUpdate(at.ana, Y.encodeStateAsUpdate(at.ben, Y.encodeStateVector(at.ana)))
    renameField(at.ana, at.name.id, 'Heading')
    await at.send(at.ana, 'ana')
    const [renamed] = listPlaceConflicts(at.server)
    expect(renamed).toMatchObject({ standing: 'Heading' })
    expect(sorted(renamed!.candidates)).toEqual([
      { value: 'Heading', by: 'ana' },
      { value: 'Label', by: 'ben' },
      { value: 'Title', by: 'ana' },
    ])
  })

  it('puts back the writer a copy wrote over, for every user', async () => {
    const at = await room()
    await inConflict(at)
    const key = conflictKeys(at.ben).find((each) => (at.ben.getMap('conflicts').get(each) as { value: string }).value === 'from ana')!
    at.ben.getMap('conflicts').set(key, { value: 'from ana', writer: 'ben' })
    await at.send(at.ben, 'ben')
    at.receive(at.ben)
    for (const doc of [at.server, at.ben]) expect(candidates(doc)).toEqual([
      { value: 'from ana', by: 'ana' },
      { value: 'from ben', by: 'ben' },
    ])
  })

  it('puts back a value a copy changed under a writer', async () => {
    const at = await room()
    await inConflict(at)
    const key = conflictKeys(at.ben).find((each) => (at.ben.getMap('conflicts').get(each) as { value: string }).value === 'from ana')!
    at.ben.getMap('conflicts').set(key, { value: 'what ana never wrote', writer: 'ana' })
    await at.send(at.ben, 'ben')
    expect(candidates(at.server).map((each) => each.value)).toEqual(['from ana', 'from ben'])
  })

  it('takes out a conflict entry a copy wrote itself, under anyone', async () => {
    const at = await room()
    await inConflict(at)
    at.ben.getMap('conflicts').set(`records|${at.record.id}|${at.name.id}|forged`, { value: 'from cleo', writer: 'cleo' })
    at.ben.getMap('conflicts').set(`fields|${at.name.id}|name|forged`, { value: 'Title', writer: 'ana' })
    await at.send(at.ben, 'ben')
    at.receive(at.ben)
    for (const doc of [at.server, at.ben]) {
      expect(candidates(doc).map((each) => each.value)).toEqual(['from ana', 'from ben'])
      expect(conflictKeys(doc).filter((key) => !key.startsWith('records|'))).toEqual([])
    }
  })

  it('still holds every conflict entry to its record after the room sleeps and wakes', async () => {
    const at = await room()
    await inConflict(at)
    await at.wake()
    const key = conflictKeys(at.ben)[0]!
    at.ben.getMap('conflicts').set(key, { value: (at.ben.getMap('conflicts').get(key) as { value: string }).value, writer: 'cleo' })
    await at.send(at.ben, 'ben')
    expect(candidates(at.server).map((each) => each.by)).toEqual(['ana', 'ben'])
  })

  it('lets a copy settle a conflict by keeping one, and keeps it settled', async () => {
    const at = await room()
    await inConflict(at)
    setValue(at.ana, at.record.id, at.name.id, 'from ben')
    await at.send(at.ana, 'ana')
    at.receive(at.ben)
    for (const doc of [at.server, at.ben]) {
      expect(listConflicts(doc)).toEqual([])
      expect(listRecords(doc)[0]!.values[at.name.id]).toBe('from ben')
    }
  })

  it('lets a copy settle a name in conflict', async () => {
    const at = await room()
    renameField(at.ana, at.name.id, 'Title')
    renameField(at.ben, at.name.id, 'Label')
    await at.send(at.ana, 'ana')
    await at.send(at.ben, 'ben')
    at.receive(at.ana)
    settlePlaceConflict(at.ana, { map: 'fields', id: at.name.id, key: 'name' }, 'Title')
    await at.send(at.ana, 'ana')
    expect(listPlaceConflicts(at.server)).toEqual([])
    expect(at.server.getMap('conflicts').size).toBe(0)
  })

  it('lets a copy restore a version that held a conflict, which comes back under the writers the room recorded', async () => {
    const at = await room()
    await inConflict(at)
    const before = new Y.Doc()
    Y.applyUpdate(before, Y.encodeStateAsUpdate(at.server))
    setValue(at.ana, at.record.id, at.name.id, 'settled')
    await at.send(at.ana, 'ana')
    at.receive(at.ana)
    expect(listConflicts(at.server)).toEqual([])
    restoreInto(at.ana, before, { id: 'r1', of: 1 })
    await at.send(at.ana, 'ana')
    expect(candidates(at.server)).toEqual([
      { value: 'from ana', by: 'ana' },
      { value: 'from ben', by: 'ben' },
    ])
  })

  it('answers who its conflict entries name, from its own record', async () => {
    const at = await room()
    await inConflict(at)
    expect(at.writers().sort()).toEqual(['ana', 'ben'])
  })
})

describe('a record’s value and a name in conflict at once, in the one map', () => {
  /** Ana and Ben each set the record's name and the field's name without seeing the other's. */
  async function bothInConflict() {
    const at = await room()
    setValue(at.ana, at.record.id, at.name.id, 'from ana')
    renameField(at.ana, at.name.id, 'Title')
    setValue(at.ben, at.record.id, at.name.id, 'from ben')
    renameField(at.ben, at.name.id, 'Label')
    await at.send(at.ana, 'ana')
    await at.send(at.ben, 'ben')
    at.receive(at.ana)
    at.receive(at.ben)
    return at
  }
  const label = (doc: Y.Doc) => sorted(listPlaceConflicts(doc)[0]?.candidates)
  const valueKey = (at: Room) => conflictKeys(at.ben).find((key) => key.startsWith(`records|${at.record.id}|${at.name.id}|`))!
  const nameKey = (at: Room) => conflictKeys(at.ben).find((key) => key.startsWith(`fields|${at.name.id}|name|`))!

  it('records every entry of both under the key it has in the document', async () => {
    const at = await bothInConflict()
    expect(candidates(at.server)).toEqual([
      { value: 'from ana', by: 'ana' },
      { value: 'from ben', by: 'ben' },
    ])
    expect(label(at.server)).toEqual([
      { value: 'Label', by: 'ben' },
      { value: 'Title', by: 'ana' },
    ])
    const recorded = [...at.storage.data.keys()].filter((key) => key.startsWith('flagged:')).map((key) => key.slice('flagged:'.length))
    expect(recorded.sort()).toEqual(conflictKeys(at.server).sort())
  })

  it('puts back an entry of either kind a copy altered', async () => {
    const at = await bothInConflict()
    at.ben.getMap('conflicts').set(valueKey(at), { value: 'what ana never wrote', writer: 'ben' })
    at.ben.getMap('conflicts').set(nameKey(at), { value: 'Heading', writer: 'ben' })
    await at.send(at.ben, 'ben')
    expect(candidates(at.server).map((each) => each.value)).toEqual(['from ana', 'from ben'])
    expect(label(at.server).map((each) => each.value)).toEqual(['Label', 'Title'])
  })

  it('takes out an entry of either kind a copy forged, and leaves the rest', async () => {
    const at = await bothInConflict()
    const before = conflictKeys(at.server).sort()
    at.ben.getMap('conflicts').set(`records|${at.record.id}|${at.name.id}|forged`, { value: 'from cleo', writer: 'cleo' })
    at.ben.getMap('conflicts').set(`fields|${at.name.id}|name|forged`, { value: 'Heading', writer: 'ana' })
    await at.send(at.ben, 'ben')
    expect(conflictKeys(at.server).sort()).toEqual(before)
  })

  it('settles the name and leaves the value in conflict, as every user has it', async () => {
    const at = await bothInConflict()
    settlePlaceConflict(at.ana, { map: 'fields', id: at.name.id, key: 'name' }, 'Title')
    await at.send(at.ana, 'ana')
    at.receive(at.ben)
    for (const doc of [at.server, at.ben]) {
      expect(listPlaceConflicts(doc)).toEqual([])
      expect(candidates(doc).map((each) => each.value)).toEqual(['from ana', 'from ben'])
    }
  })

  it('adds a late value and a late name each to its own conflict, under who wrote it', async () => {
    const at = await room()
    setValue(at.ana, at.record.id, at.name.id, 'from ana')
    renameField(at.ana, at.name.id, 'Title')
    setValue(at.ben, at.record.id, at.name.id, 'from ben')
    renameField(at.ben, at.name.id, 'Label')
    await at.send(at.ana, 'ana')
    await at.send(at.ben, 'ben')
    // Ana has Ben's value and name, as combining left them, and not yet the conflicts.
    Y.applyUpdate(at.ana, Y.encodeStateAsUpdate(at.ben, Y.encodeStateVector(at.ana)))
    setValue(at.ana, at.record.id, at.name.id, 'again')
    renameField(at.ana, at.name.id, 'Heading')
    await at.send(at.ana, 'ana')
    expect(candidates(at.server)).toEqual([
      { value: 'again', by: 'ana' },
      { value: 'from ana', by: 'ana' },
      { value: 'from ben', by: 'ben' },
    ])
    expect(label(at.server)).toEqual([
      { value: 'Heading', by: 'ana' },
      { value: 'Label', by: 'ben' },
      { value: 'Title', by: 'ana' },
    ])
  })
})

describe('a conflict entry stored with a name, before the room recorded writers', () => {
  async function withOldEntry() {
    const at = await room()
    const old = at.copy()
    old.getMap('conflicts').set(`records|${at.record.id}|${at.name.id}|old1`, { value: 'from ana', by: 'Ana' })
    old.getMap('conflicts').set(`records|${at.record.id}|${at.name.id}|old2`, { value: 'from ben', by: 'Ben' })
    // Written to the room's own document while it was asleep, as rooms wrote them before they kept records.
    Y.applyUpdate(at.server, Y.encodeStateAsUpdate(old, Y.encodeStateVector(at.server)))
    await at.wake()
    return at
  }

  it('reads as written by nobody known, since nothing recorded whose it was', async () => {
    const at = await withOldEntry()
    // The value standing was never added to the conflict either, so it too has nobody recorded.
    expect(candidates(at.server)).toEqual([
      { value: 'first', by: 'unknown' },
      { value: 'from ana', by: 'unknown' },
      { value: 'from ben', by: 'unknown' },
    ])
  })

  it('is held as it stands: a copy cannot give it a writer', async () => {
    const at = await withOldEntry()
    const copy = at.copy()
    copy.getMap('conflicts').set(`records|${at.record.id}|${at.name.id}|old1`, { value: 'from ana', writer: 'ana' })
    await at.send(copy, 'ben')
    expect(candidates(at.server).map((each) => each.by)).toEqual(['unknown', 'unknown', 'unknown'])
  })

  // A restore can bring back only what the room recorded, and a conflict settled before the room first woke recording was never recorded.
  it.todo('comes back with a restore of a version from before rooms recorded writers, after it was settled')
})

describe('a conflict entry the room finds unrecorded as it wakes', () => {
  /** A change saved with the document while the room was evicted before it could check it. */
  const unchecked = (at: Room, write: (doc: Y.Doc) => void, origin: string | null) => {
    const doc = at.copy()
    const before = Y.encodeStateVector(doc)
    write(doc)
    Y.applyUpdate(at.server, Y.encodeStateAsUpdate(doc, before), origin)
  }

  it('is taken out when a copy wrote it, whoever it names', async () => {
    const at = await room()
    await inConflict(at)
    unchecked(at, (doc) => doc.getMap('conflicts').set(`records|${at.record.id}|${at.name.id}|forged`, { value: 'from nobody', writer: 'ana' }), 'ben')
    await at.wake()
    expect(candidates(at.server)).toEqual([
      { value: 'from ana', by: 'ana' },
      { value: 'from ben', by: 'ben' },
    ])
    expect(at.server.getMap('conflicts').has(`records|${at.record.id}|${at.name.id}|forged`)).toBe(false)
  })

  it('is taken out when a copy wrote it under the number the room writes its conflict entries under', async () => {
    const at = await room()
    await inConflict(at)
    const key = `records|${at.record.id}|${at.name.id}|forged`
    const rooms = at.server.clientID
    unchecked(
      at,
      (doc) => {
        doc.clientID = rooms
        doc.getMap('conflicts').set(key, { value: 'from nobody', writer: 'ana' })
      },
      'ben',
    )
    await at.wake()
    expect(at.server.getMap('conflicts').has(key)).toBe(false)
  })

  it('is kept as it stands when the room wrote it and lost its record', async () => {
    const at = await room()
    await inConflict(at)
    const key = `records|${at.record.id}|${at.name.id}|unsaved`
    at.asRoom(() => at.server.getMap('conflicts').set(key, { value: 'from cleo', writer: 'cleo' }))
    await at.wake()
    expect(at.server.getMap('conflicts').get(key)).toEqual({ value: 'from cleo', writer: 'cleo' })
    // Recorded now, so it is held to what it says.
    const copy = at.copy()
    copy.getMap('conflicts').set(key, { value: 'from cleo', writer: 'ben' })
    await at.send(copy, 'ben')
    expect(at.server.getMap('conflicts').get(key)).toEqual({ value: 'from cleo', writer: 'cleo' })
  })

  it('keeps its value under no writer when nobody can tell who wrote it', async () => {
    const at = await room()
    await inConflict(at)
    const key = `records|${at.record.id}|${at.name.id}|stray`
    unchecked(at, (doc) => doc.getMap('conflicts').set(key, { value: 'from somewhere', writer: 'ana' }), null)
    await at.wake()
    expect(at.server.getMap('conflicts').get(key)).toEqual({ value: 'from somewhere', writer: 'unknown' })
  })

  it('is put back to its record when a copy changed it unchecked', async () => {
    const at = await room()
    await inConflict(at)
    const key = conflictKeys(at.server)[0]!
    const was = at.server.getMap('conflicts').get(key)
    unchecked(at, (doc) => doc.getMap('conflicts').set(key, { value: (was as { value: string }).value, writer: 'cleo' }), 'ben')
    await at.wake()
    expect(at.server.getMap('conflicts').get(key)).toEqual(was)
  })
})
