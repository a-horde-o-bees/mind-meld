import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listRecords } from '@mind-meld/document/collab/things'
import { createCollection, resolveRoomAccess } from '../src/collections'
import type { History } from '../src/history'
import { ACCESS_HEADERS, AGENT_PATH, AS_PERSON_HEADER, Room, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import { addMember, addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket, readSync, STEP_1, STEP_2, syncMessage, UPDATE } from './room-harness'

/** A room ana and ben share, woken once, that their agents and their copies write to. */
async function scene() {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const ben = await addUser(db, 'ben')
  const collection = await createCollection(db, ana, 'Household')
  await addMember(db, collection.id, ben, 'editor')
  await resolveRoomAccess(db, ana, 'document_shared', collection.id)
  const storage = memoryStorage()
  // Checked just now, so no change sets off a session check this harness has no auth for.
  await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
  const sockets: FakeSocket[] = []
  const ctx = { id: { name: 'document_shared' }, storage, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => sockets, waitUntil: () => {} }
  const room = new Room(ctx as never, { DB: db } as never)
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
      socket,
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

  const agent = (user: string, name: string, asPerson = false) =>
    room.fetch(
      new Request(`https://room.internal${AGENT_PATH}`, {
        method: 'POST',
        body: JSON.stringify({ call: 'change', changes: [{ op: 'add_table', name }], people: {} }),
        headers: { [USER_HEADERS.id]: user, ...(asPerson ? { [AS_PERSON_HEADER]: '1' } : {}) },
      }),
    )

  const history = (room as unknown as { history: History }).history
  /** Who the history says first sent a change under each number whose clock `work` moves, leaving out the copies' own. */
  async function writersOf(work: () => Promise<unknown>, copies: Y.Doc[] = []): Promise<Map<number, string>> {
    const before = Y.decodeStateVector(Y.encodeStateVector(room.document))
    await work()
    const moved = new Map<number, string>()
    for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVector(room.document))) {
      if (clock !== (before.get(client) ?? 0) && !copies.some((copy) => copy.clientID === client)) moved.set(client, history.writerOf({ client, clock: 0 }))
    }
    return moved
  }

  // Held calls wait where the room awaits: finding the versions a change restores from.
  const pastsHeld: Gate[] = []
  const pasts = history.pasts.bind(history)
  history.pasts = async (versions) => {
    await pastsHeld.shift()?.pass()
    return pasts(versions)
  }
  /** Hold the next search for past versions until released. */
  const holdPasts = () => pastsHeld[pastsHeld.push(gate()) - 1]!

  /** Every writer a copy has been told of. */
  const announced = (copy: { socket: FakeSocket }) =>
    copy.socket.received
      .filter((message): message is string => typeof message === 'string' && message.startsWith('__YPS:writers:'))
      .flatMap((message) => JSON.parse(message.slice('__YPS:writers:'.length)) as { client: number; writer: string }[])

  return { room, open, agent, writersOf, holdPasts, announced }
}

interface Gate {
  /** Settles once something waits at the gate. */
  reached: Promise<void>
  release(): void
  pass(): Promise<void>
}

function gate(): Gate {
  let arrive!: () => void
  let release!: () => void
  const reached = new Promise<void>((resolve) => (arrive = resolve))
  const open = new Promise<void>((resolve) => (release = resolve))
  return {
    reached,
    release,
    pass: () => {
      arrive()
      return open
    },
  }
}

describe('the numbers a room writes under itself', () => {
  it("names each person's agent and the room's own conflict entries rightly, all in one wake", async () => {
    const { room, open, agent, writersOf } = await scene()
    const first = await open('ana')
    const second = await open('ben')

    const anas = await writersOf(() => agent('ana', 'Chores'))
    expect([...anas.values()]).toEqual(['agent:ana'])
    const bens = await writersOf(() => agent('ben', 'Shopping'))
    expect([...bens.values()]).toEqual(['agent:ben'])
    // A change the person made in the app, which the Worker carries to the room for them, such as a move to another collection.
    const persons = await writersOf(() => agent('cy', 'Moved', true))
    expect([...persons.values()]).toEqual(['cy'])

    let field = ''
    let record = ''
    await first.answer()
    await first.write((doc) => {
      field = addField(doc, { name: 'Name', kind: 'text' }).id
      record = addRecord(doc, { values: { [field]: 'first' } }).id
    })
    await second.answer()
    await first.write((doc) => setValue(doc, record, field, 'from ana'))
    const entries = await writersOf(() => second.write((doc) => setValue(doc, record, field, 'from ben')), [first.doc, second.doc])
    expect(listRecords(room.document)[0]!.conflicts?.[field]).toHaveLength(2)
    expect([...entries.values()]).toEqual(['system'])

    // Each writes under the same number for as long as the room is awake.
    expect([...(await writersOf(() => agent('ana', 'Errands'))).keys()]).toEqual([...anas.keys()])
  })

  it('names each of two agent calls that overlap in one room rightly', async () => {
    const { open, agent, writersOf, holdPasts, announced } = await scene()
    const copy = await open('ana')
    const first = holdPasts()
    // The second call finishes while the first waits inside its answer.
    const written = await writersOf(async () => {
      const anas = agent('ana', 'Chores')
      await first.reached
      await agent('ben', 'Shopping')
      first.release()
      await anas
    })
    expect([...written.values()].sort()).toEqual(['agent:ana', 'agent:ben'])
    for (const [client, writer] of written) expect(announced(copy)).toContainEqual({ client, writer })
  })

  it('tells open copies the number an agent writes under', async () => {
    const { open, agent, writersOf } = await scene()
    const copy = await open('ana')
    await writersOf(() => agent('ana', 'Chores'))
    const bens = await writersOf(() => agent('ben', 'Shopping'))
    const told = copy.socket.received.filter((message): message is string => typeof message === 'string' && message.startsWith('__YPS:writers:'))
    const announced = JSON.parse(told.at(-1)!.slice('__YPS:writers:'.length)) as { client: number; writer: string }[]
    expect(announced).toEqual([{ client: [...bens.keys()][0], writer: 'agent:ben' }])
  })
})
