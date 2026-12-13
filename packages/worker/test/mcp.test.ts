import { createFolder, moveListed, updateListed } from '@mind-meld/core/collab/collection-list'
import { CONTENTS_PLACES } from '@mind-meld/core/collab/contents-conflicts'
import { makeContents, READ_ONLY_COLLECTION, readDocuments, readTemplates, UNSETTLED_CUSTOM_BLOCK } from '@mind-meld/core/collab/contents'
import { COPY_TOO_LARGE, DOCUMENT_LIMIT } from '@mind-meld/core/collab/fullness'
import { readRecords, readStructure } from '@mind-meld/core/collab/operations'
import { MIXED, ONLINE_OPS } from '@mind-meld/core/collab/online'
import { conflictsMap, writerOf } from '@mind-meld/core/collab/conflict-entries'
import { addPlaceConflict } from '@mind-meld/core/collab/place-conflicts'
import { addConflict, addField, addRecord, addTable, inTable } from '@mind-meld/core/collab/records'
import { addBlock } from '@mind-meld/core/collab/blocks'
import { applyTemplate, TEMPLATES } from '@mind-meld/core/collab/templates'
import { listCustomBlocks, newerFor, originOf, recordSavers, saveBlock, type CustomBlock } from '@mind-meld/core/collab/custom-blocks'
import { openWalk, type Download } from '@mind-meld/core/collab/history-walk'
import { FRAME_EVENTS } from '@mind-meld/core/lib/coded-markup'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { answerRoomCall, fromBase64, NeedsAccepting, OperationError, versionsRead, writes, type RoomCall } from '../src/agent'
import { createCollection } from '../src/collections'
import { History, HistoryError } from '../src/history'
import { ContentsHistory } from '../src/collection-history'
import { memoryStorage } from './history-storage'
import { CAPS } from '../src/limits'
import { addPerson } from '../src/members'
import { online, TOO_MANY_ONLINE, type Runtime } from '../src/online'
import { listRoomOf } from '../src/routing'
import { agentServer, contentsOf, MORE, ToolError, TOOLS, TOPICS } from '../src/mcp'
import { addMember, addUser, migratedDatabase } from './d1'

/** Rooms as plain documents, answering as a room does. Every change is recorded as `writer`'s, and every room asked is noted in `asked`. */
function rooms() {
  const docs = new Map<string, Y.Doc>()
  const said = { writer: 'agent:ana' }
  const asked: string[] = []
  const histories = new Map<string, History>()
  const contents = new Map<string, ContentsHistory>()
  const ask = async (room: string, call: RoomCall) => {
    asked.push(room)
    if (!docs.has(room)) {
      docs.set(room, new Y.Doc())
      histories.set(room, new History(memoryStorage()))
      await histories.get(room)!.open(null, Date.now())
      histories.get(room)!.watch(docs.get(room)!, () => said.writer)
    }
    // A room answers who its conflict entries name from its own record, which an entry written only by the room matches.
    if (call.call === 'writers') return [...new Set([...conflictsMap(docs.get(room)!).values()].map(writerOf))]
    try {
      if (call.call === 'contents_history' && !contents.has(room)) contents.set(room, new ContentsHistory(room, histories.get(room)!))
      const answer = await answerRoomCall(docs.get(room)!, call, histories.get(room)!, undefined, undefined, undefined, contents.get(room))
      // A collection's room records who saved each custom block after every change, from its history.
      if (writes(call) && room.startsWith('collection_')) recordSavers(docs.get(room)!, (at) => histories.get(room)!.writerOf(at))
      return answer
    } catch (err) {
      if (err instanceof NeedsAccepting) throw new ToolError(err.message, err.consequences)
      if (err instanceof OperationError || err instanceof HistoryError) throw new ToolError(err.message)
      throw err
    }
  }
  // What the online kind reaches beyond the database: a room's storage goes with the plain document standing for it.
  const runtime: Runtime = {
    writer: 'agent',
    rooms: ask,
    discard: () => Promise.reject(new Error('no history is discarded here')),
    sizes: async () => ({ stored: 0, contents: 0, days: [], complete: true }),
    wipe: async (room) => {
      docs.delete(room)
      histories.delete(room)
      contents.delete(room)
    },
    recheck: async () => {},
    tell: async () => {},
    announce: async () => {},
    later: () => {},
  }
  return { docs, ask, said, asked, runtime }
}

let db: D1Database
let world: ReturnType<typeof rooms>
let shared: string

/** Send one JSON-RPC request the way an agent does, over HTTP, through the MCP server. */
async function rpc(userId: string, body: Record<string, unknown>, origin?: string): Promise<{ result: unknown }> {
  const handler = createMcpHandler(() => agentServer({ db, userId, rooms: world.ask, runtime: { ...world.runtime, writer: `agent:${userId}` }, ...(origin ? { origin } : {}) }))
  const response = await handler.fetch(
    new Request('https://planner.example.com/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
    }),
  )
  const text = await response.text()
  return JSON.parse(text.startsWith('{') ? text : text.slice(text.indexOf('data: ') + 6)) as { result: unknown }
}

/** Call a tool the way an agent does. */
async function call(userId: string, name: string, args: Record<string, unknown> = {}, origin?: string) {
  const message = (await rpc(userId, { method: 'tools/call', params: { name, arguments: args } }, origin)) as { result: { content: { text: string }[]; isError?: boolean } }
  const said = message.result.content[0]!.text
  return message.result.isError ? { error: said } : { result: JSON.parse(said) as never }
}

type Listed = { name: string; description: string; annotations: { readOnlyHint: boolean; destructiveHint?: boolean }; inputSchema: { properties: Record<string, unknown> } }
const listed = async () => ((await rpc('ana', { method: 'tools/list' })) as { result: { tools: Listed[] } }).result.tools
const instructions = async () =>
  ((await rpc('ana', { method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })) as { result: { instructions: string } }).result.instructions

beforeEach(async () => {
  db = migratedDatabase()
  world = rooms()
  for (const id of ['ana', 'ben', 'cy']) await addUser(db, id)
  shared = (await createCollection(db, 'ana', 'Household')).id
  await addMember(db, shared, 'ben', 'reader')
})

async function newTasks(): Promise<string> {
  const { result } = await call('ana', 'create', { collection: shared, title: 'Chores', template: 'tasks' })
  return (result as unknown as { id: string }).id
}

/** The operations a channel's make switch takes, read from its source. */
const opsOf = (file: string) =>
  [...readFileSync(new URL(file, import.meta.url), 'utf8').split('function make(')[1]!.split('\nfunction ')[0]!.matchAll(/^ {4}case '([a-z_]+)':/gm)].map((found) => found[1]!)
const documentOps = opsOf('../../core/src/collab/operations.ts')
const contentsOps = opsOf('../../core/src/collab/contents.ts')
const onlineOps = [...ONLINE_OPS] as string[]
/** Made by create and delete, not in an update list. */
const WHOLE = ['add_document', 'delete_document', 'delete_collection']
const guide = async (topic: string) => ((await call('ana', 'guide', { topic })).result as unknown as { how: string; operations: string }).operations
const OLD_TOOLS = ['list_collections', 'list_members', 'list_documents', 'create_document', 'rename_document', 'read_structure', 'read_records', 'read_history', 'describe_changes', 'what_if', 'saved_blocks']

