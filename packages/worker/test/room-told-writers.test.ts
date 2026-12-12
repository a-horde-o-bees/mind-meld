import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord } from '@mind-meld/document/collab/things'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { ACCESS_HEADERS, AGENT_PATH, Room, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import { addMember, addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket, readSync, STEP_1, STEP_2, syncMessage, UPDATE } from './room-harness'

const WRITERS_MESSAGE = '__YPS:writers:'

/** A room ana, ben and cy share, whose copies connect as the app's do and write to it over sockets. */
async function scene() {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const ben = await addUser(db, 'ben')
  const cy = await addUser(db, 'cy')
  const collection = await createCollection(db, ana, 'Household')
  await addMember(db, collection.id, ben, 'editor')
  await addMember(db, collection.id, cy, 'editor')
  await resolveRoomAccess(db, ana, 'document_shared', collection.id)
  const storage = memoryStorage()
  // Checked just now, so no change sets off a session check this harness has no auth for.
  await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
  const sockets: FakeSocket[] = []
  const ctx = { id: { name: 'document_shared' }, storage, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => sockets, waitUntil: () => {} }
  const room = new Room(ctx as never, { DB: db } as never)
  await room.fetch(new Request('https://room.internal/', { method: 'GET' }))

  /**
   * Open a copy of `user`'s holding `doc`. `claim` is the number put in its
   * address, which the app once did to say whose changes it writes: by default
   * its own, as the app did.
   */
  async function open(user: string, doc = new Y.Doc(), claim = doc.clientID) {
    const socket = new FakeSocket()
    const id = `${user}-${sockets.length}`
    socket.attachment = { __pk: { id, tags: [id] }, __user: null }
    sockets.push(socket)
    const connection = [...room.getConnections()].find((each) => each.id === id)!
    const request = new Request(`https://room.internal/parties/room/document_shared?collection=${collection.id}&client=${claim}`, {
      headers: { [USER_HEADERS.id]: user, [USER_HEADERS.email]: `${user}@example.com`, [ACCESS_HEADERS.role]: 'editor' },
    })
    await room.onConnect(connection as never, { request } as never)
    const copy = {
      doc,
      socket,
      /** Where what the copy is sent stops being its catching up. */
      since: 0,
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
    copy.since = socket.received.length
    return copy
  }

  const agent = (user: string, name: string) =>
    room.fetch(new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify({ call: 'change', changes: [{ op: 'add_table', name }], people: {} }), headers: { [USER_HEADERS.id]: user } }))

  const ask = async (call: unknown) => {
    const response = await room.fetch(new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify(call), headers: { [USER_HEADERS.id]: ana } }))
    return ((await response.json()) as { result: unknown }).result
  }

  return { room, open, agent, ask }
}

/**
 * What a copy was told: who writes under each number, how many times it was
 * told once caught up, and the numbers of changes it was sent, once caught up,
 * before being told whose they are.
 */
function heard(copy: { doc: Y.Doc; socket: FakeSocket; since: number }) {
  const writers = new Map<number, string>()
  const unnamed = new Set<number>()
  let announcements = 0
  copy.socket.received.forEach((message, at) => {
    if (typeof message === 'string') {
      if (!message.startsWith(WRITERS_MESSAGE)) return
      if (at >= copy.since) announcements += 1
      // `id` is what the room once announced in place of a writer.
      for (const each of JSON.parse(message.slice(WRITERS_MESSAGE.length)) as { client: number; writer?: string; id?: string }[]) writers.set(each.client, each.writer ?? each.id!)
      return
    }
    const sync = readSync(message)
    if (at < copy.since || !sync || (sync.kind !== STEP_2 && sync.kind !== UPDATE)) return
    for (const struct of Y.decodeUpdate(sync.payload).structs) {
      if (struct.id.client !== copy.doc.clientID && !writers.has(struct.id.client)) unnamed.add(struct.id.client)
    }
  })
  return { writers, unnamed, announcements }
}

