import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addBlock } from '@mind-meld/core/collab/blocks'
import { makeContents } from '@mind-meld/core/collab/contents'
import { heldOf, saveBlock, saveOver, liftBlock, listCustomBlocks, type CustomBlock } from '@mind-meld/core/collab/custom-blocks'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { ACCESS_HEADERS, AGENT_PATH, Room, USER_HEADERS } from '../src/room'
import { LEDGER_KEY, NEW_LEDGER } from '../src/room-ledger'
import { listRoomOf } from '../src/routing'
import { addMember, addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { FakeSocket, readSync, STEP_1, STEP_2, syncMessage, UPDATE } from './room-harness'

/** A block with code, saved without data. */
function coded(script = "render('0')"): CustomBlock {
  const doc = new Y.Doc()
  return liftBlock(doc, addBlock(doc, { kind: 'code', name: 'Tally', script }).id).customBlock
}

const entry = (doc: Y.Doc, id: string) => doc.getMap<Y.Map<unknown>>('blocks').get(id)!

/** The list room of a collection ana and ben both edit, whose copies write to it over sockets. */
async function scene() {
  const db = migratedDatabase()
  const ana = await addUser(db, 'ana')
  const ben = await addUser(db, 'ben')
  const collection = await createCollection(db, ana, 'Household')
  await addMember(db, collection.id, ben, 'editor')
  const name = listRoomOf(collection.id)
  await resolveRoomAccess(db, ana, name, null)
  const storage = memoryStorage()
  await storage.put({ [LEDGER_KEY]: { ...NEW_LEDGER, recheckedAt: Date.now() } })
  let sockets: FakeSocket[] = []
  let room = await wake()

  async function wake(): Promise<Room> {
    sockets = []
    const ctx = { id: { name }, storage, blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => sockets, waitUntil: () => {} }
    const woken = new Room(ctx as never, { DB: db } as never)
    await woken.fetch(new Request('https://room.internal/', { method: 'GET' }))
    return woken
  }

  async function open(user: string) {
    const socket = new FakeSocket()
    const id = `${user}-${sockets.length}`
    socket.attachment = { __pk: { id, tags: [id] }, __user: null }
    sockets.push(socket)
    const connection = [...room.getConnections()].find((each) => each.id === id)!
    const request = new Request(`https://room.internal/parties/room/${name}`, {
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
      async write<T>(change: (doc: Y.Doc) => T): Promise<T> {
        const before = Y.encodeStateVector(doc)
        const made = change(doc)
        await room.webSocketMessage(socket as never, syncMessage(UPDATE, Y.encodeStateAsUpdate(doc, before)))
        return made
      },
    }
    // A copy asks for what the room holds, as the app's provider does.
    await room.webSocketMessage(socket as never, syncMessage(STEP_1, Y.encodeStateVector(doc)))
    await copy.answer()
    return copy
  }

  const agent = async (user: string, call: unknown) => {
    const response = await room.fetch(new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify(call), headers: { [USER_HEADERS.id]: user } }))
    return ((await response.json()) as { result: unknown }).result
  }

  return {
    ana,
    ben,
    open,
    agent,
    get room() {
      return room
    },
    async sleep() {
      await (room as unknown as { onSave(): Promise<void> }).onSave()
      room = await wake()
    },
  }
}

describe('who saved a custom block', () => {
  it('is who the room saw send it, whatever the saver’s app wrote', async () => {
    const { ana, ben, open } = await scene()
    const anas = await open(ana)
    const bens = await open(ben)
    // Ben's app says Ana saved it, as an app once wrote who saved a block.
    const added = await bens.write((doc) => {
      const made = saveBlock(doc, coded())
      entry(doc, made.id).set('by', JSON.stringify({ id: ana, name: 'Ana' }))
      return made
    })
    await anas.answer()
    expect(listCustomBlocks(anas.doc)).toMatchObject([{ id: added.id, by: ben }])
    expect(entry(anas.doc, added.id).has('by')).toBe(false)
  })

  it('is put back when an editor writes someone else in, so a forged saver cannot pass for the one looking', async () => {
    const { ana, ben, open } = await scene()
    const anas = await open(ana)
    const bens = await open(ben)
    const added = await bens.write((doc) => saveBlock(doc, coded()))
    await anas.answer()
    // Ben writes in that Ana saved it, as the room writes it.
    await bens.write((doc) => entry(doc, added.id).set('saver', JSON.stringify({ version: added.version, by: ana })))
    await anas.answer()
    await bens.answer()
    expect(listCustomBlocks(anas.doc)[0]!.by).toBe(ben)
    expect(listCustomBlocks(bens.doc)[0]!.by).toBe(ben)
  })

  it('is whoever saved it over, and nobody where what it holds was written by someone who did not save it', async () => {
    const { ana, ben, open } = await scene()
    const anas = await open(ana)
    const bens = await open(ben)
    const added = await bens.write((doc) => saveBlock(doc, coded()))
    await anas.answer()
    const over = await anas.write((doc) => saveOver(doc, added.id, coded('render(1)')))
    await bens.answer()
    expect(listCustomBlocks(bens.doc)[0]).toMatchObject({ version: over.version, by: ana })
    // Ben puts his script in Ana's custom block and leaves her version on it.
    await bens.write((doc) => entry(doc, added.id).set('block', heldOf(coded('render(2)'))))
    await anas.answer()
    expect(listCustomBlocks(anas.doc)[0]).toMatchObject({ version: over.version, by: 'unknown' })
  })

  it('stays who saved what it holds when someone else renames it', async () => {
    const { ana, ben, open } = await scene()
    const anas = await open(ana)
    const bens = await open(ben)
    const added = await anas.write((doc) => saveBlock(doc, coded()))
    await bens.answer()
    await bens.write((doc) => makeContents(doc, [{ op: 'change_custom_block', custom_block: added.id, name: 'Counter' }]))
    await anas.answer()
    expect(listCustomBlocks(anas.doc)[0]).toMatchObject({ version: added.version, by: ana, customBlock: { name: 'Counter' } })
  })

  it('is the person’s agent where their agent saved it', async () => {
    const { ana, ben, open, agent } = await scene()
    const bens = await open(ben)
    const [{ id }] = (await agent(ana, { call: 'change_contents', changes: [{ op: 'save_custom_block', block: coded() }], prepared: {} })) as [{ id: string }]
    await bens.answer()
    expect(listCustomBlocks(bens.doc)).toMatchObject([{ id, by: `agent:${ana}` }])
    expect(await agent(ana, { call: 'read_contents', of: 'custom_blocks' })).toMatchObject([{ id, code: true, saver: { by: `agent:${ana}` } }])
  })

  it('is recorded as the room wakes for a custom block it holds with none, from who its history says sent it', async () => {
    const world = await scene()
    const bens = await world.open(world.ben)
    // A room that did not record savers, as before rooms did.
    ;(world.room as unknown as { savers: unknown }).savers = null
    const added = await bens.write((doc) => {
      const made = saveBlock(doc, coded())
      entry(doc, made.id).set('by', JSON.stringify({ id: world.ana, name: 'Ana' }))
      return made
    })
    expect(listCustomBlocks(bens.doc)[0]).not.toHaveProperty('by')
    await world.sleep()
    const anas = await world.open(world.ana)
    expect(listCustomBlocks(anas.doc)).toMatchObject([{ id: added.id, by: world.ben }])
    expect(entry(anas.doc, added.id).has('by')).toBe(false)
  })
})