describe('the tools an agent has', () => {
  it('describes each one to the agent, marking those that only read and those that may delete', async () => {
    const tools = await listed()
    expect(tools.map((tool) => tool.name)).toEqual(['search', 'read', 'create', 'update', 'whatif', 'delete', 'guide'])
    expect(tools.map((tool) => tool.name)).toEqual(TOOLS.map((tool) => tool.name))
    expect(tools.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => tool.name)).toEqual(['create', 'update', 'delete'])
    expect(tools.find((tool) => tool.name === 'whatif')).toMatchObject({ annotations: { readOnlyHint: true } })
    expect(Object.fromEntries(tools.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => [tool.name, tool.annotations.destructiveHint]))).toEqual({ create: false, update: true, delete: true })
  })

  // Every agent pays for the tool list in every conversation, whether or not it uses this app, so the list says what
  // each tool is for and the reference is read a part at a time, by an agent that needs that part.
  describe('what an agent is told up front, and what only when it asks', () => {
    it('knows every operation of a document’s channel and a collection’s', () => {
      expect(documentOps).toContain('add_table')
      expect(documentOps).toContain('edit_text')
      expect(documentOps.length).toBeGreaterThan(20)
      expect(contentsOps).toContain('add_folder')
      expect(contentsOps).toContain('delete_custom_block')
      expect(contentsOps).not.toContain('add_table')
      expect(onlineOps).toContain('change_invite_role')
    })

    it('spells out no operation in the tool list', async () => {
      const upFront = JSON.stringify(await listed())
      // "count", "invite", "join" and "decline" are also words; the rest are names nothing else would be called.
      for (const operation of [...documentOps, ...contentsOps, ...onlineOps].filter((each) => each.includes('_'))) expect(upFront, operation).not.toContain(operation)
    })

    it('describes every operation an agent sends in one topic of the guide and no other, and none it does not send', async () => {
      const topics = await Promise.all(TOPICS.map(async (topic) => [topic, await guide(topic)] as const))
      const where = (operation: string) => topics.filter(([, text]) => new RegExp(`(^|[^a-z_"'])${operation} \\{`, 'm').test(text)).map(([topic]) => topic)
      // A block is saved over another as save_custom_block with "over", which the Worker makes the channel's save_over_custom_block.
      const unsent = [...WHOLE, 'save_over_custom_block']
      for (const operation of [...documentOps, ...contentsOps, ...onlineOps]) expect(where(operation), operation).toHaveLength(unsent.includes(operation) ? 0 : 1)
    })

    it('names no tool that is gone, in anything an agent is told', async () => {
      const told = JSON.stringify([await listed(), await instructions(), await Promise.all(['how', ...TOPICS].map((topic) => call('ana', 'guide', { topic })))])
      for (const old of OLD_TOOLS) expect(told, old).not.toContain(old)
    })

    it('names no change or parameter that is gone, in anything an agent is told', async () => {
      const told = JSON.stringify([await listed(), await instructions(), await Promise.all(['how', ...TOPICS].map((topic) => call('ana', 'guide', { topic })))])
      // Proof the guide was read, so an absence is not a pass.
      expect(told).toContain('save_custom_template')
      for (const old of ['apply_template', 'saved_template']) expect(told, old).not.toContain(old)
    })

    it('calls what users keep in a collection custom blocks and custom templates, in anything an agent is told', async () => {
      const told = JSON.stringify([await listed(), await instructions(), await Promise.all(['how', ...TOPICS].map((topic) => call('ana', 'guide', { topic })))])
      // Proof the guide was read and names them anew, so an absence is not a pass.
      for (const now of ['custom block', 'custom template', 'save_custom_block {', 'save_custom_template {', 'delete_custom_block { custom_block }', 'delete_custom_template { custom_template }', 'place_block { custom_block,', 'read with custom_blocks', '"custom_blocks":']) expect(told, now).toContain(now)
      // A custom block's conflicts are on its name or on what it holds, never on "saved", its key once.
      expect(told).toContain('(\\"name\\")')
      expect(told).toContain('(\\"block\\", JSON of the block without its name)')
      const gone = [/saved block/i, /saved template/i, /delete_saved/, /(?<![_a-z])(save_block|save_over|save_template|delete_template) \{/, /[{,] saved[,?} ]/, /"saved":/, /(read|guide) with saved\b/, /guide saved\b/, /\bsaved: /, /\\"saved\\"/, /\bpart\b[^.]*\bsaved\b/]
      for (const old of gone) expect(told, String(old)).not.toMatch(old)
    })

    it('names tools and parts of the reference by the words the app uses for them', async () => {
      const tools = await listed()
      expect(tools.map((tool) => tool.name)).toContain('read')
      expect(TOPICS).toContain('structure')
      const said = JSON.stringify([TOPICS, tools.map(({ name, description }) => ({ name, description }))])
      expect(said).not.toMatch(/schema|shape/)
    })

    it('says where each part of the reference is, in the tool that reads it', async () => {
      const description = (await listed()).find((tool) => tool.name === 'guide')!.description
      for (const topic of ['how', ...TOPICS]) expect(description, topic).toContain(`${topic}: `)
    })

    it('opens every description with what the tool is for, in a sentence that stands alone', async () => {
      // A host that shows an agent a catalogue of tools shows it this much of each.
      for (const tool of await listed()) {
        const first = tool.description.split(/(?<=[.:]) /)[0]!
        expect(first, tool.name).toMatch(/^[A-Z].*[.:]$/)
        expect(first, tool.name).not.toMatch(/^See\b/)
      }
    })
  })

  it('describes the changes of one kind when asked', async () => {
    const records = (await call('ana', 'guide', { topic: 'records' })).result as unknown as { how: string; operations: string }
    expect(records.how).toContain('"@name"')
    expect(records.operations).toContain('add_record')
    expect(records.operations).not.toContain('add_field')
    expect(await guide('structure')).toContain('add_field')
    expect(await guide('structure')).not.toContain('add_block')
    const blocks = await guide('blocks')
    // The kinds of block follow the line that says a block is one of them, with nothing in between.
    expect(blocks).toMatch(/block is one of:\n {2}\{ kind: "table"/)
    expect(blocks).not.toContain('set_screen')
    expect(blocks).not.toContain('set_level')
    expect(await guide('custom_blocks')).toContain('place_block')
    expect(await guide('history')).toContain('"conflict"')
    expect(await guide('reading')).toContain('"referring"')
    expect(await guide('collection')).toContain('add_folder')
    expect(await guide('online')).toContain('change_invite_role')
    expect(await guide('online')).toContain('carries "was"')
    expect((await call('ana', 'guide', { topic: 'how' })).result).toEqual({ how: records.how })
  })

  it('tells an agent writing a coded block everything its script is handed', async () => {
    const code = await guide('code')
    expect(code).toContain('{ kind: "code", name?, uses?, html?, script?, readOnly? }')
    for (const handed of ['data.tables', 'data.record', 'data.readOnly', 'data.read(', 'data.change(', 'data.watch(', 'render(', 'on(']) expect(code, handed).toContain(handed)
    // Every event a script can hear is named, and none that it cannot.
    expect(/type is one of ([a-z, ]+)\./.exec(code)![1]!.split(', ')).toEqual(FRAME_EVENTS)
  })

  it('lets an agent place a coded block wired to a table and read it back', async () => {
    const id = await newTasks()
    const block = { kind: 'code', name: 'Tally', uses: { tasks: { table: 't-tasks', fields: { title: 't-title', status: 't-status' } } }, html: '<ul id="tally"></ul>', script: "render('<li>' + (await data.read('tasks')).length + '</li>', '#tally')" }
    const made = (await call('ana', 'update', { document: id, changes: [{ op: 'add_block', block }] })).result as unknown as { id: string }[]
    const full = (await call('ana', 'read', { document: id, full: true })).result as unknown as { blocks: { id: string }[] }
    expect(full.blocks.find((each) => each.id === made[0]!.id)).toMatchObject(block)
    // A field of another table is not one its script can be handed under this table.
    const refused = await call('ana', 'update', { document: id, changes: [{ op: 'change_block', block: made[0]!.id, set: { uses: { tasks: { table: 't-tasks', fields: { x: 'nothing' } } } } }] })
    expect((refused as { error?: string }).error).toContain('no field nothing')
  })

  it('gives the structure of a document, and every detail only when asked', async () => {
    const id = await newTasks()
    const summary = (await call('ana', 'read', { document: id })).result as unknown as { tables: { fields: { id: string; choices?: unknown }[] }[] }
    expect(summary.tables[0]!.fields.find((field) => field.id === 't-status')!.choices).toBe(4)
    const full = (await call('ana', 'read', { document: id, full: true })).result as unknown as { tables: { fields: { id: string; choices?: unknown[] }[] }[] }
    expect(full.tables[0]!.fields.find((field) => field.id === 't-status')!.choices).toHaveLength(4)
  })

  it('returns a link a person can open to the document it creates', async () => {
    const made = (await call('ana', 'create', { collection: shared, title: 'Places', template: 'restaurants' }, 'https://planner.example.com')).result as unknown as { id: string; link: string; icon: string }
    expect(made.link).toBe(`https://planner.example.com/#/${shared}/document/${made.id}`)
    expect(made.icon).toBe('🍽️')
  })

  it('reads a table as whole records, a page at a time, through a block that shows some of them, and one record with what points at it', async () => {
    const { result } = await call('ana', 'create', { collection: shared, title: 'Places', template: 'restaurants' })
    const id = (result as unknown as { id: string }).id
    const made = await call('ana', 'update', {
      document: id,
      changes: [
        { op: 'add_record', table: 'f-restaurants', values: { 'r-name': 'Athens Pizza' }, as: 'athens' },
        { op: 'add_record', table: 'f-restaurants', values: { 'r-name': 'Cava' } },
        { op: 'add_record', table: 'f-orders', values: { 'o-restaurant': '@athens', 'o-who': 'Zach', 'o-what': 'Pizza', 'o-active': true } },
        { op: 'add_record', table: 'f-orders', values: { 'o-restaurant': '@athens', 'o-who': 'Zach', 'o-what': 'Hummus' } },
      ],
    })
    const athens = (made.result as unknown as { id: string }[])[0]!.id
    expect((await call('ana', 'read', { document: id, table: 'f-restaurants', limit: 1 })).result).toEqual({
      records: [{ id: athens, values: { 'r-name': 'Athens Pizza' } }],
      total: 2,
      next: '1',
    })
    expect((await call('ana', 'read', { document: id, block: 'restaurants' })).result).toMatchObject({ total: 2, records: [{ values: { 'r-name': 'Athens Pizza' } }, { values: { 'r-name': 'Cava' } }] })
    // A block inside a record's layout shows the records pointing at that record, here the ticked ones.
    expect((await call('ana', 'read', { document: id, block: 'active-orders-by-person', record: athens })).result).toMatchObject({ total: 1, records: [{ values: { 'o-who': 'Zach', 'o-what': 'Pizza' } }] })
    expect((await call('ana', 'read', { document: id, record: athens })).result).toMatchObject({
      name: 'Athens Pizza',
      referring: { 'o-restaurant': { total: 2, records: [{ id: expect.any(String), name: 'Pizza' }, { id: expect.any(String), name: 'Hummus' }] } },
    })
  })

  it('creates a document from a template, lists it and works with its records', async () => {
    const id = await newTasks()
    expect(((await call('ana', 'read', { collection: shared })).result as unknown as { documents: unknown[] }).documents).toEqual([{ id, title: 'Chores', icon: '✅' }])

    const structure = (await call('ana', 'read', { document: id })).result as unknown as { tables: { name: string; fields: { name: string }[] }[] }
    expect(structure).not.toHaveProperty('fields')
    expect(structure.tables.map((table) => table.name)).toEqual(['Tasks'])
    expect(structure.tables[0]!.fields.map((field) => field.name)).toEqual(['Task', 'Status', 'Assigned to', 'When', 'Notes', 'Part of'])

    const changed = await call('ana', 'update', {
      document: id,
      changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Bins', 't-assignee': 'ben', 't-notes': 'Out by **7**.' } }],
    })
    expect(changed.result).toMatchObject([{ change: 0 }])
    expect((await call('ana', 'read', { document: id, table: 't-tasks' })).result).toMatchObject({
      total: 1,
      records: [{ values: { 't-title': 'Bins', 't-assignee': 'ben', 't-notes': 'Out by **7**.' } }],
    })

    expect((await call('ana', 'update', { collection: shared, changes: [{ op: 'change_document', document: id, title: 'Jobs' }] })).result).toEqual([])
    expect(((await call('ben', 'read', { collection: shared })).result as unknown as { documents: unknown[] }).documents).toMatchObject([{ title: 'Jobs' }])
  })

  it('says which folder each document is filed in, and lists the folders by id', async () => {
    const id = await newTasks()
    const list = world.docs.get(listRoomOf(shared))!
    const outer = createFolder(list, 'Home')
    const inner = createFolder(list, 'Weekly', outer.id)
    moveListed(list, id, 0, inner.id)
    expect((await call('ana', 'read', { collection: shared })).result).toMatchObject({
      documents: [{ id, title: 'Chores', icon: '✅', folder: 'Home / Weekly' }],
      folders: expect.arrayContaining([
        { id: outer.id, path: 'Home' },
        { id: inner.id, path: 'Home / Weekly' },
      ]),
    })
  })

  it("counts a new document against its collection, and lists none once that collection's storage is used up, while another collection still takes one", async () => {
    const id = await newTasks()
    expect(await db.prepare(`select "createdBy", "collectionId" from "document" where "room" = ?`).bind(`document_${id}`).first()).toEqual({ createdBy: 'ana', collectionId: shared })

    await db.prepare(`update "document" set "bytes" = ? where "room" = ?`).bind(CAPS.storageBytesPerCollection, `document_${id}`).run()
    const refused = await call('ana', 'create', { collection: shared, title: 'One more' })
    expect(refused.error).toBe(
      'This collection has no room for another document: it has used the 100 MB a collection can store. Free some of its storage to make one.',
    )
    expect(((await call('ana', 'read', { collection: shared })).result as unknown as { documents: unknown[] }).documents).toHaveLength(1)

    const other = (await createCollection(db, 'ana', 'Work')).id
    expect((await call('ana', 'create', { collection: other, title: 'Elsewhere' })).result).toMatchObject({ title: 'Elsewhere' })
  })

  it('refuses a new document in a collection that holds 1,000, saying that is why', async () => {
    await db.batch(
      Array.from({ length: CAPS.documentsPerCollection }, (_, index) =>
        db.prepare(`insert into "document" ("room", "collectionId", "createdBy") values (?, ?, 'ben')`).bind(`document_fill${index}`, shared),
      ),
    )
    expect((await call('ana', 'create', { collection: shared, title: 'One more' })).error).toBe(
      'This collection has no room for another document: it holds 1,000 documents, the most a collection can. Delete one to make another.',
    )
  })

  it('tells the agent in words why a change could not be made, and makes none of it', async () => {
    const id = await newTasks()
    const refused = await call('ana', 'update', {
      document: id,
      changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Kept?' } }, { op: 'add_record', table: 't-tasks', values: { 't-assignee': 'cy' } }],
    })
    expect(refused.error).toContain('change 1 (add_record)')
    expect(refused.error).toContain('member of this collection')
    expect((await call('ana', 'read', { document: id, table: 't-tasks' })).result).toEqual({ records: [], total: 0 })
  })
})

