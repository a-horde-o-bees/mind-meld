import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { ACCESS_HEADERS, AGENT_PATH, Room, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import { addMember, addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket, readSync, STEP_1, STEP_2, syncMessage, UPDATE } from './room-harness'

/** A room ana and ben share, whose copies write to it over sockets. `names` says whether the database can look names up. */
async function scene(names = true) {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const ben = await addUser(db, 'ben')
  const collection = await createCollection(db, ana, 'Household')
  await addMember(db, collection.id, ben, 'editor')
  await resolveRoomAccess(db, ana, 'document_shared', collection.id)
  const lookups = Object.create(db) as D1Database
  lookups.prepare = (query: string) => {
    if (!names && /from "user"/.test(query)) throw new Error('D1 is unavailable')
    return db.prepare(query)
  }
  const storage = memoryStorage()
  await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
  const sockets: FakeSocket[] = []
  const ctx = { id: { name: 'document_shared' }, storage, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => sockets, waitUntil: () => {} }
  const room = new Room(ctx as never, { DB: lookups } as never)
  await room.fetch(new Request('https://room.internal/', { method: 'GET' }))

  async function open(user: string) {
    const socket = new FakeSocket()
    socket.attachment = { __pk: { id: user, tags: [user] }, __user: null }
    sockets.push(socket)
    const connection = [...room.getConnections()].find((each) => each.id === user)!
    const request = new Request(`https://room.internal/parties/room/document_shared`, {
      headers: { [USER_HEADERS.id]: user, [USER_HEADERS.email]: `${user}@example.com`, [ACCESS_HEADERS.role]: 'editor' },
    })
    await room.onConnect(connection as never, { request } as never)
    const doc = new Y.Doc()
    const copy = {
      doc,
      async answer() {
        while (socket.read < socket.received.length) {
          const sync = readSync(socket.received[socket.read++]!)
          if (!sync) continue
          if (sync.kind === STEP_1) await room.webSocketMessage(socket as never, syncMessage(STEP_2, Y.encodeStateAsUpdate(doc, sync.payload)))
          else Y.applyUpdate(doc, sync.payload, 'room')
        }
      },
      async write(change: (doc: Y.Doc) => void) {
        const before = Y.encodeStateVector(doc)
        change(doc)
        await room.webSocketMessage(socket as never, syncMessage(UPDATE, Y.encodeStateAsUpdate(doc, before)))
      },
    }
    await copy.answer()
    return copy
  }

  const ask = async (call: unknown) => {
    const response = await room.fetch(new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify(call), headers: { [USER_HEADERS.id]: ana } }))
    return ((await response.json()) as { result: unknown }).result
  }

  /** Ana and Ben set one value without seeing each other's. */
  async function conflict() {
    const first = await open(ana)
    const second = await open(ben)
    let field = ''
    let record = ''
    await first.write((doc) => {
      field = addField(doc, { name: 'Name', kind: 'text' }).id
      record = addRecord(doc, { values: { [field]: 'first' } }).id
    })
    await second.answer()
    await first.write((doc) => setValue(doc, record, field, 'from ana'))
    await second.write((doc) => setValue(doc, record, field, 'from ben'))
    await first.answer()
    await second.answer()
    return { first, second, field, record }
  }

  return { room, ana, ben, open, conflict, ask }
}

const byValue = <T extends { value: unknown }>(each: readonly T[] | undefined) => [...(each ?? [])].sort((a, b) => String(a.value).localeCompare(String(b.value)))

describe('a room putting in conflict values set without sight of each other', () => {
  it('records who sent each under their id, with no name to look up that could fail', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { room, ana, ben, conflict } = await scene(false)
    const { field } = await conflict()
    expect(byValue(listRecords(room.document)[0]!.conflicts?.[field])).toEqual([
      { value: 'from ana', by: ana },
      { value: 'from ben', by: ben },
    ])
  })

  it('puts back the writer a copy wrote over, and takes out a conflict entry the copy wrote itself', async () => {
    const { room, ana, ben, conflict } = await scene()
    const { second, field, record } = await conflict()
    await second.write((doc) => {
      const entries = doc.getMap<{ value: unknown }>('conflicts')
      for (const [key, held] of entries) if (held.value === 'from ana') entries.set(key, { value: 'from ana', writer: ben })
      entries.set(`records|${record}|${field}|forged`, { value: 'from nobody', writer: ana })
    })
    await second.answer()
    for (const doc of [room.document, second.doc]) {
      expect(byValue(listRecords(doc)[0]!.conflicts?.[field])).toEqual([
        { value: 'from ana', by: ana },
        { value: 'from ben', by: ben },
      ])
    }
  })

  it('names a value a copy wrote under a number another account wrote under first as that copy’s, not as the first writer', async () => {
    const { room, ana, ben, open } = await scene()
    const first = await open(ana)
    const second = await open(ben)
    let field = ''
    let record = ''
    await first.write((doc) => {
      field = addField(doc, { name: 'Name', kind: 'text' }).id
      record = addRecord(doc, { values: { [field]: 'first' } }).id
    })
    await second.answer()
    // Ben's app takes the number Ana's wrote under, and Ana's moves to another.
    const anas = first.doc.clientID
    first.doc.clientID = anas + 1
    second.doc.clientID = anas
    await first.write((doc) => setValue(doc, record, field, 'from ana'))
    await second.write((doc) => setValue(doc, record, field, 'from ben'))
    expect(byValue(listRecords(room.document)[0]!.conflicts?.[field])).toEqual([
      { value: 'from ana', by: ana },
      { value: 'from ben', by: ben },
    ])
  })

  it('tells the Worker which writers its conflict entries name', async () => {
    const { ana, ben, conflict, ask } = await scene()
    await conflict()
    expect(((await ask({ call: 'writers' })) as string[]).sort()).toEqual([ana, ben, 'system'].sort())
  })
})