describe('who a room tells its copies writes under each number', () => {
  it('names a copy’s changes from the socket they came over, whatever number a copy claims', async () => {
    const { open } = await scene()
    const watcher = await open('cy')
    const anas = await open('ana')
    // Ben's copy says in its address that it writes under Ana's number.
    const bens = await open('ben', new Y.Doc(), anas.doc.clientID)
    await anas.write((doc) => addRecord(doc))
    await bens.write((doc) => addRecord(doc))
    const { writers, unnamed } = heard(watcher)
    expect(writers.get(anas.doc.clientID)).toBe('ana')
    expect(writers.get(bens.doc.clientID)).toBe('ben')
    expect([...unnamed]).toEqual([])
  })

  it('names a change made offline under an earlier number, as it arrives', async () => {
    const { open } = await scene()
    const watcher = await open('ana')
    // Ben edited in a tab since closed; the tab he opens now reads that edit from the device and has a number of its own.
    const earlier = new Y.Doc()
    addRecord(earlier)
    const now = new Y.Doc()
    Y.applyUpdate(now, Y.encodeStateAsUpdate(earlier))
    await open('ben', now)
    const { writers, unnamed } = heard(watcher)
    expect(writers.get(earlier.clientID)).toBe('ben')
    expect([...unnamed]).toEqual([])
  })

  it('names a writer to a copy that connected after them', async () => {
    const { open } = await scene()
    const bens = await open('ben')
    await bens.write((doc) => addRecord(doc))
    const watcher = await open('ana')
    await bens.write((doc) => addRecord(doc))
    const { writers, unnamed } = heard(watcher)
    expect(writers.get(bens.doc.clientID)).toBe('ben')
    expect([...unnamed]).toEqual([])
  })

  it('names the conflict entries the room writes itself as its own', async () => {
    const { open } = await scene()
    const watcher = await open('cy')
    const first = await open('ana')
    const second = await open('ben')
    let field = ''
    let record = ''
    await first.write((doc) => {
      field = addField(doc, { name: 'Name', kind: 'text' }).id
      record = addRecord(doc, { values: { [field]: 'first' } }).id
    })
    await second.answer()
    await first.write((doc) => setValue(doc, record, field, 'from ana'))
    await second.write((doc) => setValue(doc, record, field, 'from ben'))
    const { writers, unnamed } = heard(watcher)
    expect([...writers.values()].sort()).toEqual(['ana', 'ben', 'system'])
    expect([...unnamed]).toEqual([])
  })

  it('names an agent’s change as its person’s agent', async () => {
    const { open, agent } = await scene()
    const watcher = await open('ana')
    await agent('ben', 'Shopping')
    const { writers, unnamed } = heard(watcher)
    expect([...writers.values()]).toEqual(['agent:ben'])
    expect([...unnamed]).toEqual([])
  })

  it('tells a copy who writes under a number once, however many changes it is sent', async () => {
    const { open } = await scene()
    const watcher = await open('ana')
    const bens = await open('ben')
    for (let each = 0; each < 3; each += 1) await bens.write((doc) => addRecord(doc))
    expect(heard(watcher).announcements).toBe(1)
    expect(heard(bens).announcements).toBe(0)
  })

  it('names a change a copy writes under a number someone else wrote under first as that copy’s, and theirs again after', async () => {
    const { open } = await scene()
    const watcher = await open('cy')
    const anas = await open('ana')
    const bens = await open('ben')
    await anas.write((doc) => addRecord(doc))
    await bens.answer()
    // Ben's app writes under Ana's number.
    const victim = anas.doc.clientID
    bens.doc.clientID = victim
    await bens.write((doc) => addRecord(doc))
    await anas.answer()
    // Ana's copy takes a new number on seeing its own used by another; one that does not writes under it again.
    anas.doc.clientID = victim
    await anas.write((doc) => addRecord(doc))
    const told = watcher.socket.received
      .filter((message): message is string => typeof message === 'string' && message.startsWith(WRITERS_MESSAGE))
      .flatMap((message) => JSON.parse(message.slice(WRITERS_MESSAGE.length)) as { client: number; writer: string }[])
      .filter((each) => each.client === victim)
      .map((each) => each.writer)
    expect(told).toEqual(['ana', 'ben', 'ana'])
  })

  it('tells the Worker every writer its history records, for the app to name', async () => {
    const { open, ask } = await scene()
    const bens = await open('ben')
    await bens.write((doc) => addRecord(doc))
    expect(await ask({ call: 'writers' })).toEqual(['ben'])
  })
})