describe('what an agent’s tools reach', () => {
  // A refusal that says the operation is not there, as against one that says what it lacks to be made.
  const UNREACHED = /unknown operation|there is no operation|not offered here|is made with create|is deleted with delete/i
  const refusal = (answer: { result?: unknown; error?: string }) => {
    const said = answer.result as { would?: string; message?: string } | undefined
    return answer.error ?? (said?.would === 'refuse' ? said.message! : '')
  }

  it('reaches every operation of a document’s channel and a collection’s, through update and whatif or, for a whole document or collection, create and delete', async () => {
    const id = await newTasks()
    for (const op of documentOps) {
      for (const tool of ['whatif', 'update']) expect(refusal(await call('ana', tool, { document: id, changes: [{ op }] })), `${tool} ${op}`).not.toMatch(UNREACHED)
    }
    for (const op of [...contentsOps, ...onlineOps].filter((each) => !WHOLE.includes(each))) {
      expect(refusal(await call('ana', 'whatif', { collection: shared, changes: [{ op }] })), op).not.toMatch(UNREACHED)
    }
    for (const op of WHOLE) expect(refusal(await call('ana', 'whatif', { collection: shared, changes: [{ op }] })), op).toMatch(/is (made with create|deleted with delete)/)

    expect((await call('ana', 'create', { collection: shared })).result).toMatchObject({ title: 'Untitled' })
    const gone = JSON.parse((await call('ana', 'delete', { document: id })).error!) as { consequences: { op: string }[] }
    expect(gone.consequences).toMatchObject([{ op: 'delete_document' }])
    const whole = JSON.parse((await call('ana', 'delete', { collection: shared })).error!) as { consequences: { op: string }[] }
    expect(whole.consequences).toMatchObject([{ op: 'delete_collection' }])
  })

  it('tells a call to the wrong tool which to use, both ways', async () => {
    const id = await newTasks()
    for (const args of [
      { document: id, table: 't-tasks', values: { 't-title': 'Bins' } },
      { collection: shared, op: 'add_record', table: 't-tasks' },
      { collection: shared, changes: [{ op: 'add_folder', title: 'Home' }] },
    ]) {
      expect((await call('ana', 'create', args)).error, JSON.stringify(args)).toMatch(/^create makes a whole collection or document, and takes no .*Adding, changing or removing anything inside a document or collection is update/)
    }
    for (const args of [
      { document: id, record: 'r' },
      { collection: shared, changes: [{ op: 'remove_member', member: 'ben' }] },
    ]) {
      expect((await call('ana', 'delete', args)).error, JSON.stringify(args)).toMatch(/^delete takes a whole collection or document, and takes no .*is update/)
    }
    const told = {
      add_document: 'change 0 (add_document): A document is made with create, not in an update list.',
      delete_document: 'change 0 (delete_document): A document is deleted with delete, not in an update list.',
      delete_collection: 'change 0 (delete_collection): A collection is deleted with delete, not in an update list.',
    }
    for (const [op, said] of Object.entries(told)) {
      for (const target of [{ collection: shared }, { document: id }]) {
        expect((await call('ana', 'update', { ...target, changes: [{ op, document: id }] })).error).toBe(said)
        expect((await call('ana', 'whatif', { ...target, changes: [{ op, document: id }] })).result).toEqual({ would: 'refuse', message: said, reason: said.replace(/^change 0 \([a-z_]+\): /, '') })
      }
    }
    // Refused whole, whatever else the list holds.
    expect((await call('ana', 'update', { collection: shared, changes: [{ op: 'add_folder', title: 'Home' }, { op: 'delete_document', document: id }] })).error).toBe(told.delete_document.replace('change 0', 'change 1'))
    expect((await call('ana', 'read', { collection: shared })).result).not.toHaveProperty('folders')
    expect((await call('ana', 'update', { changes: [{ op: 'add_folder', title: 'Home' }] })).error).toMatch(/either collection or document/)
    expect((await call('ana', 'update', { collection: shared, document: id, changes: [{ op: 'add_folder', title: 'Home' }] })).error).toMatch(/either collection or document/)
  })

  it('refuses a list that mixes a collection’s contents with online changes, and an online list of more than six', async () => {
    const mixed = [{ op: 'rename_collection', name: 'Home' }, { op: 'add_folder', title: 'Kitchen' }]
    expect((await call('ana', 'update', { collection: shared, changes: mixed })).error).toBe(MIXED)
    expect((await call('ana', 'whatif', { collection: shared, changes: mixed })).result).toEqual({ would: 'refuse', message: MIXED, reason: MIXED })
    const seven = Array.from({ length: 7 }, (_, at) => ({ op: 'rename_collection', name: `Home ${at}`, was: at <= 1 ? 'Household' : `Home ${at - 1}` }))
    expect((await call('ana', 'update', { collection: shared, changes: seven })).error).toBe(TOO_MANY_ONLINE)
    expect((await call('ana', 'whatif', { collection: shared, changes: seven })).result).toMatchObject({ would: 'refuse', message: TOO_MANY_ONLINE })
    expect((await call('ana', 'update', { collection: shared, changes: seven.slice(1) })).result).toHaveLength(6)
    expect((await call('ana', 'read', { collection: shared })).result).toMatchObject({ name: 'Home 6' })
  })

  it('makes a collection’s online changes, answering what each did', async () => {
    expect((await call('ana', 'update', { collection: shared, changes: [{ op: 'rename_collection', name: 'Home' }] })).error).toBe('change 0 (rename_collection): Say as was the name this replaces: the collection is called “Household”.')
    expect(await call('ana', 'update', { collection: shared, changes: [{ op: 'rename_collection', name: 'Home', was: 'Household' }, { op: 'keep_history', days: 400, was: 365 }] })).toEqual({ result: [
      { change: 0, op: 'rename_collection' },
      { change: 1, op: 'keep_history', days: 400 },
    ] })
    expect((await call('ana', 'read', { collection: shared, history_days: true })).result).toEqual({ history_days: 400 })
    const fewer = await call('ana', 'update', { collection: shared, changes: [{ op: 'keep_history', days: 10, was: 400 }] })
    expect(JSON.parse(fewer.error!)).toMatchObject({ consequences: [{ change: 0, op: 'keep_history', keeps: { days: 10, was: 400 } }] })
    expect((await call('ana', 'update', { collection: shared, changes: [{ op: 'keep_history', days: 10, was: 400 }], confirm: true })).result).toEqual([{ change: 0, op: 'keep_history', days: 10 }])
  })

  it('records an online change an agent makes, and a collection it makes, as made by the agent of its person', async () => {
    await call('ana', 'update', { collection: shared, changes: [{ op: 'rename_collection', name: 'Home', was: 'Household' }] })
    const { id } = (await call('ana', 'create', { name: 'Work' })).result as unknown as { id: string }
    const { entries } = await online(db, 'ben', world.runtime).read(shared, { of: 'history' })
    expect(entries[0]).toMatchObject({ kind: 'online', writer: 'agent:ana', op: 'rename_collection', was: 'Household', name: 'Home' })
    expect((await online(db, 'ana', world.runtime).read(id, { of: 'history' })).entries).toMatchObject([{ kind: 'online', writer: 'agent:ana', op: 'make_collection' }])
  })

  it('invites an address and withdraws the invite by its id', async () => {
    expect((await call('ana', 'update', { collection: shared, changes: [{ op: 'invite', email: 'dee@example.com', role: 'reader' }] })).result).toEqual([{ change: 0, op: 'invite' }])
    const { invites } = (await call('ana', 'read', { collection: shared, members: true })).result as unknown as { invites: { id: string; email?: string; role: string }[] }
    expect(invites).toMatchObject([{ email: 'dee@example.com', role: 'reader', invitedBy: ['ana'] }])
    expect((await call('ana', 'update', { collection: shared, changes: [{ op: 'change_invite_role', invite: invites[0]!.id, role: 'editor', was: 'reader' }] })).result).toEqual([{ change: 0, op: 'change_invite_role' }])
    expect((await call('ana', 'update', { collection: shared, changes: [{ op: 'cancel_invite', invite: invites[0]!.id }] })).result).toEqual([{ change: 0, op: 'cancel_invite' }])
    expect((await call('ana', 'read', { collection: shared })).result).toMatchObject({ invites: 0 })
  })

  it('lets an invited account join, and another decline, though neither is in the collection yet', async () => {
    await addPerson(db, 'ana', shared, 'cy@example.com', 'editor')
    expect((await call('cy', 'read')).result).toMatchObject({ invites: [{ collection: shared, name: 'Household', role: 'editor', invitedBy: ['ana'] }] })
    expect((await call('cy', 'whatif', { collection: shared, changes: [{ op: 'join' }] })).result).toEqual({ would: 'go_through', created: [] })
    expect((await call('cy', 'update', { collection: shared, changes: [{ op: 'join' }] })).result).toEqual([{ change: 0, op: 'join' }])
    expect((await call('cy', 'read', { collection: shared })).result).toMatchObject({ role: 'editor' })

    const work = (await createCollection(db, 'ana', 'Work')).id
    await addPerson(db, 'ana', work, 'ben@example.com', 'reader')
    expect((await call('ben', 'update', { collection: work, changes: [{ op: 'decline' }] })).result).toEqual([{ change: 0, op: 'decline' }])
    expect((await call('ben', 'read')).result).toMatchObject({ invites: [] })
    expect((await call('ben', 'read', { collection: work })).error).toBe('No such collection.')
    // Joining is sent on its own.
    expect((await call('cy', 'update', { collection: shared, changes: [{ op: 'join' }, { op: 'rename_collection', name: 'Mine' }] })).error).toMatch(/Joining a collection is sent on its own/)
  })

  it('answers a reader that a change to the collection would be refused, and refuses it, online or not', async () => {
    const id = await newTasks()
    const contents = [{ op: 'add_folder', title: 'Mine' }]
    expect((await call('ben', 'whatif', { collection: shared, changes: contents })).result).toEqual({ would: 'refuse', message: READ_ONLY_COLLECTION, reason: READ_ONLY_COLLECTION })
    expect((await call('ben', 'update', { collection: shared, changes: contents })).error).toBe(READ_ONLY_COLLECTION)
    // A reader's save names a document it can only read too: the collection's refusal is the one it is told.
    const saving = [{ op: 'save_custom_block', document: id, block: 'tasks' }]
    expect((await call('ben', 'update', { collection: shared, changes: saving })).error).toBe(READ_ONLY_COLLECTION)
    const renaming = [{ op: 'rename_collection', name: 'Mine' }]
    expect((await call('ben', 'whatif', { collection: shared, changes: renaming })).result).toEqual({ would: 'refuse', message: 'change 0 (rename_collection): Only an editor can do that.', reason: 'Only an editor can do that.' })
    expect((await call('ben', 'update', { collection: shared, changes: renaming })).error).toBe('change 0 (rename_collection): Only an editor can do that.')
    expect((await call('ben', 'delete', { collection: shared, confirm: true })).error).toBe('Only an editor can do that.')
    expect((await call('ben', 'delete', { document: id, confirm: true })).error).toBe(READ_ONLY_COLLECTION)
    expect((await call('ana', 'read', { collection: shared })).result).toMatchObject({ name: 'Household', documents: [{ id }] })
    // Leaving is a reader's own to do.
    expect((await call('ben', 'update', { collection: shared, changes: [{ op: 'remove_member', member: 'ben' }] })).result).toEqual([{ change: 0, op: 'remove_member' }])
    expect((await call('ben', 'read', { collection: shared })).error).toBe('No such collection.')
  })

  it('answers someone outside a collection, through every tool, as if it were not there', async () => {
    const id = await newTasks()
    const record = ((await call('ana', 'update', { document: id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Bins' } }] })).result as unknown as [{ id: string }])[0].id
    const asking = (collection: string, document: string): [string, Record<string, unknown>][] => [
      ['search', { words: 'Bins', document }],
      ['read', { collection }],
      ...['members', 'custom_blocks', 'templates', 'history_days', 'storage'].map((read): [string, Record<string, unknown>] => ['read', { collection, [read]: true }]),
      ['read', { collection, history_sizes: document }],
      ['read', { document }],
      ...[{ full: true }, { table: 't-tasks' }, { record }, { history: true }, { lost: true }, { version: 0 }].map((more): [string, Record<string, unknown>] => ['read', { document, ...more }]),
      ['create', { collection, title: 'Mine' }],
      ['create', { collection, copy_of: document }],
      ...['update', 'whatif'].flatMap((tool): [string, Record<string, unknown>][] => [
        [tool, { collection, changes: [{ op: 'add_folder', title: 'Mine' }] }],
        [tool, { collection, changes: [{ op: 'save_custom_block', document, block: 'tasks' }] }],
        [tool, { collection, changes: [{ op: 'rename_collection', name: 'Mine' }] }],
        [tool, { collection, changes: [{ op: 'move_document_to', document, collection }] }],
        [tool, { document, changes: [{ op: 'add_record', table: 't-tasks' }] }],
      ]),
      ['delete', { collection }],
      ['delete', { document }],
      ['delete', { collection, confirm: true }],
      ['delete', { document, confirm: true }],
    ]
    const there = asking(shared, id)
    const nowhere = asking('never-made', 'never-made')
    for (const [at, [tool, args]] of there.entries()) {
      const answer = await call('cy', tool, args)
      expect(answer, `${tool} ${JSON.stringify(args)}`).toEqual(await call('cy', ...nowhere[at]!))
      expect(JSON.stringify(answer)).not.toMatch(/Household|Chores|Bins/)
    }
    expect((await call('cy', 'read', { document: '../collection_x' })).error).toBe('No such document.')
    const found = (await call('cy', 'search', { words: 'iv' })).result as unknown as { collections: { name: string }[]; documents: unknown[] }
    expect(found.collections.map((each) => each.name)).toEqual(['Private'])
    expect(found.documents).toEqual([])
    expect((await call('ana', 'read', { collection: shared })).result).toMatchObject({ name: 'Household', documents: [{ id }] })
  })

  it('answers what would go before it deletes a document or a collection, and deletes it with confirm', async () => {
    const id = await newTasks()
    const kept = await newTasks()
    const document = JSON.parse((await call('ana', 'delete', { document: id })).error!) as { error: string; consequences: unknown[] }
    expect(document.consequences).toEqual([{ change: 0, op: 'delete_document', of: { kind: 'document', id, name: 'Chores' } }])
    expect(document.error).toMatch(/"confirm": true/)
    expect(world.docs.has(`document_${id}`)).toBe(true)
    expect((await call('ana', 'delete', { document: id, confirm: true })).result).toEqual({ deleted: { document: id } })
    expect(world.docs.has(`document_${id}`)).toBe(false)
    expect(await db.prepare(`select 1 from "document" where "room" = ?`).bind(`document_${id}`).first()).toBeNull()
    expect(((await call('ana', 'read', { collection: shared })).result as unknown as { documents: { id: string }[] }).documents.map((each) => each.id)).toEqual([kept])

    const collection = JSON.parse((await call('ana', 'delete', { collection: shared })).error!) as { consequences: unknown[] }
    expect(collection.consequences).toEqual([{ change: 0, op: 'delete_collection', of: { kind: 'collection', id: shared, name: 'Household' }, documents: 1 }])
    expect((await call('ana', 'read', { collection: shared })).result).toMatchObject({ name: 'Household' })
    expect((await call('ana', 'delete', { collection: shared, confirm: true })).result).toEqual({ deleted: { collection: shared } })
    expect((await call('ana', 'read', { collection: shared })).error).toBe('No such collection.')
    expect(world.docs.has(`document_${kept}`)).toBe(false)
    expect((await call('ana', 'delete', { document: kept, confirm: true })).error).toBe('No such document.')
  })

  it('refuses to delete the Private collection, as the online side holds', async () => {
    const own = ((await call('ana', 'read')).result as unknown as { collections: { id: string; personal: boolean }[] }).collections.find((each) => each.personal)!
    expect((await call('ana', 'delete', { collection: own.id, confirm: true })).error).toBe('The Private collection cannot be renamed or deleted.')
  })

  it('makes a collection, and a document in each of the ways one starts', async () => {
    const made = (await call('ana', 'create', { name: ' Work ' })).result as unknown as { id: string }
    expect(made).toEqual({ id: expect.any(String), name: 'Work', role: 'editor', personal: false })
    expect(((await call('ana', 'read')).result as unknown as { collections: { id: string }[] }).collections.map((each) => each.id)).toContain(made.id)
    expect((await call('ana', 'create', { name: '   ' })).error).toBeDefined()
    expect((await call('ana', 'create', { name: 'Work', title: 'Chores' })).error).toMatch(/takes only its name/)
    expect((await call('ana', 'create', { name: 'Work', collection: shared })).error).toMatch(/^name makes a collection/)
    expect((await call('ana', 'create', {})).error).toMatch(/^Give name to make a collection, or collection/)

    expect((await call('ana', 'create', { collection: made.id })).result).toEqual({ id: expect.any(String), title: 'Untitled', icon: expect.any(String) })
    const tasks = TEMPLATES.find((template) => template.key === 'tasks')!
    const fromTemplate = (await call('ana', 'create', { collection: made.id, template: 'tasks' })).result as unknown as { id: string }
    expect(fromTemplate).toMatchObject({ title: tasks.title, icon: tasks.icon })
    expect(readStructure(world.docs.get(`document_${fromTemplate.id}`)!).tables.map((table) => table.id)).toEqual(['t-tasks'])
    await call('ana', 'update', { document: fromTemplate.id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Sweep' } }] })

    const [{ id: template }] = (await call('ana', 'update', { collection: made.id, changes: [{ op: 'save_custom_template', document: fromTemplate.id, title: 'Weekly' }] })).result as unknown as [{ id: string }]
    const fromCustom = (await call('ana', 'create', { collection: made.id, template })).result as unknown as { id: string }
    expect(fromCustom).toMatchObject({ title: 'Weekly' })
    expect(readStructure(world.docs.get(`document_${fromCustom.id}`)!)).toEqual(readStructure(world.docs.get(`document_${fromTemplate.id}`)!))
    expect(readRecords(world.docs.get(`document_${fromCustom.id}`)!, { table: 't-tasks' })).toEqual([])

    const copy = (await call('ana', 'create', { collection: made.id, copy_of: fromTemplate.id })).result as unknown as { id: string }
    expect(copy).toMatchObject({ title: `${tasks.title} copy`, icon: tasks.icon })
    expect(readRecords(world.docs.get(`document_${copy.id}`)!, { table: 't-tasks' }).map((record) => record.values['t-title'])).toEqual(['Sweep'])

    const folder = ((await call('ana', 'update', { collection: made.id, changes: [{ op: 'add_folder', title: 'Home' }] })).result as unknown as [{ id: string }])[0].id
    const filed = (await call('ana', 'create', { collection: made.id, title: 'Filed', in: folder, index: 0 })).result as unknown as { id: string }
    expect(((await call('ana', 'read', { collection: made.id })).result as unknown as { documents: { id: string; folder?: string }[] }).documents.find((each) => each.id === filed.id)).toMatchObject({ folder: 'Home' })
    expect((await call('ana', 'create', { collection: made.id, template: 'tasks', copy_of: copy.id })).error).toMatch(/Give at most one of/)
  })

  it('makes a document from any template the collection can use, given as template, and refuses one it cannot', async () => {
    const restaurants = TEMPLATES.find((each) => each.key === 'restaurants')!
    const fromSystem = (await call('ana', 'create', { collection: shared, template: 'restaurants' })).result as unknown as { id: string }
    expect(fromSystem).toMatchObject({ title: restaurants.title, icon: restaurants.icon })
    const [{ id: custom }] = (await call('ana', 'update', { collection: shared, changes: [{ op: 'save_custom_template', document: fromSystem.id, title: 'Lunches' }] })).result as unknown as [{ id: string }]
    const fromCustom = (await call('ana', 'create', { collection: shared, template: custom })).result as unknown as { id: string }
    expect(fromCustom).toMatchObject({ title: 'Lunches', icon: restaurants.icon })
    expect(readStructure(world.docs.get(`document_${fromCustom.id}`)!)).toEqual(readStructure(world.docs.get(`document_${fromSystem.id}`)!))

    const theirs = (await createCollection(db, 'ana', 'Work')).id
    for (const template of ['nope', custom]) {
      expect((await call('ana', 'create', { collection: theirs, template })).error).toBe(
        `There is no template ${template} in this collection: give one of ${TEMPLATES.map((each) => each.key).join(', ')}, or the id of a custom template saved to it.`,
      )
    }
    expect((await call('ana', 'create', { collection: shared, saved_template: custom })).error).toBe('"saved_template" is not taken: give a custom template’s id as "template".')
    expect(((await call('ana', 'read', { collection: theirs })).result as unknown as { documents: unknown[] }).documents).toEqual([])
    expect((await db.prepare(`select count(*) as "n" from "document" where "collectionId" = ?`).bind(theirs).first<{ n: number }>())!.n).toBe(0)
  })

  it('reads every template a collection can use, the system’s first, each marked by kind, and counts only the custom ones in its summary', async () => {
    const id = await newTasks()
    const tasks = TEMPLATES.find((each) => each.key === 'tasks')!
    const [{ id: custom }] = (await call('ana', 'update', { collection: shared, changes: [{ op: 'save_custom_template', document: id, title: 'Weekly' }] })).result as unknown as [{ id: string }]
    expect(((await call('ana', 'read', { collection: shared, templates: true })).result as unknown as { templates: unknown[] }).templates).toEqual([
      ...TEMPLATES.map((each) => ({ id: each.key, title: each.label, icon: each.icon, kind: 'system' })),
      { id: custom, title: 'Weekly', icon: tasks.icon, base: tasks.base, kind: 'custom' },
    ])
    expect((await call('ana', 'read', { collection: shared })).result).toMatchObject({ custom_templates: 1 })
    expect((await call('ana', 'read', { collection: shared })).result).not.toHaveProperty('templates')
  })

  it('finds collections and documents by title without opening a document, and records within one document', async () => {
    const id = await newTasks()
    await call('ana', 'update', { document: id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Take the bins out' } }, { op: 'add_record', table: 't-tasks', values: { 't-title': 'Sweep' } }] })
    const work = (await createCollection(db, 'ana', 'House work')).id
    const there = ((await call('ana', 'create', { collection: work, title: 'Chores for the house' })).result as unknown as { id: string }).id

    world.asked.length = 0
    const found = (await call('ana', 'search', { words: 'HOUSE' })).result as unknown as Record<string, unknown>
    expect(found).toEqual({
      collections: [
        { id: shared, name: 'Household', role: 'editor' },
        { id: work, name: 'House work', role: 'editor' },
      ],
      documents: [{ id: there, title: 'Chores for the house', icon: expect.any(String), collection: work }],
      total: 1,
    })
    // One list for each collection the account is in, its Private one among them, and no document.
    expect([...world.asked].sort()).toEqual(((await call('ana', 'read')).result as unknown as { collections: { id: string }[] }).collections.map((each) => listRoomOf(each.id)).sort())

    const chores = (await call('ana', 'search', { words: 'chores', limit: 1 })).result as unknown as { documents: { id: string }[]; next?: string; total: number }
    expect(chores).toMatchObject({ total: 2, next: '1' })
    const rest = (await call('ana', 'search', { words: 'chores', limit: 1, cursor: chores.next })).result as unknown as { documents: { id: string }[]; next?: string }
    expect([...chores.documents, ...rest.documents].map((each) => each.id).sort()).toEqual([id, there].sort())
    expect(rest.next).toBeUndefined()
    expect((await call('ana', 'search', { words: '  ' })).error).toBeDefined()

    expect((await call('ana', 'search', { words: 'bins TAKE', document: id })).result).toEqual({ records: [{ id: expect.any(String), table: 't-tasks', name: 'Take the bins out', matched: ['t-title'] }], total: 1 })
    expect((await call('ben', 'search', { words: 'sweep', document: id })).result).toMatchObject({ total: 1, records: [{ name: 'Sweep' }] })
  })
})

describe('reading from a summary down', () => {
  it('answers each level with what reads further, naming only parameters there are, each of which reads', async () => {
    const id = await newTasks()
    const [{ id: record }] = (await call('ana', 'update', { document: id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Bins' } }] })).result as unknown as [{ id: string }]
    const parameters = Object.keys((await listed()).find((tool) => tool.name === 'read')!.inputSchema.properties)

    const account = (await call('ana', 'read')).result as unknown as { collections: unknown[]; invites: unknown[]; more: Record<string, string> }
    expect(account.collections).toEqual([
      { id: expect.any(String), name: 'Private', role: 'editor', personal: true },
      { id: shared, name: 'Household', role: 'editor', personal: false },
    ])
    expect(account.invites).toEqual([])
    expect(account.more).toEqual(MORE.account)

    const collection = (await call('ana', 'read', { collection: shared })).result as unknown as { more: Record<string, string> }
    expect(collection).toEqual({ id: shared, name: 'Household', role: 'editor', personal: false, documents: [{ id, title: 'Chores', icon: '✅' }], members: 2, invites: 0, custom_blocks: 0, custom_templates: 0, more: MORE.collection })

    const document = (await call('ana', 'read', { document: id })).result as unknown as { blocks: { id: string; kind: string }[]; more: Record<string, string> }
    expect(document).toMatchObject({ id, title: 'Chores', icon: '✅', collection: shared, tables: [{ id: 't-tasks' }], size: { full: false } })
    expect(document.more).toEqual(MORE.document)
    const { oldest } = (await call('ana', 'read', { document: id, history: true })).result as unknown as { oldest: number }

    const given: Record<string, unknown> = { collection: shared, document: id, history_sizes: id, table: 't-tasks', block: document.blocks.find((block) => block.kind === 'list' || block.kind === 'table')!.id, record, version: oldest }
    for (const [level, more, at] of [
      ['account', account.more, {}],
      ['collection', collection.more, { collection: shared }],
      ['document', document.more, { document: id }],
    ] as const) {
      for (const parameter of Object.keys(more)) {
        expect(parameters, `${level}: ${parameter}`).toContain(parameter)
        const answer = await call('ana', 'read', { ...at, [parameter]: given[parameter] ?? true })
        expect(answer.error, `${level}: ${parameter}`).toBeUndefined()
      }
    }
  })

  it('reads several things of a collection at once, and refuses what does not fit the id given, saying what to give', async () => {
    const id = await newTasks()
    expect((await call('ana', 'read', { collection: shared, history_days: true, storage: true, history_sizes: id })).result).toEqual({
      history_days: expect.any(Number),
      storage: { used: expect.any(Number), limit: expect.any(Number), documents: [{ room: `document_${id}`, bytes: expect.any(Number) }] },
      history_sizes: { stored: 0, contents: 0, days: [], complete: true },
    })
    expect((await call('ana', 'read', { collection: shared, table: 't-tasks' })).error).toBe('table is read with document, not collection.')
    expect((await call('ana', 'read', { collection: shared, record: 'r', limit: 5 })).error).toBe('record is read with document, not collection.')
    expect((await call('ana', 'read', { collection: shared, limit: 5 })).error).toBe('limit and cursor page a collection’s history: give history true with them.')
    expect((await call('ana', 'read', { document: id, members: true })).error).toBe('members is read with collection, not document.')
    expect((await call('ana', 'read', { members: true })).error).toMatch(/^members needs collection or document/)
    expect((await call('ana', 'read', { collection: shared, document: id })).error).toBe('Give collection or document, not both.')
    expect((await call('ana', 'read', { document: id, full: true, history: true })).error).toMatch(/^Read one of/)
    expect((await call('ana', 'read', { document: id, history: true, version: 0 })).error).toMatch(/^version reads the document as it stood then/)
    expect((await call('ana', 'read', { document: id, limit: 5 })).error).toBe('limit and cursor page records, history and lost.')
    expect((await call('ana', 'read', { collection: shared, history_sizes: 'never-made' })).error).toBe('unknown room')
    // Storage is read by those who can free it.
    expect((await call('ben', 'read', { collection: shared, storage: true })).error).toBe('Only an editor can free a collection’s storage.')
  })
})

describe('what an agent may reach', () => {
  it('lets a reader read and refuses every change', async () => {
    const id = await newTasks()
    expect((await call('ben', 'read', { document: id })).result).toBeDefined()
    expect((await call('ben', 'read', { document: id, table: 't-tasks' })).result).toEqual({ records: [], total: 0 })

    const before = Y.encodeStateAsUpdate(world.docs.get(`document_${id}`)!)
    for (const [name, args] of [
      ['update', { document: id, changes: [{ op: 'add_record', table: 't-tasks' }] }],
      ['update', { collection: shared, changes: [{ op: 'change_document', document: id, title: 'Mine' }] }],
      ['create', { collection: shared, title: 'Mine' }],
      ['delete', { document: id, confirm: true }],
    ] as const) {
      expect((await call('ben', name, args)).error).toMatch(/can only read/)
    }
    expect(Y.encodeStateAsUpdate(world.docs.get(`document_${id}`)!)).toEqual(before)
    expect((await call('ana', 'read', { collection: shared })).result).toMatchObject({ documents: [{ id, title: 'Chores' }] })
  })

  it('follows a change of role at once', async () => {
    const id = await newTasks()
    await db.prepare(`update "collection_member" set "role" = 'editor' where "userId" = 'ben'`).run()
    expect((await call('ben', 'update', { document: id, changes: [{ op: 'add_record', table: 't-tasks' }] })).result).toHaveLength(1)
    await db.prepare(`delete from "collection_member" where "userId" = 'ben'`).run()
    expect((await call('ben', 'read', { document: id, table: 't-tasks' })).error).toBe('No such document.')
  })

  it('treats someone invited as outside the collection until they join, and lists no invite as a member', async () => {
    const id = await newTasks()
    await addPerson(db, 'ana', shared, 'cy@example.com', 'editor')
    expect((await call('cy', 'read')).result).toMatchObject({ collections: [{ name: 'Private' }] })
    expect((await call('cy', 'read', { collection: shared })).error).toBe('No such collection.')
    expect((await call('cy', 'read', { document: id })).error).toBe('No such document.')
    const read = (await call('ana', 'read', { collection: shared, members: true })).result as unknown as { members: unknown[]; invites: unknown[] }
    expect(read.members).toEqual([
      { userId: 'ana', name: 'ana', email: 'ana@example.com', role: 'editor' },
      { userId: 'ben', name: 'ben', role: 'reader' },
    ])
    expect(read.invites).toEqual([{ id: expect.any(String), email: 'cy@example.com', role: 'editor', invitedBy: ['ana'] }])
  })

  it('lists the members a person field can name, with no address but the reader’s own', async () => {
    expect(((await call('ben', 'read', { collection: shared, members: true })).result as unknown as { members: unknown[] }).members).toEqual([
      { userId: 'ana', name: 'ana', role: 'editor' },
      { userId: 'ben', name: 'ben', email: 'ben@example.com', role: 'reader' },
    ])
  })
})

describe('the addresses a member is shown', () => {
  it('shows no member another member’s address, nor an invite’s address they did not type, in anything they can read of a collection', async () => {
    await addMember(db, shared, 'cy', 'editor')
    const id = await newTasks()
    await addPerson(db, 'ana', shared, 'dee@example.com', 'reader')
    await addPerson(db, 'cy', shared, 'eve@example.com', 'editor')
    await addPerson(db, 'ana', shared, 'fay@example.com', 'reader')
    await addPerson(db, 'cy', shared, 'fay@example.com', 'reader')
    const quiet = async () => {}
    const runtime: Runtime = { writer: 'agent', rooms: world.ask, discard: () => Promise.reject(new Error('unused')), sizes: () => Promise.reject(new Error('unused')), wipe: quiet, recheck: quiet, tell: quiet, announce: quiet, later: () => {} }

    /** Every answer `who` can get about the collection, as one text. */
    const everything = async (who: string) => {
      const reach = online(db, who, runtime)
      const answers: unknown[] = [
        await reach.read(shared, { of: 'members' }),
        await reach.read(shared, { of: 'history_days' }),
        await reach.read(shared, { of: 'storage' }).catch((err: unknown) => String(err)),
        await reach.collections(),
        await reach.whatIf(shared, [{ op: 'invite', email: 'gus@example.com', role: 'reader' }]),
      ]
      const reads = [{}, { collection: shared }, ...Object.keys(MORE.collection).map((read) => ({ collection: shared, [read]: read === 'history_sizes' ? id : true })), { document: id }, { document: id, full: true }, { document: id, history: true }]
      for (const args of reads) answers.push(await call(who, 'read', args))
      answers.push(await call(who, 'search', { words: 'e' }))
      answers.push(await call(who, 'whatif', { collection: shared, changes: [{ op: 'invite', email: 'gus@example.com', role: 'reader' }] }))
      return JSON.stringify(answers)
    }
    const addresses = (text: string) => [...new Set(text.match(/[a-z]+@example\.com/g) ?? [])].sort()

    expect(addresses(await everything('ana'))).toEqual(['ana@example.com', 'dee@example.com', 'fay@example.com'])
    expect(addresses(await everything('cy'))).toEqual(['cy@example.com', 'eve@example.com', 'fay@example.com'])
    expect(addresses(await everything('ben'))).toEqual(['ben@example.com'])
  })
})
describe('reading the past', () => {
  it('reads the old structure with the data that was in it, after the structure changed', async () => {
    const { result: made } = await call('ana', 'create', { collection: shared, title: 'Orders' })
    const id = (made as unknown as { id: string }).id
    const [{ id: table }, { id: dish }] = (await call('ana', 'update', { document: id, changes: [{ op: 'add_table', name: 'Dishes', as: 'dishes' }, { op: 'add_field', table: '@dishes', name: 'Dish', kind: 'text' }] })).result as unknown as [{ id: string }, { id: string }]
    await call('ana', 'update', { document: id, changes: [{ op: 'add_record', table, values: { [dish!]: 'Soup' } }] })
    // An agent is told what a removal loses before it is made, as a person is.
    const refused = await call('ana', 'update', { document: id, changes: [{ op: 'delete_field', field: dish }] })
    expect(JSON.parse(refused.error!)).toMatchObject({ consequences: [{ change: 0, op: 'delete_field', emptied: 1 }] })
    await call('ana', 'update', { document: id, changes: [{ op: 'delete_field', field: dish }, { op: 'add_field', table, name: 'Meal', kind: 'text' }], confirm: true })

    const read = (await call('ben', 'read', { document: id, history: true })).result as unknown as { sessions: { by: string[]; structure: boolean; steps: { version: number; structure: boolean; by: string[] }[] }[]; oldest: number }
    expect(read.sessions).toHaveLength(1)
    expect(read.sessions[0]).toMatchObject({ by: ['agent:ana'], structure: true })
    const history = { versions: read.sessions[0]!.steps }
    expect(history.versions.map((step) => step.structure)).toEqual([true, false, true])
    expect(history.versions[0]!.by).toEqual(['agent:ana'])
    const before = history.versions[1]!.version

    const then = (await call('ben', 'read', { document: id, version: before })).result as unknown as { tables: { fields: { name: string }[] }[] }
    expect(then.tables[0]!.fields.map((field) => field.name)).toEqual(['Dish'])
    const records = (await call('ben', 'read', { document: id, table, version: before })).result as unknown as { records: { values: Record<string, unknown> }[] }
    expect(records.records.map((record) => record.values)).toEqual([{ [dish!]: 'Soup' }])
    const now = (await call('ben', 'read', { document: id })).result as unknown as { tables: { fields: { name: string }[] }[] }
    expect(now.tables[0]!.fields.map((field) => field.name)).toEqual(['Meal'])

    expect((await call('ben', 'read', { document: id, version: 99 })).error).toMatch(/no version 99/)
    expect((await call('ben', 'read', { document: id, lost: true })).result).toEqual({ lost: [], names: {} })

    const paged = (await call('ben', 'read', { document: id, history: true, limit: 2 })).result as unknown as { sessions: { steps: { version: number }[] }[]; next: string }
    expect(paged.sessions.flatMap((session) => session.steps)).toHaveLength(2)
    const rest = (await call('ben', 'read', { document: id, history: true, limit: 2, cursor: paged.next })).result as unknown as { sessions: { steps: { version: number }[] }[]; next?: string }
    expect(rest.sessions.flatMap((session) => session.steps.map((step) => step.version))).toEqual([history.versions[2]!.version])
    expect(rest.next).toBeUndefined()
  })

  it('names every writer it lists as they are called now, a former member and a deleted account among them', async () => {
    const id = await newTasks()
    await addUser(db, 'dee')
    await addMember(db, shared, 'dee', 'editor')
    for (const writer of ['dee', 'agent:dee', 'gone', 'agent:gone', 'agent', 'system', 'unknown']) {
      world.said.writer = writer
      await call('ana', 'update', { document: id, changes: [{ op: 'add_table', name: `By ${writer}` }] })
    }
    await db.prepare(`delete from "collection_member" where "userId" = 'dee'`).run()
    await db.prepare(`update "user" set "name" = '' where "id" = 'ana'`).run()

    const read = (await call('ben', 'read', { document: id, history: true })).result as unknown as { sessions: { by: string[] }[]; names: Record<string, string> }
    expect(read.sessions.flatMap((session) => session.by)).toContain('dee')
    expect(read.names).toEqual({
      'agent:ana': 'An agent',
      dee: 'dee',
      'agent:dee': 'Agent of dee',
      gone: 'Deleted account',
      'agent:gone': 'Agent of deleted account',
      agent: 'An agent',
      system: 'Mind Meld',
      unknown: 'Unknown',
    })
  })
})

describe('what an agent reads of a collection’s history', () => {
  it('reads a rename of the collection and a rename of a document in one answer, newest first, each with its writer named', async () => {
    const id = await newTasks()
    await call('ana', 'update', { collection: shared, changes: [{ op: 'rename_collection', name: 'Home', was: 'Household' }] })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await call('ana', 'update', { collection: shared, changes: [{ op: 'change_document', document: id, title: 'Jobs' }] })
    const { history } = (await call('ben', 'read', { collection: shared, history: true })).result as unknown as { history: { entries: { kind: string; op?: string; writer?: string; writers?: string[]; differences?: unknown[] }[]; names: Record<string, string> } }
    expect(history.entries.slice(0, 2)).toMatchObject([
      { kind: 'contents', writers: ['agent:ana'], differences: [{ thing: 'document', id, change: 'renamed', before: 'Chores', after: 'Jobs' }] },
      { kind: 'online', writer: 'agent:ana', op: 'rename_collection', was: 'Household', name: 'Home' },
    ])
    expect(history.names['agent:ana']).toBe('Agent of ana')
    const paged = (await call('ben', 'read', { collection: shared, history: true, limit: 1 })).result as unknown as { history: { entries: unknown[]; next: string } }
    expect(paged.history.entries).toHaveLength(1)
    const next = (await call('ben', 'read', { collection: shared, history: true, limit: 1, cursor: paged.history.next })).result as unknown as { history: { entries: { op?: string }[] } }
    expect(next.history.entries).toMatchObject([{ op: 'rename_collection' }])
  })
})

describe('what an agent reads of who set each value in conflict', () => {
  it('gives each candidate the writer id the room recorded and what that writer is called today', async () => {
    const id = await newTasks()
    const structure = (await call('ana', 'read', { document: id })).result as unknown as { tables: { id: string; fields: { id: string; kind: string }[] }[] }
    const table = structure.tables[0]!
    const text = table.fields.find((field) => field.kind === 'text')!.id
    const made = (await call('ana', 'update', { document: id, changes: [{ op: 'add_record', table: table.id, values: { [text]: 'Sweep' } }] })).result as unknown as { id: string }[]
    const record = made[0]!.id
    const doc = world.docs.get(`document_${id}`)!
    addConflict(doc, record, text, [
      { value: 'Mop', by: 'ben' },
      { value: 'Dust', by: 'agent:ben' },
      { value: 'Wipe', by: 'gone' },
    ])
    addPlaceConflict(doc, { map: 'fields', id: text, key: 'name' }, [{ value: 'Chore', by: 'agent' }])
    await db.prepare(`update "user" set "name" = 'Benjamin' where "id" = 'ben'`).run()

    const read = (await call('ana', 'read', { document: id, record })).result as unknown as { conflicts: Record<string, unknown[]> }
    expect(read.conflicts[text]).toEqual([
      { value: 'Mop', by: 'ben', name: 'Benjamin' },
      { value: 'Dust', by: 'agent:ben', name: 'Agent of Benjamin' },
      { value: 'Wipe', by: 'gone', name: 'Deleted account' },
      { value: 'Sweep', by: 'unknown', name: 'Unknown' },
    ])
    const after = (await call('ana', 'read', { document: id })).result as unknown as { conflicts: { candidates: unknown[] }[] }
    expect(after.conflicts[0]!.candidates).toEqual([
      { value: 'Chore', by: 'agent', name: 'An agent' },
      { value: expect.any(String), by: 'unknown', name: 'Unknown' },
    ])
  })
})

describe('what an agent reads and settles of a conflict in a collection’s contents', () => {
  it('reads a title renamed two ways apart, each candidate with its writer, and settles it by keeping one', async () => {
    const id = await newTasks()
    const list = world.docs.get(listRoomOf(shared))!
    updateListed(list, id, { title: 'Chores B' })
    addPlaceConflict(list, { map: 'documents', id, key: 'title' }, [{ value: 'Chores A', by: 'ben' }, { value: 'Chores B', by: 'agent:ben' }], CONTENTS_PLACES)
    await db.prepare(`update "user" set "name" = 'Benjamin' where "id" = 'ben'`).run()

    const read = (await call('ana', 'read', { collection: shared })).result as unknown as { conflicts: unknown[]; documents: { id: string }[] }
    expect(read.conflicts).toEqual([
      {
        map: 'documents',
        id,
        key: 'title',
        candidates: [
          { value: 'Chores A', by: 'ben', name: 'Benjamin' },
          { value: 'Chores B', by: 'agent:ben', name: 'Agent of Benjamin' },
        ],
      },
    ])
    expect(read.documents.find((each) => each.id === id)).toEqual({ id, icon: expect.any(String), unsettled: ['title'] })
    const alone = (await call('ana', 'read', { document: id })).result as unknown as Record<string, unknown>
    expect(alone).not.toHaveProperty('title')
    expect(alone.unsettled).toEqual(['title'])
    const found = (await call('ana', 'search', { words: 'unsettled' })).result as unknown as { documents: { id: string }[] }
    expect(found.documents.map((each) => each.id)).toEqual([id])
    await call('ana', 'update', { collection: shared, changes: [{ op: 'settle_conflict', map: 'documents', id, key: 'title', value: 'Chores A' }] })
    const after = (await call('ana', 'read', { collection: shared })).result as unknown as { conflicts?: unknown[]; documents: { id: string; title: string }[] }
    expect(after.conflicts).toBeUndefined()
    expect(after.documents.find((each) => each.id === id)!.title).toBe('Chores A')
  })

  it('settles a title in conflict by renaming the document', async () => {
    const id = await newTasks()
    const list = world.docs.get(listRoomOf(shared))!
    addPlaceConflict(list, { map: 'documents', id, key: 'title' }, [{ value: 'Chores A', by: 'ben' }], CONTENTS_PLACES)
    expect(((await call('ana', 'read', { collection: shared })).result as unknown as { conflicts: unknown[] }).conflicts).toHaveLength(1)
    await call('ana', 'update', { collection: shared, changes: [{ op: 'change_document', document: id, title: 'Housework' }] })
    expect(((await call('ana', 'read', { collection: shared })).result as unknown as { conflicts?: unknown[] }).conflicts).toBeUndefined()
  })

  it('reads a custom block’s name and what it holds in conflict under keys name and block, and settles each', async () => {
    await newTasks()
    const list = world.docs.get(listRoomOf(shared))!
    const customBlock = saveBlock(list, { name: 'Board', blocks: [{ id: 'b1', in: null, block: { kind: 'text' } as CustomBlock['blocks'][number]['block'], text: 'From Ben' }], slots: [] })
    const ana = JSON.stringify({ blocks: [{ id: 'b1', in: null, block: { kind: 'text' }, text: 'From Ana' }], slots: [] })
    addPlaceConflict(list, { map: 'blocks', id: customBlock.id, key: 'name' }, [{ value: 'Kanban', by: 'ben' }], CONTENTS_PLACES)
    addPlaceConflict(list, { map: 'blocks', id: customBlock.id, key: 'block' }, [{ value: ana, by: 'ben' }], CONTENTS_PLACES)
    const read = (await call('ana', 'read', { collection: shared })).result as unknown as { conflicts: { key: string; candidates: { value: unknown }[] }[] }
    expect(read.conflicts.map((each) => each.key).sort()).toEqual(['block', 'name'])
    expect(read.conflicts.find((each) => each.key === 'name')).toEqual({ map: 'blocks', id: customBlock.id, key: 'name', candidates: [expect.objectContaining({ value: 'Kanban' }), expect.objectContaining({ value: 'Board' })] })
    // Read with neither its name nor what it holds until each is kept.
    expect(((await call('ana', 'read', { collection: shared, custom_blocks: true })).result as unknown as { custom_blocks: unknown[] }).custom_blocks).toEqual([{ id: customBlock.id, version: customBlock.version, unsettled: ['name', 'needs'] }])
    expect(read.conflicts.find((each) => each.key === 'block')!.candidates[0]!.value).toBe(ana)
    const settled = await call('ana', 'update', {
      collection: shared,
      changes: [
        { op: 'settle_conflict', map: 'blocks', id: customBlock.id, key: 'name', value: 'Kanban' },
        { op: 'settle_conflict', map: 'blocks', id: customBlock.id, key: 'block', value: ana },
      ],
    })
    expect(settled.error).toBeUndefined()
    expect(((await call('ana', 'read', { collection: shared })).result as unknown as { conflicts?: unknown[] }).conflicts).toBeUndefined()
    expect(listCustomBlocks(list)[0]!.customBlock).toMatchObject({ name: 'Kanban', blocks: [{ text: 'From Ana' }] })
  })

  /** Chores, called Chores A by ben or Chores B by cy, stored as Chores B, and shown as 🧹 by cy or as stored. */
  async function choresInConflict(): Promise<string> {
    const id = await newTasks()
    const list = world.docs.get(listRoomOf(shared))!
    updateListed(list, id, { title: 'Chores B' })
    addPlaceConflict(list, { map: 'documents', id, key: 'title' }, [{ value: 'Chores A', by: 'ben' }, { value: 'Chores B', by: 'cy' }], CONTENTS_PLACES)
    addPlaceConflict(list, { map: 'documents', id, key: 'icon' }, [{ value: '🧹', by: 'cy' }], CONTENTS_PLACES)
    await db.prepare(`update "user" set "name" = 'Cyrus' where "id" = 'cy'`).run()
    return id
  }
  type Read = { conflicts?: { map: string; id: string; key: string; candidates: { value: unknown; by: string; name: string }[] }[]; documents: { id: string; title?: string; unsettled?: string[] }[] }
  const readOf = async (collection: string) => (await call('ana', 'read', { collection })).result as unknown as Read

  it('copies a document with its title and icon in conflict within its collection, each title given the copy ending, and its source keeps its own', async () => {
    const id = await choresInConflict()
    const before = (await readOf(shared)).conflicts
    const made = (await call('ana', 'create', { collection: shared, copy_of: id })).result as unknown as { id: string; title?: string; unsettled?: string[] }
    expect(made).not.toHaveProperty('title')
    expect(made.unsettled).toEqual(['title', 'icon'])
    const copy = made.id
    const read = await readOf(shared)
    expect(read.documents.find((each) => each.id === copy)).toMatchObject({ unsettled: ['title', 'icon'] })
    expect(read.documents.find((each) => each.id === copy)).not.toHaveProperty('title')
    expect(read.conflicts!.filter((each) => each.id === copy).map(({ key, candidates }) => ({ key, candidates }))).toEqual([
      { key: 'title', candidates: [{ value: 'Chores A copy', by: 'ben', name: 'ben' }, { value: 'Chores B copy', by: 'cy', name: 'Cyrus' }] },
      { key: 'icon', candidates: [{ value: '🧹', by: 'cy', name: 'Cyrus' }, { value: '✅', by: 'unknown', name: 'Unknown' }] },
    ])
    expect(read.conflicts!.filter((each) => each.id === id)).toEqual(before)
    // Settled where it is now like any other.
    await call('ana', 'update', { collection: shared, changes: [{ op: 'settle_conflict', map: 'documents', id: copy, key: 'title', value: 'Chores A copy' }] })
    expect((await readOf(shared)).documents.find((each) => each.id === copy)).toMatchObject({ title: 'Chores A copy', unsettled: ['icon'] })
  })

  it('copies one into another collection with its conflicts, naming a writer who is not a member there by the name they chose', async () => {
    const id = await choresInConflict()
    const own = (await createCollection(db, 'ana', 'Ana’s')).id
    const copy = ((await call('ana', 'create', { collection: own, copy_of: id })).result as unknown as { id: string }).id
    const read = await readOf(own)
    expect(read.documents).toEqual([expect.objectContaining({ id: copy, unsettled: ['title', 'icon'] })])
    expect(read.conflicts!.find((each) => each.key === 'title')!.candidates).toEqual([
      { value: 'Chores A copy', by: 'ben', name: 'ben' },
      { value: 'Chores B copy', by: 'cy', name: 'Cyrus' },
    ])
    expect(JSON.stringify(read)).not.toContain('@example.com')
  })

  it('calls a copy made in another collection after the document it copies, as within one', async () => {
    const id = await newTasks()
    const own = (await createCollection(db, 'ana', 'Ana’s')).id
    expect((await call('ana', 'create', { collection: own, copy_of: id })).result).toMatchObject({ title: 'Chores copy', icon: '✅' })
  })

  it('moves a document with its title in conflict, which reads where it went as it read where it was', async () => {
    const id = await choresInConflict()
    const own = (await createCollection(db, 'ana', 'Ana’s')).id
    const before = await readOf(shared)
    await call('ana', 'update', { collection: shared, changes: [{ op: 'move_document_to', document: id, collection: own }] })
    const after = await readOf(own)
    expect(after.conflicts).toEqual(before.conflicts)
    expect(after.documents).toEqual(before.documents.filter((each) => each.id === id))
    expect((await readOf(shared)).conflicts).toBeUndefined()
  })

  it('refuses a reader’s settling', async () => {
    const id = await newTasks()
    addPlaceConflict(world.docs.get(listRoomOf(shared))!, { map: 'documents', id, key: 'title' }, [{ value: 'Chores A', by: 'ben' }], CONTENTS_PLACES)
    const answer = await call('ben', 'update', { collection: shared, changes: [{ op: 'settle_conflict', map: 'documents', id, key: 'title', value: 'Chores A' }] })
    expect(answer).toEqual({ error: expect.stringContaining(READ_ONLY_COLLECTION) })
  })
})

describe('what an agent is told a change would do, before it is made', () => {
  async function kitchen() {
    const { result: made } = await call('ana', 'create', { collection: shared, title: 'Orders' })
    const id = (made as unknown as { id: string }).id
    const ids = Object.fromEntries(
      ((await call('ana', 'update', {
        document: id,
        changes: [
          { op: 'add_table', name: 'Dishes', as: 'dishes' },
          { op: 'add_field', table: '@dishes', name: 'Dish', kind: 'text', as: 'dish' },
          { op: 'add_field', table: '@dishes', name: 'Spare', kind: 'text', as: 'spare' },
          { op: 'add_record', table: '@dishes', values: { '@dish': 'Soup' }, as: 'soup' },
          { op: 'add_record', table: '@dishes', values: { '@dish': 'Soup' }, as: 'stew' },
        ],
      })).result as unknown as { as: string; id: string }[]).map((each) => [each.as, each.id]),
    ) as Record<string, string>
    return { id, ids }
  }

  it('refuses a list with consequences, answering every one as data with a sentence on how to accept, and makes it with confirm', async () => {
    const { id, ids } = await kitchen()
    const changes = [{ op: 'delete_field', field: ids.spare }, { op: 'change_field', field: ids.dish, name: 'Meal' }, { op: 'change_field', field: ids.dish, unique: true }]
    const refused = await call('ana', 'update', { document: id, changes })
    const answered = JSON.parse(refused.error!) as { error: string; consequences: { change: number; op: string }[] }
    expect(answered.consequences).toEqual([
      { change: 0, op: 'delete_field', of: { kind: 'field', id: ids.spare, name: 'Spare' }, structure: true },
      { change: 2, op: 'change_field', of: { kind: 'field', id: ids.dish, name: 'Meal' }, flagged: { unique: 2 } },
    ])
    expect(answered.error).toMatch(/Repeat the call with "confirm": true to make them all$/)
    const fields = async () => ((await call('ana', 'read', { document: id })).result as unknown as { tables: { fields: { name: string }[] }[] }).tables[0]!.fields.map((field) => field.name)
    expect(await fields()).toEqual(['Dish', 'Spare'])

    expect((await call('ana', 'update', { document: id, changes, confirm: true })).result).toEqual([])
    expect(await fields()).toEqual(['Meal'])
  })

  it('makes a change with no consequence without confirm, and takes no word for it on a change itself', async () => {
    const { id, ids } = await kitchen()
    expect((await call('ana', 'update', { document: id, changes: [{ op: 'delete_record', record: ids.stew }] })).result).toEqual([])
    expect(JSON.parse((await call('ana', 'update', { document: id, changes: [{ op: 'delete_field', field: ids.spare, confirm: true }] })).error!)).toMatchObject({ consequences: [{ op: 'delete_field' }] })
  })

  it('answers what update would do with a list, making nothing in the document or its collection', async () => {
    const { id, ids } = await kitchen()
    const held = () => [`document_${id}`, listRoomOf(shared)].map((room) => Y.encodeStateAsUpdate(world.docs.get(room)!))
    const before = held()
    const asked = async (changes: unknown[]) => (await call('ana', 'whatif', { document: id, changes })).result as unknown as Record<string, unknown>

    const wrong = [{ op: 'add_record', table: 'nowhere' }]
    const refused = await asked(wrong)
    expect(refused).toMatchObject({ would: 'refuse', message: (await call('ana', 'update', { document: id, changes: wrong })).error })
    expect(refused.reason).toEqual(expect.any(String))

    const costly = [{ op: 'delete_field', field: ids.spare }]
    const accepting = await asked(costly)
    const answered = JSON.parse((await call('ana', 'update', { document: id, changes: costly })).error!) as { error: string; consequences: unknown[] }
    expect(accepting).toEqual({ would: 'need_accepting', message: answered.error, reason: expect.any(String), consequences: answered.consequences })

    expect(await asked([{ op: 'set_values', record: ids.soup, values: { [ids.dish!]: 'Soup' } }])).toEqual({ would: 'change_nothing' })

    const adding = [{ op: 'add_record', table: ids.dishes, values: { [ids.dish!]: 'Bread' }, as: 'bread' }]
    expect(await asked(adding)).toEqual({ would: 'go_through', created: [{ change: 0, as: 'bread', id: expect.any(String) }] })
    expect(held()).toEqual(before)
    expect((await call('ana', 'update', { document: id, changes: adding })).result).toEqual([{ change: 0, as: 'bread', id: expect.any(String) }])
  })

  it('answers a reader that a list would be refused, in the words update refuses it with, and someone outside as if nothing were there', async () => {
    const { id } = await kitchen()
    const changes = [{ op: 'add_table', name: 'Mine' }]
    const said = (await call('ben', 'update', { document: id, changes })).error
    expect((await call('ben', 'whatif', { document: id, changes })).result).toEqual({ would: 'refuse', message: said, reason: said })
    expect((await call('cy', 'whatif', { document: id, changes })).error).toBe('No such document.')
  })

  it('says in every part of the reference that confirm goes on the call', async () => {
    const { how } = (await call('ana', 'guide', { topic: 'records' })).result as unknown as { how: string }
    expect(how).toContain('Repeat the same call with "confirm": true')
  })
})

describe('putting the past back', () => {
  type Read = { sessions: { steps: { version: number; to: number }[] }[]; oldest: number }
  const latest = async (document: string) => ((await call('ana', 'read', { document, history: true })).result as unknown as Read).sessions[0]!.steps[0]!

  it('restores a deleted record and then a whole version from a version history gives, each one change history shows as the agent\'s', async () => {
    const id = await newTasks()
    const [{ id: kept }, { id: gone }] = (await call('ana', 'update', { document: id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Kept' } }, { op: 'add_record', table: 't-tasks', values: { 't-title': 'Gone' } }] })).result as unknown as [{ id: string }, { id: string }]
    const then = await latest(id)
    await call('ana', 'update', { document: id, changes: [{ op: 'delete_record', record: gone }] })
    await call('ana', 'update', { document: id, changes: [{ op: 'set_values', record: kept, values: { 't-title': 'Changed' } }] })
    const titles = async () => ((await call('ana', 'read', { document: id, table: 't-tasks' })).result as unknown as { records: { values: Record<string, unknown> }[] }).records.map((record) => record.values['t-title'])

    expect((await call('ana', 'update', { document: id, changes: [{ op: 'restore_record', version: then.version, record: gone }] })).result).toEqual([])
    expect(await titles()).toEqual(['Changed', 'Gone'])
    await call('ana', 'update', { document: id, changes: [{ op: 'restore_version', version: then.version }] })
    expect(await titles()).toEqual(['Kept', 'Gone'])

    // One page holds this short history, from an empty document.
    const page = (await world.ask(`document_${id}`, { call: 'history_steps' })) as { steps: (Omit<Download['steps'][number], 'update'> & { update: string })[] }
    const steps = page.steps.map((step) => ({ ...step, update: Uint8Array.from(atob(step.update), (char) => char.charCodeAt(0)) }))
    const walk = openWalk({ oldest: 0, base: new Uint8Array(), steps, names: {} })
    const [record, version] = walk.changesets.slice(-2)
    expect(record).toMatchObject({ by: ['agent:ana'] })
    expect(record!.restored).toBeUndefined()
    expect(version).toMatchObject({ by: ['agent:ana'], restored: then.to })
    walk.destroy()
  })

  it('tests a restore without making it, looking up the version it names as a change does', async () => {
    const id = await newTasks()
    const [, { id: gone }] = (await call('ana', 'update', { document: id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Kept' } }, { op: 'add_record', table: 't-tasks', values: { 't-title': 'Gone' } }] })).result as unknown as [{ id: string }, { id: string }]
    const then = await latest(id)
    expect((await call('ana', 'whatif', { document: id, changes: [{ op: 'restore_version', version: then.version }] })).result).toEqual({ would: 'change_nothing' })
    await call('ana', 'update', { document: id, changes: [{ op: 'delete_record', record: gone }] })
    const before = Y.encodeStateAsUpdate(world.docs.get(`document_${id}`)!)
    expect((await call('ana', 'whatif', { document: id, changes: [{ op: 'restore_record', version: then.version, record: gone }] })).result).toEqual({ would: 'go_through', created: [] })
    expect((await call('ana', 'whatif', { document: id, changes: [{ op: 'restore_field', version: then.version, record: gone, field: 't-title' }] })).result).toMatchObject({ would: 'refuse', reason: 'This record has since been deleted.' })
    expect((await call('ana', 'whatif', { document: id, changes: [{ op: 'restore_record', version: 9999, record: gone }] })).result).toMatchObject({ would: 'refuse', message: 'change 0 (restore_record): there is no version 9999 to restore from' })
    expect(Y.encodeStateAsUpdate(world.docs.get(`document_${id}`)!)).toEqual(before)
  })

  it('refuses a version history does not keep, and the oldest state as a whole version, saying why', async () => {
    const id = await newTasks()
    const refused = await call('ana', 'update', { document: id, changes: [{ op: 'restore_record', version: 9999, record: 'r' }] })
    expect(refused.error).toBe('change 0 (restore_record): there is no version 9999 to restore from')
    const { oldest } = (await call('ana', 'read', { document: id, history: true })).result as unknown as Read
    expect((await call('ana', 'update', { document: id, changes: [{ op: 'restore_version', version: oldest }] })).error).toMatch(/^change 0 \(restore_version\): version 0 is the oldest state history keeps/)
  })

  it('restores from more than ten different versions in one list, and refuses a change naming a version not kept', async () => {
    const id = await newTasks()
    const made: { id: string; version: number }[] = []
    for (let each = 0; each < 12; each++) {
      const [{ id: record }] = (await call('ana', 'update', { document: id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': `task ${each}` } }] })).result as unknown as [{ id: string }]
      made.push({ id: record, version: (await latest(id)).version })
    }
    expect(new Set(made.map((each) => each.version)).size).toBe(12)
    await call('ana', 'update', { document: id, changes: made.map((each) => ({ op: 'delete_record', record: each.id })) })
    const titles = async () => ((await call('ana', 'read', { document: id, table: 't-tasks' })).result as unknown as { records: { values: Record<string, unknown> }[] }).records.map((record) => record.values['t-title'])
    expect(await titles()).toEqual([])

    const restores = made.map((each) => ({ op: 'restore_record', version: each.version, record: each.id }))
    const refused = await call('ana', 'update', { document: id, changes: [restores[0], { op: 'restore_record', version: 9999, record: made[1]!.id }] })
    expect(refused.error).toBe('change 1 (restore_record): there is no version 9999 to restore from')
    expect(await titles()).toEqual([])
    expect((await call('ana', 'update', { document: id, changes: restores })).result).toEqual([])
    expect(await titles()).toEqual(made.map((_, each) => `task ${each}`))
  })

  it('tells an agent asking for a template that does not exist just that, with no place in a list of changes', async () => {
    await expect(world.ask('document_none', { call: 'template', key: 'nope' })).rejects.toThrow(/^no template "nope"$/)
  })
})

describe('when a document last changed', () => {
  it('is not written to the collection’s list when an agent changes the document', async () => {
    const id = await newTasks()
    const list = world.docs.get(listRoomOf(shared))!
    let updates = 0
    list.on('update', () => updates++)
    expect((await call('ana', 'update', { document: id, changes: [{ op: 'add_record', table: 't-tasks' }] })).error).toBeUndefined()
    expect(updates).toBe(0)
  })
})

describe('custom blocks', () => {
  it.todo('keeps nothing in the list when the document a block is saved from is full and will not record where its copy came from')

  interface Structure {
    tables: { id: string; name: string; fields: { id: string; name: string; kind: string }[] }[]
    blocks: { id: string; kind: string; in: string | null; name: string; opens?: string; of?: string }[]
  }
  const structureOf = async (document: string) => (await call('ana', 'read', { document, full: true })).result as unknown as Structure
  const newFood = async () => ((await call('ana', 'create', { collection: shared, title: 'Lunch', template: 'restaurants' })).result as unknown as { id: string }).id
  /** The block Food orders opens on: its restaurants, whose rows open a restaurant's page. */
  interface CustomBlockEntry {
    id: string
    version: string
    name: string
    needs: { id: string; name: string; fields: { id: string }[] }[]
  }
  const customBlockList = async (userId: string) => ((await call(userId, 'read', { collection: shared, custom_blocks: true })).result as unknown as { custom_blocks: CustomBlockEntry[] }).custom_blocks
  /** Save a block to the shared collection, and answer the one just saved: the last listed, or the one saved over. */
  const save = async (userId: string, what: { document: string; block: string; name?: string; over?: string }): Promise<CustomBlockEntry> => {
    const made = await call(userId, 'update', { collection: shared, changes: [{ op: 'save_custom_block', ...what }] })
    expect(made.error).toBeUndefined()
    const entries = await customBlockList(userId)
    return what.over ? entries.find((each) => each.id === what.over)! : entries.at(-1)!
  }
  const opening = (structure: Structure) => structure.blocks.find((block) => block.in === null && block.opens !== undefined)!

  it('saves a block to the collection without data, lists it by what it needs, and places a copy that makes the tables a document lacks', async () => {
    const food = await newFood()
    const customBlock = await save('ana', { document: food, block: opening(await structureOf(food)).id, name: 'Places to eat' })

    const listed = await customBlockList('ben')
    expect(listed).toMatchObject([{ id: customBlock.id, name: 'Places to eat' }])
    expect(listed[0]!.needs.map((slot) => slot.name)).toEqual(['Restaurants', 'Orders'])

    const chores = await newTasks()
    const refused = await call('ana', 'update', { document: chores, changes: [{ op: 'place_block', custom_block: customBlock.id }] })
    expect(refused.error).toContain('Restaurants needs a table')
    expect((await structureOf(chores)).tables.map((table) => table.name)).toEqual(['Tasks'])

    const before = (await structureOf(chores)).blocks.length
    const placed = await call('ana', 'update', { document: chores, changes: [{ op: 'place_block', custom_block: customBlock.id, make: listed[0]!.needs.map((slot) => slot.id) }] })
    expect(placed.result).toMatchObject([{ change: 0 }])
    const after = await structureOf(chores)
    expect(after.tables.map((table) => table.name)).toEqual(['Tasks', 'Restaurants', 'Orders'])
    expect(after.blocks.length - before).toBe((await structureOf(food)).blocks.length)
    const copy = after.blocks.find((block) => block.id === (placed.result as unknown as [{ id: string }])[0]!.id)!
    expect(copy).toMatchObject({ name: 'Places to eat', in: null, of: after.tables[1]!.id })
  })

  it('lists a custom block whose contents are in conflict with its name and no needs, and refuses to place it, saying why', async () => {
    const food = await newFood()
    const customBlock = await save('ana', { document: food, block: opening(await structureOf(food)).id, name: 'Places to eat' })
    const list = world.docs.get(listRoomOf(shared))!
    const stored = list.getMap<Y.Map<unknown>>('blocks').get(customBlock.id)!.get('block') as string
    addPlaceConflict(list, { map: 'blocks', id: customBlock.id, key: 'block' }, [{ value: stored.replace('"slots":', '"slots":[],"was":'), by: 'ben' }], CONTENTS_PLACES)
    expect(await customBlockList('ana')).toEqual([{ id: customBlock.id, version: customBlock.version, name: 'Places to eat', unsettled: ['needs'] }])
    const chores = await newTasks()
    const refused = await call('ana', 'update', { document: chores, changes: [{ op: 'place_block', custom_block: customBlock.id, make: customBlock.needs.map((slot) => slot.id) }] })
    expect(refused.error).toBe(`change 0 (place_block): ${UNSETTLED_CUSTOM_BLOCK}`)
    expect((await call('ana', 'whatif', { document: chores, changes: [{ op: 'place_block', custom_block: customBlock.id }] })).error).toContain(UNSETTLED_CUSTOM_BLOCK)
  })

  it('lists a custom block whose name alone is in conflict with no name, and places it', async () => {
    const food = await newFood()
    const customBlock = await save('ana', { document: food, block: opening(await structureOf(food)).id, name: 'Places to eat' })
    addPlaceConflict(world.docs.get(listRoomOf(shared))!, { map: 'blocks', id: customBlock.id, key: 'name' }, [{ value: 'Eating out', by: 'ben' }], CONTENTS_PLACES)
    const [listed] = await customBlockList('ana')
    expect(listed).not.toHaveProperty('name')
    expect(listed).toMatchObject({ id: customBlock.id, unsettled: ['name'], needs: customBlock.needs })
    const chores = await newTasks()
    const placed = await call('ana', 'update', { document: chores, changes: [{ op: 'place_block', custom_block: customBlock.id, make: customBlock.needs.map((slot) => slot.id) }] })
    expect(placed.result).toMatchObject([{ change: 0 }])
  })

  it('says of a custom block that holds code that it does and who saved it, and tells the copy placed from it', async () => {
    const chores = await newTasks()
    const block = { kind: 'code', name: 'Tally', uses: { tasks: { table: 't-tasks', fields: { title: 't-title' } } }, script: "render(String((await data.read('tasks')).length))" }
    const [{ id: made }] = (await call('ana', 'update', { document: chores, changes: [{ op: 'add_block', block }] })).result as unknown as [{ id: string }]
    const saved = (await save('ana', { document: chores, block: made })) as unknown as { id: string; code?: boolean; saver?: { by: string; name: string } }
    expect(saved).toMatchObject({ code: true })
    expect(saved.saver).toEqual({ by: 'agent:ana', name: 'Agent of ana' })
    // A custom block with no code says nothing of who saved it.
    const food = await newFood()
    expect(await save('ana', { document: food, block: opening(await structureOf(food)).id, name: 'Places to eat' })).not.toHaveProperty('code')

    const other = await newTasks()
    const [{ id: copy }] = (await call('ana', 'update', { document: other, changes: [{ op: 'place_block', custom_block: saved.id }] })).result as unknown as [{ id: string }]
    // The copy says which custom block and version it came from, and who saved that is read from the collection's record.
    expect(originOf(world.docs.get(`document_${other}`)!, copy)).toMatchObject({ collection: shared, block: saved.id })
    expect(originOf(world.docs.get(`document_${other}`)!, copy)).not.toHaveProperty('by')
  })

  it('names as a custom block’s saver who the room recorded sending it, saved over by someone else', async () => {
    const chores = await newTasks()
    const block = { kind: 'code', name: 'Tally', uses: { tasks: { table: 't-tasks', fields: { title: 't-title' } } }, script: "render('0')" }
    const [{ id: made }] = (await call('ana', 'update', { document: chores, changes: [{ op: 'add_block', block }] })).result as unknown as [{ id: string }]
    const first = (await save('ana', { document: chores, block: made })) as unknown as { id: string }
    // Ben's agent saves it over: the room records its writer as Ben's agent, whoever the call is made for.
    world.said.writer = 'agent:ben'
    const over = (await save('ana', { document: chores, block: made, over: first.id })) as unknown as { saver?: { by: string; name: string } }
    expect(over.saver).toEqual({ by: 'agent:ben', name: 'Agent of ben' })
  })

  it('names who saved a block, when they have no name, as nobody can be named, never by their address or a blank', async () => {
    await db.prepare(`update "user" set "name" = '' where "id" = 'ana'`).run()
    const chores = await newTasks()
    const block = { kind: 'code', name: 'Tally', uses: { tasks: { table: 't-tasks', fields: { title: 't-title' } } }, script: "render('0')" }
    const [{ id: made }] = (await call('ana', 'update', { document: chores, changes: [{ op: 'add_block', block }] })).result as unknown as [{ id: string }]
    expect(((await save('ana', { document: chores, block: made })) as unknown as { saver?: { name: string } }).saver?.name).toBe('An agent')
  })

  it('places a custom block lacking what the document has none of when asked to, says what each block lacks, and wires it when it is placed again', async () => {
    const food = await newFood()
    const customBlock = await save('ana', { document: food, block: opening(await structureOf(food)).id, name: 'Places to eat' })
    const needs = (await customBlockList('ana'))[0]!.needs
    const chores = await newTasks()
    const [{ id: copy }] = (await call('ana', 'update', { document: chores, changes: [{ op: 'place_block', custom_block: customBlock.id, unwired: true }] })).result as unknown as [{ id: string }]
    const lacking = (await structureOf(chores)) as unknown as { tables: { name: string }[]; blocks: { id: string; lacks?: string[] }[] }
    expect(lacking.tables.map((table) => table.name)).toEqual(['Tasks'])
    expect(lacking.blocks.find((block) => block.id === copy)!.lacks).toContain('a table for Restaurants')
    // The blocks that were there before lack nothing, and say nothing of it.
    expect(lacking.blocks.filter((block) => block.lacks === undefined).length).toBeGreaterThan(0)

    const wiring = [{ op: 'place_block', custom_block: customBlock.id, replace: copy, make: needs.map((slot) => slot.id) }]
    expect(JSON.parse((await call('ana', 'update', { document: chores, changes: wiring })).error!)).toMatchObject({ consequences: [{ op: 'place_block', of: { id: copy }, replaced: 'again' }] })
    const [{ id: wired }] = (await call('ana', 'update', { document: chores, changes: wiring, confirm: true })).result as unknown as [{ id: string }]
    const after = (await structureOf(chores)) as unknown as { tables: { name: string }[]; blocks: { id: string; lacks?: string[] }[] }
    expect(after.tables.map((table) => table.name)).toEqual(['Tasks', 'Restaurants', 'Orders'])
    expect(after.blocks.some((block) => block.id === copy)).toBe(false)
    expect(after.blocks.find((block) => block.id === wired)).not.toHaveProperty('lacks')
    expect(after.blocks.every((block) => block.lacks === undefined)).toBe(true)
  })

  it('places a newer version where a copy stands, once the custom block is saved over', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    const first = await save('ana', { document: food, block: top, name: 'Places' })
    const other = await newFood()
    const [{ id: copy }] = (await call('ana', 'update', { document: other, changes: [{ op: 'place_block', custom_block: first.id }] })).result as unknown as [{ id: string }]

    await call('ana', 'update', { document: food, changes: [{ op: 'change_block', block: top, set: { search: true } }] })
    const second = await save('ana', { document: food, block: top, over: first.id })
    expect(second.id).toBe(first.id)
    expect(second.version).not.toBe(first.version)

    const count = (await structureOf(other)).blocks.length
    const replacing = [{ op: 'place_block', custom_block: first.id, replace: copy }]
    expect(JSON.parse((await call('ana', 'update', { document: other, changes: replacing })).error!)).toMatchObject({ consequences: [{ op: 'place_block', replaced: 'newer' }] })
    const [{ id: newer }] = (await call('ana', 'update', { document: other, changes: replacing, confirm: true })).result as unknown as [{ id: string }]
    const structure = await structureOf(other)
    expect(structure.blocks).toHaveLength(count)
    expect(structure.blocks.some((block) => block.id === copy)).toBe(false)
    expect(structure.blocks.find((block) => block.id === newer)).toMatchObject({ name: 'Places', search: true })
  })

  it('records on the block just saved which custom block it is now a copy of', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    const customBlock = await save('ana', { document: food, block: top })
    const origin = originOf(world.docs.get(`document_${food}`)!, top)!
    expect(origin).toMatchObject({ collection: shared, block: customBlock.id, version: customBlock.version })
    expect(origin.pieces[0]).toBe(top)
    expect(Object.keys(origin.filling).sort()).toEqual(customBlock.needs.flatMap((slot) => [slot.id, ...slot.fields.map((field) => field.id)]).sort())
  })

  it('says there is no such block when asked to save one, or record where one came from, that the document lacks', async () => {
    const food = await newFood()
    expect((await call('ana', 'update', { collection: shared, changes: [{ op: 'save_custom_block', document: food, block: 'nowhere' }] })).error).toBe('change 0 (save_custom_block): no block nowhere')
    const origin = { collection: shared, block: 'saved', version: 'v', filling: {}, pieces: ['nowhere'] }
    await expect(world.ask(`document_${food}`, { call: 'adopt', block: 'nowhere', origin })).rejects.toThrow(new ToolError('no block nowhere'))
  })

  it('duplicates a block beside it', async () => {
    const food = await newFood()
    const structure = await structureOf(food)
    const top = opening(structure)
    const [{ id }] = (await call('ana', 'update', { document: food, changes: [{ op: 'duplicate_block', block: top.id }] })).result as unknown as [{ id: string }]
    const after = await structureOf(food)
    expect(after.blocks.find((block) => block.id === id)).toMatchObject({ kind: top.kind, of: top.of, in: null })
    expect(after.blocks).toHaveLength(structure.blocks.length * 2)
  })

  it('lets a reader list what is saved, and only someone who can change the collection save to it or take from it, once accepted', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    expect((await call('ben', 'update', { collection: shared, changes: [{ op: 'save_custom_block', document: food, block: top }] })).error).toContain('only read')
    const customBlock = await save('ana', { document: food, block: top })
    expect((await call('ben', 'update', { collection: shared, changes: [{ op: 'delete_custom_block', custom_block: customBlock.id }], confirm: true })).error).toContain('only read')
    expect((await call('cy', 'read', { collection: shared, custom_blocks: true })).error).toContain('No such collection')
    expect(await customBlockList('ben')).toHaveLength(1)
    const asked = JSON.parse((await call('ana', 'update', { collection: shared, changes: [{ op: 'delete_custom_block', custom_block: customBlock.id }] })).error!) as { consequences: unknown[] }
    expect(asked.consequences).toEqual([{ change: 0, op: 'delete_custom_block', of: { kind: 'custom block', id: customBlock.id, name: expect.any(String) } }])
    expect(await customBlockList('ben')).toHaveLength(1)
    expect((await call('ana', 'update', { collection: shared, changes: [{ op: 'delete_custom_block', custom_block: customBlock.id }], confirm: true })).result).toEqual([])
    expect(await customBlockList('ben')).toEqual([])
  })

  it('renames a custom block, keeping its version and who saved it, so a copy placed from it is offered no newer version', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    const first = await save('ana', { document: food, block: top, name: 'Places' })
    const other = await newFood()
    const [{ id: copy }] = (await call('ana', 'update', { document: other, changes: [{ op: 'place_block', custom_block: first.id }] })).result as unknown as [{ id: string }]
    const rename = [{ op: 'change_custom_block', custom_block: first.id, name: 'Eateries' }]
    expect((await call('ana', 'whatif', { collection: shared, changes: rename })).result).toEqual({ would: 'go_through', created: [] })
    expect((await call('ana', 'update', { collection: shared, changes: rename })).result).toEqual([])
    expect(await customBlockList('ben')).toMatchObject([{ id: first.id, version: first.version, name: 'Eateries' }])
    expect((await call('ana', 'whatif', { collection: shared, changes: rename })).result).toEqual({ would: 'change_nothing' })
    const placed = originOf(world.docs.get(`document_${other}`)!, copy)!
    expect(newerFor(placed, shared, listCustomBlocks(world.docs.get(listRoomOf(shared))!))).toBeNull()
    expect((await call('ana', 'update', { collection: shared, changes: [{ op: 'change_custom_block', custom_block: first.id, name: ' ' }] })).error).toBe('change 0 (change_custom_block): A name is 1 to 200 characters.')
  })

  it('refuses a reader’s renaming of a custom block, and answers an outsider as if there were nothing there', async () => {
    const food = await newFood()
    const customBlock = await save('ana', { document: food, block: opening(await structureOf(food)).id, name: 'Places' })
    expect((await call('ben', 'update', { collection: shared, changes: [{ op: 'change_custom_block', custom_block: customBlock.id, name: 'Mine' }] })).error).toContain('only read')
    expect((await call('cy', 'update', { collection: shared, changes: [{ op: 'change_custom_block', custom_block: customBlock.id, name: 'Mine' }] })).error).toContain('No such collection')
    expect(await customBlockList('ana')).toMatchObject([{ name: 'Places' }])
  })

  it('calls a custom block by the name given, even where the block saved has a name of its own', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    await call('ana', 'update', { document: food, changes: [{ op: 'change_block', block: top, set: { name: 'Eateries' } }] })
    expect(await save('ana', { document: food, block: top, name: 'Places' })).toMatchObject({ name: 'Places' })
    expect(await save('ana', { document: food, block: top })).toMatchObject({ name: 'Eateries' })
  })

  it('keeps what a custom block is called when a block with a name of its own is saved over it without a name', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    const first = await save('ana', { document: food, block: top, name: 'Places' })
    await call('ana', 'update', { document: food, changes: [{ op: 'change_block', block: top, set: { name: 'Eateries' } }] })
    expect(await save('ana', { document: food, block: top, over: first.id })).toMatchObject({ name: 'Places' })
    expect(await save('ana', { document: food, block: top, over: first.id, name: 'Lunch' })).toMatchObject({ name: 'Lunch' })
  })

  it('refuses a change sent by a name it no longer has, as it refuses any it does not know', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    const customBlock = await save('ana', { document: food, block: top })
    const unknown = (await call('ana', 'update', { collection: shared, changes: [{ op: 'no_such_change' }] })).error!
    for (const old of [{ op: 'save_block', document: food, block: top }, { op: 'save_over', saved: customBlock.id, document: food, block: top }, { op: 'delete_saved', saved: customBlock.id }, { op: 'save_template', document: food }, { op: 'delete_template', template: 'nowhere' }]) {
      expect((await call('ana', 'update', { collection: shared, changes: [old], confirm: true })).error, old.op).toBe(unknown.replaceAll('no_such_change', old.op))
    }
    expect(await customBlockList('ana')).toHaveLength(1)
  })

  it('saves a block in a list with other changes to the collection, all of them or none', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    const refused = await call('ana', 'update', { collection: shared, changes: [{ op: 'save_custom_block', document: food, block: top, name: 'Places' }, { op: 'change_folder', folder: 'nowhere', title: 'Home' }] })
    expect(refused.error).toBe('change 1 (change_folder): There is no folder nowhere in this collection.')
    expect(await customBlockList('ana')).toEqual([])
    expect(originOf(world.docs.get(`document_${food}`)!, top)).toBeNull()

    const made = (await call('ana', 'update', { collection: shared, changes: [{ op: 'add_folder', title: 'Home', as: 'home' }, { op: 'save_custom_block', document: food, block: top, name: 'Places', as: 'places' }] })).result as unknown as { change: number; as: string; id: string; version?: string }[]
    expect(made).toEqual([
      { change: 0, as: 'home', id: expect.any(String) },
      { change: 1, as: 'places', id: expect.any(String), version: expect.any(String) },
    ])
    expect(await customBlockList('ana')).toMatchObject([{ id: made[1]!.id, name: 'Places' }])
    expect(originOf(world.docs.get(`document_${food}`)!, top)).toMatchObject({ collection: shared, block: made[1]!.id, version: made[1]!.version })

    // Placed in another document, as a document's change.
    const chores = await newTasks()
    const needs = (await customBlockList('ana'))[0]!.needs
    const [{ id: copy }] = (await call('ana', 'update', { document: chores, changes: [{ op: 'place_block', custom_block: made[1]!.id, make: needs.map((slot) => slot.id) }] })).result as unknown as [{ id: string }]
    expect((await structureOf(chores)).blocks.find((block) => block.id === copy)).toMatchObject({ name: 'Places', in: null })
  })

  it('tries saving a block without writing anything anywhere', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    await customBlockList('ana')
    const held = () => [`document_${food}`, listRoomOf(shared)].map((room) => Y.encodeStateAsUpdate(world.docs.get(room)!))
    const before = held()
    expect((await call('ana', 'whatif', { collection: shared, changes: [{ op: 'save_custom_block', document: food, block: top, name: 'Places' }] })).result).toEqual({ would: 'go_through', created: [{ change: 0, id: expect.any(String), version: expect.any(String) }] })
    expect(held()).toEqual(before)
    expect(originOf(world.docs.get(`document_${food}`)!, top)).toBeNull()
    expect((await call('ana', 'whatif', { collection: shared, changes: [{ op: 'save_custom_block', document: food, block: 'nowhere' }] })).result).toEqual({ would: 'refuse', message: 'change 0 (save_custom_block): no block nowhere', reason: 'no block nowhere' })
    expect(held()).toEqual(before)
  })

})

describe('the channel onto a collection an agent changes through', () => {
  const access = (userId: string) => ({ db, userId, rooms: world.ask, runtime: { ...world.runtime, writer: `agent:${userId}` } })
  const channel = (userId: string, collection: string, role: 'editor' | 'reader' = 'editor') => contentsOf(access(userId), collection, role)
  const listed = (collection: string) => (world.docs.get(listRoomOf(collection)) ? readDocuments(world.docs.get(listRoomOf(collection))!).map((each) => each.id) : [])
  const registered = async (id: string) => (await db.prepare(`select "collectionId" from "document" where "room" = ?`).bind(`document_${id}`).first<{ collectionId: string }>())?.collectionId ?? null
  const records = (id: string) => readRecords(world.docs.get(`document_${id}`)!, { table: 't-tasks' }).map((record) => record.values['t-title'])

  async function chores(): Promise<string> {
    const id = await newTasks()
    await call('ana', 'update', { document: id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Sweep' } }] })
    return id
  }

  it('makes a copy of a document holding everything it holds, registered in its collection', async () => {
    const source = await chores()
    const [made] = await channel('ana', shared).change([{ op: 'add_document', title: 'Chores again', copy_of: source }])
    expect(listed(shared)).toContain(made!.id)
    expect(await registered(made!.id)).toBe(shared)
    expect(records(made!.id)).toEqual(['Sweep'])
    expect(readStructure(world.docs.get(`document_${made!.id}`)!)).toEqual(readStructure(world.docs.get(`document_${source}`)!))
  })

  it('copies a document the account can only read into a collection it edits, and refuses a reader any change to the contents', async () => {
    const source = await chores()
    const own = (await createCollection(db, 'ben', 'Ben’s')).id
    const [made] = await channel('ben', own).change([{ op: 'add_document', title: 'Borrowed', copy_of: source }])
    expect(records(made!.id)).toEqual(['Sweep'])
    await expect(channel('ben', shared, 'reader').change([{ op: 'add_document', title: 'Mine', copy_of: source }])).rejects.toThrow(READ_ONLY_COLLECTION)
    expect(listed(shared)).toEqual([source])
  })

  it('answers a copy of a document in a collection the account is not in as if there were no such document, leaving nothing made', async () => {
    const theirs = (await createCollection(db, 'cy', 'Cy’s')).id
    const [elsewhere] = await channel('cy', theirs).change([{ op: 'add_document', title: 'Secret', template: 'tasks' }])
    await expect(channel('ana', shared).change([{ op: 'add_document', title: 'Peek', copy_of: elsewhere!.id }])).rejects.toThrow('No such document.')
    await expect(channel('ana', shared).change([{ op: 'add_document', title: 'Peek', copy_of: 'never-made' }])).rejects.toThrow('No such document.')
    expect(listed(shared)).toEqual([])
    expect((await db.prepare(`select count(*) as "n" from "document" where "collectionId" = ?`).bind(shared).first<{ n: number }>())!.n).toBe(0)
  })

  it('refuses a copy into a collection with no room for it whole, leaving nothing listed or registered', async () => {
    const source = await chores()
    await db.prepare(`update "document" set "bytes" = ? where "room" = ?`).bind(CAPS.storageBytesPerCollection, `document_${source}`).run()
    await expect(channel('ana', shared).change([{ op: 'add_document', title: 'One more', copy_of: source }])).rejects.toThrow(
      'This collection has no room for another document: it has used the 100 MB a collection can store. Free some of its storage to make one.',
    )
    expect(listed(shared)).toEqual([source])
    expect((await db.prepare(`select count(*) as "n" from "document" where "collectionId" = ?`).bind(shared).first<{ n: number }>())!.n).toBe(1)
  })

  it('saves a document as a template with its structure and blocks and none of its records, and starts a new document from it', async () => {
    const source = await chores()
    const [template] = await channel('ana', shared).change([{ op: 'save_custom_template', document: source }])
    const customTemplate = readTemplates(world.docs.get(listRoomOf(shared))!).find((each) => each.id === template!.id)!
    expect(customTemplate).toMatchObject({ title: 'Chores', base: 'tree' })
    expect(customTemplate.structure).not.toContain('Sweep')
    const [made] = await channel('ana', shared).change([{ op: 'add_document', title: 'Next week', template: template!.id }])
    expect(await registered(made!.id)).toBe(shared)
    const started = world.docs.get(`document_${made!.id}`)!
    expect(readStructure(started)).toEqual(readStructure(world.docs.get(`document_${source}`)!))
    expect(records(made!.id)).toEqual([])
  })

  it('saves no template of a document in a collection the account is not in', async () => {
    const theirs = (await createCollection(db, 'cy', 'Cy’s')).id
    const [elsewhere] = await channel('cy', theirs).change([{ op: 'add_document', title: 'Secret', template: 'tasks' }])
    expect((await channel('ana', shared).whatIf([{ op: 'save_custom_template', document: elsewhere!.id }])).would).toBe('refuse')
    await expect(channel('ana', shared).change([{ op: 'save_custom_template', document: elsewhere!.id }])).rejects.toThrow(OperationError)
    expect(readTemplates(world.docs.get(listRoomOf(shared))!)).toEqual([])
  })

  it('deletes a document only once accepted, taking its registration and its storage as the app does', async () => {
    const id = await chores()
    await expect(channel('ana', shared).change([{ op: 'delete_document', document: id }])).rejects.toThrow(NeedsAccepting)
    expect(listed(shared)).toEqual([id])
    await channel('ana', shared).change([{ op: 'delete_document', document: id }], { confirm: true })
    expect(listed(shared)).toEqual([])
    expect(await registered(id)).toBeNull()
    expect(world.docs.has(`document_${id}`)).toBe(false)
  })

  it('unlists a document a device listed that never reached the server, with nothing to remove', async () => {
    await world.ask(listRoomOf(shared), { call: 'read_contents', of: 'documents' })
    const list = world.docs.get(listRoomOf(shared))!
    const [made] = makeContents(list, [{ op: 'add_document', title: 'Offline' }], { writer: 'ana', steps: [{}] })
    await channel('ana', shared).change([{ op: 'delete_document', document: made!.id }], { confirm: true })
    expect(listed(shared)).toEqual([])
  })

  it('refuses a reader a delete, leaving the document where it was', async () => {
    const id = await chores()
    await expect(channel('ben', shared, 'reader').change([{ op: 'delete_document', document: id }], { confirm: true })).rejects.toThrow(READ_ONLY_COLLECTION)
    expect(await registered(id)).toBe(shared)
    expect(world.docs.has(`document_${id}`)).toBe(true)
  })
})

describe('what a room is asked for to start a document', () => {
  const history = async () => {
    const kept = new History(memoryStorage())
    await kept.open(null, Date.now())
    return kept
  }

  it('writes only the starting contents, and reads only to copy or make a template', () => {
    expect(writes({ call: 'template', key: 'tasks' })).toBe(true)
    expect(writes({ call: 'fill_structure', structure: '{}' })).toBe(true)
    expect(writes({ call: 'fill_contents', contents: '' })).toBe(true)
    expect(writes({ call: 'copy' })).toBe(false)
    expect(writes({ call: 'as_template' })).toBe(false)
    for (const call of [{ call: 'copy' }, { call: 'as_template' }, { call: 'fill_structure', structure: '{}' }, { call: 'fill_contents', contents: '' }] as RoomCall[]) expect(versionsRead(call)).toEqual([])
  })

  it('carries a copy across in base64, byte for byte', async () => {
    const source = new Y.Doc()
    source.getText('words').insert(0, 'every byte \u{1F600}')
    const copied = (await answerRoomCall(source, { call: 'copy' }, await history())) as string
    expect(fromBase64(copied)).toEqual(Y.encodeStateAsUpdate(source))
    const target = new Y.Doc()
    await answerRoomCall(target, { call: 'fill_contents', contents: copied }, await history())
    expect(target.getText('words').toString()).toBe('every byte \u{1F600}')
  })

  it('fills only a document that holds nothing, refusing one with a table, field, record or block and leaving it as it was', async () => {
    const source = new Y.Doc()
    applyTemplate(source, TEMPLATES.find((template) => template.key === 'tasks')!)
    const copied = (await answerRoomCall(source, { call: 'copy' }, await history())) as string
    const { structure } = (await answerRoomCall(source, { call: 'as_template' }, await history())) as { structure: string }
    const holding: Record<string, (doc: Y.Doc) => void> = {
      table: (doc) => void addTable(doc, 'Things'),
      field: (doc) => void addField(doc, { name: 'Loose', kind: 'text', parent: addTable(doc, 'Things').id }),
      record: (doc) => void addRecord(doc, { parent: inTable(addTable(doc, 'Things').id), values: {} }),
      block: (doc) => void addBlock(doc, { kind: 'text', name: 'Words' }),
    }
    for (const [what, put] of Object.entries(holding)) {
      for (const fill of [{ call: 'template', key: 'tasks' }, { call: 'fill_structure', structure }, { call: 'fill_contents', contents: copied }] as RoomCall[]) {
        const doc = new Y.Doc()
        put(doc)
        const before = Y.encodeStateVector(doc)
        await expect(answerRoomCall(doc, fill as Exclude<RoomCall, { call: 'writers' }>, await history()), `${fill.call} into a document holding a ${what}`).rejects.toThrow(
          new OperationError('starting contents go only into a new document, and this one already holds tables, fields or blocks'),
        )
        expect(Y.encodeStateVector(doc)).toEqual(before)
      }
    }
    for (const fill of [{ call: 'template', key: 'tasks' }, { call: 'fill_structure', structure }, { call: 'fill_contents', contents: copied }] as RoomCall[]) {
      const doc = new Y.Doc()
      await answerRoomCall(doc, fill as Exclude<RoomCall, { call: 'writers' }>, await history())
      expect(readStructure(doc)).toEqual(readStructure(source))
    }
  })

  it('refuses to copy a document past the most one can hold', async () => {
    const source = new Y.Doc()
    source.getText('words').insert(0, 'x'.repeat(DOCUMENT_LIMIT + 1))
    await expect(answerRoomCall(source, { call: 'copy' }, await history())).rejects.toThrow(COPY_TOO_LARGE)
  })
})
