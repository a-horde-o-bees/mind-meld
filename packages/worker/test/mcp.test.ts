import { createFolder, moveListed } from '@mind-meld/core/collab/collection-list'
import { makeContents, READ_ONLY_COLLECTION, readDocuments, readTemplates } from '@mind-meld/core/collab/contents'
import { COPY_TOO_LARGE, DOCUMENT_LIMIT } from '@mind-meld/core/collab/fullness'
import { readRecords, readStructure } from '@mind-meld/core/collab/operations'
import { conflictsMap, writerOf } from '@mind-meld/core/collab/conflict-entries'
import { addPlaceConflict } from '@mind-meld/core/collab/place-conflicts'
import { addConflict, addField, addRecord, addTable, inTable } from '@mind-meld/core/collab/records'
import { addBlock } from '@mind-meld/core/collab/blocks'
import { applyTemplate, TEMPLATES } from '@mind-meld/core/collab/templates'
import { originOf, recordSavers } from '@mind-meld/core/collab/saved-blocks'
import { openWalk, type Download } from '@mind-meld/core/collab/history-walk'
import { FRAME_EVENTS } from '@mind-meld/core/lib/coded-markup'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { answerRoomCall, fromBase64, NeedsAccepting, OperationError, versionsRead, writes, type RoomCall } from '../src/agent'
import { createCollection } from '../src/collections'
import { History, HistoryError } from '../src/history'
import { memoryStorage } from './history-storage'
import { CAPS } from '../src/limits'
import { addPerson } from '../src/members'
import { online, type Runtime } from '../src/online'
import { listRoomOf } from '../src/routing'
import { agentServer, CHANGE_GROUPS, contentsOf, ToolError, TOOLS } from '../src/mcp'
import { addMember, addUser, migratedDatabase } from './d1'

/** Rooms as plain documents, answering as a room does. Every change is recorded as `writer`'s. */
function rooms() {
  const docs = new Map<string, Y.Doc>()
  const said = { writer: 'agent:ana' }
  const histories = new Map<string, History>()
  const ask = async (room: string, call: RoomCall) => {
    if (!docs.has(room)) {
      docs.set(room, new Y.Doc())
      histories.set(room, new History(memoryStorage()))
      await histories.get(room)!.open(null, Date.now())
      histories.get(room)!.watch(docs.get(room)!, () => said.writer)
    }
    // A room answers who its conflict entries name from its own record, which an entry written only by the room matches.
    if (call.call === 'writers') return [...new Set([...conflictsMap(docs.get(room)!).values()].map(writerOf))]
    try {
      const answer = await answerRoomCall(docs.get(room)!, call, histories.get(room)!)
      // A collection's room records who saved each saved block after every change, from its history.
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
    rooms: ask,
    discard: () => Promise.reject(new Error('no history is discarded here')),
    sizes: () => Promise.reject(new Error('no history is measured here')),
    wipe: async (room) => {
      docs.delete(room)
      histories.delete(room)
    },
    recheck: async () => {},
    tell: async () => {},
    announce: async () => {},
    later: () => {},
  }
  return { docs, ask, said, runtime }
}

let db: D1Database
let world: ReturnType<typeof rooms>
let shared: string

/** Call a tool the way an agent does: as JSON-RPC over HTTP, through the MCP server. */
async function call(userId: string, name: string, args: Record<string, unknown> = {}) {
  const handler = createMcpHandler(() => agentServer({ db, userId, rooms: world.ask, runtime: world.runtime }))
  const response = await handler.fetch(
    new Request('https://planner.example.com/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }),
  )
  const text = await response.text()
  const message = JSON.parse(text.startsWith('{') ? text : text.slice(text.indexOf('data: ') + 6)) as {
    result: { content: { text: string }[]; isError?: boolean }
  }
  const said = message.result.content[0]!.text
  return message.result.isError ? { error: said } : { result: JSON.parse(said) as never }
}

beforeEach(async () => {
  db = migratedDatabase()
  world = rooms()
  for (const id of ['ana', 'ben', 'cy']) await addUser(db, id)
  shared = (await createCollection(db, 'ana', 'Household')).id
  await addMember(db, shared, 'ben', 'reader')
})

async function newTasks(): Promise<string> {
  const { result } = await call('ana', 'create_document', { collection: shared, title: 'Chores', template: 'tasks' })
  return (result as unknown as { id: string }).id
}

describe('the tools an agent has', () => {
  it('describes each one to the agent, marking those that only read', async () => {
    const handler = createMcpHandler(() => agentServer({ db, userId: 'ana', rooms: world.ask, runtime: world.runtime }))
    const response = await handler.fetch(
      new Request('https://planner.example.com/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
    )
    const text = await response.text()
    const listed = (JSON.parse(text.startsWith('{') ? text : text.slice(text.indexOf('data: ') + 6)) as {
      result: { tools: { name: string; annotations: { readOnlyHint: boolean }; inputSchema: unknown }[] }
    }).result.tools
    expect(listed.map((tool) => tool.name)).toEqual(TOOLS.map((tool) => tool.name))
    expect(listed.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => tool.name)).toEqual([
      'create_document',
      'rename_document',
      'change_document',
      'saved_blocks',
    ])
    expect(listed.find((tool) => tool.name === 'what_if')).toMatchObject({ annotations: { readOnlyHint: true } })
  })

  // Every agent pays for the tool list in every conversation, whether or not it uses this app, so the list says what
  // each tool is for and the reference is read a part at a time, by an agent that needs that part.
  describe('what an agent is told up front, and what only when it asks', () => {
    const operations = [...readFileSync(new URL('../../core/src/collab/operations.ts', import.meta.url), 'utf8').split('function make(')[1]!.matchAll(/^ {4}case '([a-z_]+)':/gm)].map((found) => found[1]!)
    const reference = async (group: string) => ((await call('ana', 'describe_changes', { group })).result as unknown as { operations: string }).operations
    const listed = async () => {
      const handler = createMcpHandler(() => agentServer({ db, userId: 'ana', rooms: world.ask, runtime: world.runtime }))
      const response = await handler.fetch(
        new Request('https://planner.example.com/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        }),
      )
      const text = await response.text()
      return (JSON.parse(text.startsWith('{') ? text : text.slice(text.indexOf('data: ') + 6)) as { result: { tools: { name: string; description: string }[] } }).result.tools
    }

    it('knows every operation the typed layer takes', () => {
      expect(operations).toContain('add_table')
      expect(operations).toContain('edit_text')
      expect(operations.length).toBeGreaterThan(20)
    })

    it('spells out no operation in the tool list', async () => {
      const upFront = JSON.stringify(await listed())
      // "count" is also a word; the rest are names nothing else would be called.
      for (const operation of operations.filter((each) => each.includes('_'))) expect(upFront, operation).not.toContain(operation)
    })

    it('describes every operation in one part of the reference and no other', async () => {
      const parts = await Promise.all(CHANGE_GROUPS.map(async (group) => [group, await reference(group)] as const))
      for (const operation of operations) {
        const where = parts.filter(([, text]) => new RegExp(`(^|[^a-z_"'])${operation} \\{`, 'm').test(text)).map(([group]) => group)
        expect(where, operation).toHaveLength(1)
      }
    })

    it('names tools and parts of the reference by the words the app uses for them', async () => {
      const tools = await listed()
      expect(tools.map((tool) => tool.name)).toContain('read_structure')
      expect(CHANGE_GROUPS).toContain('structure')
      const said = JSON.stringify([CHANGE_GROUPS, tools.map(({ name, description }) => ({ name, description }))])
      expect(said).not.toMatch(/schema|shape/)
    })

    it('says where each part of the reference is, in the tool that reads it', async () => {
      const describe = (await listed()).find((tool) => tool.name === 'describe_changes')!
      for (const group of CHANGE_GROUPS) expect(describe.description, group).toContain(`${group}: `)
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
    const records = (await call('ana', 'describe_changes', { group: 'records' })).result as unknown as { how: string; operations: string }
    expect(records.how).toContain('"@name"')
    expect(records.operations).toContain('add_record')
    expect(records.operations).not.toContain('add_field')
    const structure = (await call('ana', 'describe_changes', { group: 'structure' })).result as unknown as { operations: string }
    expect(structure.operations).toContain('add_field')
    expect(structure.operations).not.toContain('add_block')
    const blocks = (await call('ana', 'describe_changes', { group: 'blocks' })).result as unknown as { operations: string }
    // The kinds of block follow the line that says a block is one of them, with nothing in between.
    expect(blocks.operations).toMatch(/block is one of:\n {2}\{ kind: "table"/)
    expect(blocks.operations).not.toContain('set_screen')
    expect(blocks.operations).not.toContain('set_level')
    const saved = (await call('ana', 'describe_changes', { group: 'saved' })).result as unknown as { operations: string }
    expect(saved.operations).toContain('place_block')
    const history = (await call('ana', 'describe_changes', { group: 'history' })).result as unknown as { operations: string }
    expect(history.operations).toContain('"conflict"')
    const reading = (await call('ana', 'describe_changes', { group: 'reading' })).result as unknown as { operations: string }
    expect(reading.operations).toContain('"referring"')
  })

  it('tells an agent writing a coded block everything its script is handed', async () => {
    const code = ((await call('ana', 'describe_changes', { group: 'code' })).result as unknown as { operations: string }).operations
    expect(code).toContain('{ kind: "code", name?, uses?, html?, script?, readOnly? }')
    for (const handed of ['data.tables', 'data.record', 'data.readOnly', 'data.read(', 'data.change(', 'data.watch(', 'render(', 'on(']) expect(code, handed).toContain(handed)
    // Every event a script can hear is named, and none that it cannot.
    expect(/type is one of ([a-z, ]+)\./.exec(code)![1]!.split(', ')).toEqual(FRAME_EVENTS)
  })

  it('lets an agent place a coded block wired to a table and read it back', async () => {
    const id = await newTasks()
    const block = { kind: 'code', name: 'Tally', uses: { tasks: { table: 't-tasks', fields: { title: 't-title', status: 't-status' } } }, html: '<ul id="tally"></ul>', script: "render('<li>' + (await data.read('tasks')).length + '</li>', '#tally')" }
    const made = (await call('ana', 'change_document', { document: id, changes: [{ op: 'add_block', block }] })).result as unknown as { id: string }[]
    const full = (await call('ana', 'read_structure', { document: id, full: true })).result as unknown as { blocks: { id: string }[] }
    expect(full.blocks.find((each) => each.id === made[0]!.id)).toMatchObject(block)
    // A field of another table is not one its script can be handed under this table.
    const refused = await call('ana', 'change_document', { document: id, changes: [{ op: 'change_block', block: made[0]!.id, set: { uses: { tasks: { table: 't-tasks', fields: { x: 'nothing' } } } } }] })
    expect((refused as { error?: string }).error).toContain('no field nothing')
  })

  it('gives the structure of a document, and every detail only when asked', async () => {
    const id = await newTasks()
    const summary = (await call('ana', 'read_structure', { document: id })).result as unknown as { tables: { fields: { id: string; choices?: unknown }[] }[] }
    expect(summary.tables[0]!.fields.find((field) => field.id === 't-status')!.choices).toBe(4)
    const full = (await call('ana', 'read_structure', { document: id, full: true })).result as unknown as { tables: { fields: { id: string; choices?: unknown[] }[] }[] }
    expect(full.tables[0]!.fields.find((field) => field.id === 't-status')!.choices).toHaveLength(4)
  })

  it('returns a link a person can open to the document it creates', async () => {
    const handler = createMcpHandler(() => agentServer({ db, userId: 'ana', origin: 'https://planner.example.com', rooms: world.ask, runtime: world.runtime }))
    const response = await handler.fetch(
      new Request('https://planner.example.com/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_document', arguments: { collection: shared, title: 'Places', template: 'restaurants' } } }),
      }),
    )
    const text = await response.text()
    const message = JSON.parse(text.startsWith('{') ? text : text.slice(text.indexOf('data: ') + 6)) as { result: { content: { text: string }[] } }
    const made = JSON.parse(message.result.content[0]!.text) as { id: string; link: string; icon: string }
    expect(made.link).toBe(`https://planner.example.com/#/${shared}/document/${made.id}`)
    expect(made.icon).toBe('🍽️')
  })

  it('reads a table as whole records, a page at a time, through a block that shows some of them, and one record with what points at it', async () => {
    const { result } = await call('ana', 'create_document', { collection: shared, title: 'Places', template: 'restaurants' })
    const id = (result as unknown as { id: string }).id
    const made = await call('ana', 'change_document', {
      document: id,
      changes: [
        { op: 'add_record', table: 'f-restaurants', values: { 'r-name': 'Athens Pizza' }, as: 'athens' },
        { op: 'add_record', table: 'f-restaurants', values: { 'r-name': 'Cava' } },
        { op: 'add_record', table: 'f-orders', values: { 'o-restaurant': '@athens', 'o-who': 'Zach', 'o-what': 'Pizza', 'o-active': true } },
        { op: 'add_record', table: 'f-orders', values: { 'o-restaurant': '@athens', 'o-who': 'Zach', 'o-what': 'Hummus' } },
      ],
    })
    const athens = (made.result as unknown as { id: string }[])[0]!.id
    expect((await call('ana', 'read_records', { document: id, table: 'f-restaurants', limit: 1 })).result).toEqual({
      records: [{ id: athens, values: { 'r-name': 'Athens Pizza' } }],
      total: 2,
      next: '1',
    })
    expect((await call('ana', 'read_records', { document: id, block: 'restaurants' })).result).toMatchObject({ total: 2, records: [{ values: { 'r-name': 'Athens Pizza' } }, { values: { 'r-name': 'Cava' } }] })
    // A block inside a record's layout shows the records pointing at that record, here the ticked ones.
    expect((await call('ana', 'read_records', { document: id, block: 'active-orders-by-person', record: athens })).result).toMatchObject({ total: 1, records: [{ values: { 'o-who': 'Zach', 'o-what': 'Pizza' } }] })
    expect((await call('ana', 'read_records', { document: id, record: athens })).result).toMatchObject({
      name: 'Athens Pizza',
      referring: { 'o-restaurant': { total: 2, records: [{ id: expect.any(String), name: 'Pizza' }, { id: expect.any(String), name: 'Hummus' }] } },
    })
  })

  it('creates a document from a template, lists it and works with its records', async () => {
    const id = await newTasks()
    expect((await call('ana', 'list_documents', { collection: shared })).result).toEqual([{ id, title: 'Chores', icon: '✅' }])

    const structure = (await call('ana', 'read_structure', { document: id })).result as unknown as { tables: { name: string; fields: { name: string }[] }[] }
    expect(structure).not.toHaveProperty('fields')
    expect(structure.tables.map((table) => table.name)).toEqual(['Tasks'])
    expect(structure.tables[0]!.fields.map((field) => field.name)).toEqual(['Task', 'Status', 'Assigned to', 'When', 'Notes', 'Part of'])

    const changed = await call('ana', 'change_document', {
      document: id,
      changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Bins', 't-assignee': 'ben', 't-notes': 'Out by **7**.' } }],
    })
    expect(changed.result).toMatchObject([{ change: 0 }])
    expect((await call('ana', 'read_records', { document: id, table: 't-tasks' })).result).toMatchObject({
      total: 1,
      records: [{ values: { 't-title': 'Bins', 't-assignee': 'ben', 't-notes': 'Out by **7**.' } }],
    })

    await call('ana', 'rename_document', { document: id, title: 'Jobs' })
    expect((await call('ben', 'list_documents', { collection: shared })).result).toMatchObject([{ title: 'Jobs' }])
  })

  it('says which folder each document is filed in', async () => {
    const id = await newTasks()
    const list = world.docs.get(listRoomOf(shared))!
    const outer = createFolder(list, 'Home')
    const inner = createFolder(list, 'Weekly', outer.id)
    moveListed(list, id, 0, inner.id)
    expect((await call('ana', 'list_documents', { collection: shared })).result).toEqual([
      { id, title: 'Chores', icon: '✅', folder: 'Home / Weekly' },
    ])
  })

  it("counts a new document against its collection, and lists none once that collection's storage is used up, while another collection still takes one", async () => {
    const id = await newTasks()
    expect(await db.prepare(`select "createdBy", "collectionId" from "document" where "room" = ?`).bind(`document_${id}`).first()).toEqual({ createdBy: 'ana', collectionId: shared })

    await db.prepare(`update "document" set "bytes" = ? where "room" = ?`).bind(CAPS.storageBytesPerCollection, `document_${id}`).run()
    const refused = await call('ana', 'create_document', { collection: shared, title: 'One more' })
    expect(refused.error).toBe(
      'This collection has no room for another document: it has used the 100 MB a collection can store. Free some of its storage to make one.',
    )
    expect((await call('ana', 'list_documents', { collection: shared })).result).toHaveLength(1)

    const other = (await createCollection(db, 'ana', 'Work')).id
    expect((await call('ana', 'create_document', { collection: other, title: 'Elsewhere' })).result).toMatchObject({ title: 'Elsewhere' })
  })

  it('refuses a new document in a collection that holds 1,000, saying that is why', async () => {
    await db.batch(
      Array.from({ length: CAPS.documentsPerCollection }, (_, index) =>
        db.prepare(`insert into "document" ("room", "collectionId", "createdBy") values (?, ?, 'ben')`).bind(`document_fill${index}`, shared),
      ),
    )
    expect((await call('ana', 'create_document', { collection: shared, title: 'One more' })).error).toBe(
      'This collection has no room for another document: it holds 1,000 documents, the most a collection can. Delete one to make another.',
    )
  })

  it('tells the agent in words why a change could not be made, and makes none of it', async () => {
    const id = await newTasks()
    const refused = await call('ana', 'change_document', {
      document: id,
      changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Kept?' } }, { op: 'add_record', table: 't-tasks', values: { 't-assignee': 'cy' } }],
    })
    expect(refused.error).toContain('change 1 (add_record)')
    expect(refused.error).toContain('member of this collection')
    expect((await call('ana', 'read_records', { document: id, table: 't-tasks' })).result).toEqual({ records: [], total: 0 })
  })
})

describe('what an agent may reach', () => {
  it('lets a reader read and refuses every change', async () => {
    const id = await newTasks()
    expect((await call('ben', 'read_structure', { document: id })).result).toBeDefined()
    expect((await call('ben', 'read_records', { document: id, table: 't-tasks' })).result).toEqual({ records: [], total: 0 })

    const before = Y.encodeStateAsUpdate(world.docs.get(`document_${id}`)!)
    for (const [name, args] of [
      ['change_document', { document: id, changes: [{ op: 'add_record', table: 't-tasks' }] }],
      ['rename_document', { document: id, title: 'Mine' }],
      ['create_document', { collection: shared, title: 'Mine' }],
    ] as const) {
      expect((await call('ben', name, args)).error).toMatch(/can only read/)
    }
    expect(Y.encodeStateAsUpdate(world.docs.get(`document_${id}`)!)).toEqual(before)
    expect((await call('ana', 'list_documents', { collection: shared })).result).toHaveLength(1)
  })

  it('answers someone outside the collection as if nothing were there', async () => {
    const id = await newTasks()
    expect((await call('cy', 'list_collections')).result).toMatchObject([{ name: 'Private' }])
    expect((await call('cy', 'list_documents', { collection: shared })).error).toBe('No such collection.')
    expect((await call('cy', 'list_members', { collection: shared })).error).toBe('No such collection.')
    for (const name of ['read_structure', 'read_records', 'read_history']) {
      expect((await call('cy', name, { document: id })).error).toBe('No such document.')
    }
    expect((await call('cy', 'change_document', { document: id, changes: [{ op: 'add_record', table: 't-tasks' }] })).error).toBe('No such document.')
    expect((await call('cy', 'read_structure', { document: 'never-made' })).error).toBe('No such document.')
    expect((await call('cy', 'read_structure', { document: '../collection_x' })).error).toBe('No such document.')
  })

  it('follows a change of role at once', async () => {
    const id = await newTasks()
    await db.prepare(`update "collection_member" set "role" = 'editor' where "userId" = 'ben'`).run()
    expect((await call('ben', 'change_document', { document: id, changes: [{ op: 'add_record', table: 't-tasks' }] })).result).toHaveLength(1)
    await db.prepare(`delete from "collection_member" where "userId" = 'ben'`).run()
    expect((await call('ben', 'read_records', { document: id, table: 't-tasks' })).error).toBe('No such document.')
  })

  it('treats someone invited as outside the collection until they join, and lists no invite as a member', async () => {
    const id = await newTasks()
    await addPerson(db, 'ana', shared, 'cy@example.com', 'editor')
    expect((await call('cy', 'list_collections')).result).toMatchObject([{ name: 'Private' }])
    expect((await call('cy', 'list_documents', { collection: shared })).error).toBe('No such collection.')
    expect((await call('cy', 'read_structure', { document: id })).error).toBe('No such document.')
    expect((await call('ana', 'list_members', { collection: shared })).result).toEqual([
      { id: 'ana', name: 'ana', role: 'editor' },
      { id: 'ben', name: 'ben', role: 'reader' },
    ])
  })

  it('lists the members a person field can name, without their addresses', async () => {
    expect((await call('ben', 'list_members', { collection: shared })).result).toEqual([
      { id: 'ana', name: 'ana', role: 'editor' },
      { id: 'ben', name: 'ben', role: 'reader' },
    ])
  })
})

describe('the addresses a member is shown', () => {
  it('shows no member another member’s address, nor an invite’s address they did not type, in anything they can read of a collection', async () => {
    await addMember(db, shared, 'cy', 'editor')
    await newTasks()
    await addPerson(db, 'ana', shared, 'dee@example.com', 'reader')
    await addPerson(db, 'cy', shared, 'eve@example.com', 'editor')
    await addPerson(db, 'ana', shared, 'fay@example.com', 'reader')
    await addPerson(db, 'cy', shared, 'fay@example.com', 'reader')
    const quiet = async () => {}
    const runtime: Runtime = { rooms: world.ask, discard: () => Promise.reject(new Error('unused')), sizes: () => Promise.reject(new Error('unused')), wipe: quiet, recheck: quiet, tell: quiet, announce: quiet, later: () => {} }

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
      for (const [tool, args] of [['list_collections', {}], ['list_members', { collection: shared }], ['list_documents', { collection: shared }], ['saved_blocks', { collection: shared }]] as const) {
        answers.push(await call(who, tool, args))
      }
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
    const { result: made } = await call('ana', 'create_document', { collection: shared, title: 'Orders' })
    const id = (made as unknown as { id: string }).id
    const [{ id: table }, { id: dish }] = (await call('ana', 'change_document', { document: id, changes: [{ op: 'add_table', name: 'Dishes', as: 'dishes' }, { op: 'add_field', table: '@dishes', name: 'Dish', kind: 'text' }] })).result as unknown as [{ id: string }, { id: string }]
    await call('ana', 'change_document', { document: id, changes: [{ op: 'add_record', table, values: { [dish!]: 'Soup' } }] })
    // An agent is told what a removal loses before it is made, as a person is.
    const refused = await call('ana', 'change_document', { document: id, changes: [{ op: 'delete_field', field: dish }] })
    expect(JSON.parse(refused.error!)).toMatchObject({ consequences: [{ change: 0, op: 'delete_field', emptied: 1 }] })
    await call('ana', 'change_document', { document: id, changes: [{ op: 'delete_field', field: dish }, { op: 'add_field', table, name: 'Meal', kind: 'text' }], confirm: true })

    const read = (await call('ben', 'read_history', { document: id })).result as unknown as { sessions: { by: string[]; structure: boolean; steps: { version: number; structure: boolean; by: string[] }[] }[]; oldest: number }
    expect(read.sessions).toHaveLength(1)
    expect(read.sessions[0]).toMatchObject({ by: ['agent:ana'], structure: true })
    const history = { versions: read.sessions[0]!.steps }
    expect(history.versions.map((step) => step.structure)).toEqual([true, false, true])
    expect(history.versions[0]!.by).toEqual(['agent:ana'])
    const before = history.versions[1]!.version

    const then = (await call('ben', 'read_structure', { document: id, version: before })).result as unknown as { tables: { fields: { name: string }[] }[] }
    expect(then.tables[0]!.fields.map((field) => field.name)).toEqual(['Dish'])
    const records = (await call('ben', 'read_records', { document: id, table, version: before, values: true })).result as unknown as { records: { values: Record<string, unknown> }[] }
    expect(records.records.map((record) => record.values)).toEqual([{ [dish!]: 'Soup' }])
    const now = (await call('ben', 'read_structure', { document: id })).result as unknown as { tables: { fields: { name: string }[] }[] }
    expect(now.tables[0]!.fields.map((field) => field.name)).toEqual(['Meal'])

    expect((await call('ben', 'read_structure', { document: id, version: 99 })).error).toMatch(/no version 99/)
    expect((await call('ben', 'read_history', { document: id, lost: true })).result).toEqual({ lost: [], names: {} })

    const paged = (await call('ben', 'read_history', { document: id, limit: 2 })).result as unknown as { sessions: { steps: { version: number }[] }[]; next: string }
    expect(paged.sessions.flatMap((session) => session.steps)).toHaveLength(2)
    const rest = (await call('ben', 'read_history', { document: id, limit: 2, cursor: paged.next })).result as unknown as { sessions: { steps: { version: number }[] }[]; next?: string }
    expect(rest.sessions.flatMap((session) => session.steps.map((step) => step.version))).toEqual([history.versions[2]!.version])
    expect(rest.next).toBeUndefined()
  })

  it('names every writer it lists as they are called now, a former member and a deleted account among them', async () => {
    const id = await newTasks()
    await addUser(db, 'dee')
    await addMember(db, shared, 'dee', 'editor')
    for (const writer of ['dee', 'agent:dee', 'gone', 'agent:gone', 'agent', 'system', 'unknown']) {
      world.said.writer = writer
      await call('ana', 'change_document', { document: id, changes: [{ op: 'add_table', name: `By ${writer}` }] })
    }
    await db.prepare(`delete from "collection_member" where "userId" = 'dee'`).run()
    await db.prepare(`update "user" set "name" = '' where "id" = 'ana'`).run()

    const read = (await call('ben', 'read_history', { document: id })).result as unknown as { sessions: { by: string[] }[]; names: Record<string, string> }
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

describe('what an agent reads of who set each value in conflict', () => {
  it('gives each candidate the writer id the room recorded and what that writer is called today', async () => {
    const id = await newTasks()
    const structure = (await call('ana', 'read_structure', { document: id })).result as unknown as { tables: { id: string; fields: { id: string; kind: string }[] }[] }
    const table = structure.tables[0]!
    const text = table.fields.find((field) => field.kind === 'text')!.id
    const made = (await call('ana', 'change_document', { document: id, changes: [{ op: 'add_record', table: table.id, values: { [text]: 'Sweep' } }] })).result as unknown as { id: string }[]
    const record = made[0]!.id
    const doc = world.docs.get(`document_${id}`)!
    addConflict(doc, record, text, [
      { value: 'Mop', by: 'ben' },
      { value: 'Dust', by: 'agent:ben' },
      { value: 'Wipe', by: 'gone' },
    ])
    addPlaceConflict(doc, { map: 'fields', id: text, key: 'name' }, [{ value: 'Chore', by: 'agent' }])
    await db.prepare(`update "user" set "name" = 'Benjamin' where "id" = 'ben'`).run()

    const read = (await call('ana', 'read_records', { document: id, record })).result as unknown as { conflicts: Record<string, unknown[]> }
    expect(read.conflicts[text]).toEqual([
      { value: 'Mop', by: 'ben', name: 'Benjamin' },
      { value: 'Dust', by: 'agent:ben', name: 'Agent of Benjamin' },
      { value: 'Wipe', by: 'gone', name: 'Deleted account' },
      { value: 'Sweep', by: 'unknown', name: 'Unknown' },
    ])
    const after = (await call('ana', 'read_structure', { document: id })).result as unknown as { conflicts: { candidates: unknown[] }[] }
    expect(after.conflicts[0]!.candidates).toEqual([
      { value: 'Chore', by: 'agent', name: 'An agent' },
      { value: expect.any(String), by: 'unknown', name: 'Unknown' },
    ])
  })
})

describe('what an agent is told a change would do, before it is made', () => {
  async function kitchen() {
    const { result: made } = await call('ana', 'create_document', { collection: shared, title: 'Orders' })
    const id = (made as unknown as { id: string }).id
    const ids = Object.fromEntries(
      ((await call('ana', 'change_document', {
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
    const refused = await call('ana', 'change_document', { document: id, changes })
    const answered = JSON.parse(refused.error!) as { error: string; consequences: { change: number; op: string }[] }
    expect(answered.consequences).toEqual([
      { change: 0, op: 'delete_field', of: { kind: 'field', id: ids.spare, name: 'Spare' }, structure: true },
      { change: 2, op: 'change_field', of: { kind: 'field', id: ids.dish, name: 'Meal' }, flagged: { unique: 2 } },
    ])
    expect(answered.error).toMatch(/Repeat the call with "confirm": true to make them all$/)
    const fields = async () => ((await call('ana', 'read_structure', { document: id })).result as unknown as { tables: { fields: { name: string }[] }[] }).tables[0]!.fields.map((field) => field.name)
    expect(await fields()).toEqual(['Dish', 'Spare'])

    expect((await call('ana', 'change_document', { document: id, changes, confirm: true })).result).toEqual([])
    expect(await fields()).toEqual(['Meal'])
  })

  it('makes a change with no consequence without confirm, and takes no word for it on a change itself', async () => {
    const { id, ids } = await kitchen()
    expect((await call('ana', 'change_document', { document: id, changes: [{ op: 'delete_record', record: ids.stew }] })).result).toEqual([])
    expect(JSON.parse((await call('ana', 'change_document', { document: id, changes: [{ op: 'delete_field', field: ids.spare, confirm: true }] })).error!)).toMatchObject({ consequences: [{ op: 'delete_field' }] })
  })

  it('answers what change_document would do with a list, making nothing in the document or its collection', async () => {
    const { id, ids } = await kitchen()
    const held = () => [`document_${id}`, listRoomOf(shared)].map((room) => Y.encodeStateAsUpdate(world.docs.get(room)!))
    const before = held()
    const asked = async (changes: unknown[]) => (await call('ana', 'what_if', { document: id, changes })).result as unknown as Record<string, unknown>

    const wrong = [{ op: 'add_record', table: 'nowhere' }]
    const refused = await asked(wrong)
    expect(refused).toMatchObject({ would: 'refuse', message: (await call('ana', 'change_document', { document: id, changes: wrong })).error })
    expect(refused.reason).toEqual(expect.any(String))

    const costly = [{ op: 'delete_field', field: ids.spare }]
    const accepting = await asked(costly)
    const answered = JSON.parse((await call('ana', 'change_document', { document: id, changes: costly })).error!) as { error: string; consequences: unknown[] }
    expect(accepting).toEqual({ would: 'need_accepting', message: answered.error, reason: expect.any(String), consequences: answered.consequences })

    expect(await asked([{ op: 'set_values', record: ids.soup, values: { [ids.dish!]: 'Soup' } }])).toEqual({ would: 'change_nothing' })

    const adding = [{ op: 'add_record', table: ids.dishes, values: { [ids.dish!]: 'Bread' }, as: 'bread' }]
    expect(await asked(adding)).toEqual({ would: 'go_through', created: [{ change: 0, as: 'bread', id: expect.any(String) }] })
    expect(held()).toEqual(before)
    expect((await call('ana', 'change_document', { document: id, changes: adding })).result).toEqual([{ change: 0, as: 'bread', id: expect.any(String) }])
  })

  it('answers a reader that a list would be refused, in the words change_document refuses it with, and someone outside as if nothing were there', async () => {
    const { id } = await kitchen()
    const changes = [{ op: 'add_table', name: 'Mine' }]
    const said = (await call('ben', 'change_document', { document: id, changes })).error
    expect((await call('ben', 'what_if', { document: id, changes })).result).toEqual({ would: 'refuse', message: said, reason: said })
    expect((await call('cy', 'what_if', { document: id, changes })).error).toBe('No such document.')
  })

  it('says in every part of the reference that confirm goes on the call', async () => {
    const { how } = (await call('ana', 'describe_changes', { group: 'records' })).result as unknown as { how: string }
    expect(how).toContain('Repeat the same call with "confirm": true')
  })
})

describe('putting the past back', () => {
  type Read = { sessions: { steps: { version: number; to: number }[] }[]; oldest: number }
  const latest = async (document: string) => ((await call('ana', 'read_history', { document })).result as unknown as Read).sessions[0]!.steps[0]!

  it('restores a deleted record and then a whole version from a version read_history gives, each one change history shows as the agent\'s', async () => {
    const id = await newTasks()
    const [{ id: kept }, { id: gone }] = (await call('ana', 'change_document', { document: id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Kept' } }, { op: 'add_record', table: 't-tasks', values: { 't-title': 'Gone' } }] })).result as unknown as [{ id: string }, { id: string }]
    const then = await latest(id)
    await call('ana', 'change_document', { document: id, changes: [{ op: 'delete_record', record: gone }] })
    await call('ana', 'change_document', { document: id, changes: [{ op: 'set_values', record: kept, values: { 't-title': 'Changed' } }] })
    const titles = async () => ((await call('ana', 'read_records', { document: id, table: 't-tasks' })).result as unknown as { records: { values: Record<string, unknown> }[] }).records.map((record) => record.values['t-title'])

    expect((await call('ana', 'change_document', { document: id, changes: [{ op: 'restore_record', version: then.version, record: gone }] })).result).toEqual([])
    expect(await titles()).toEqual(['Changed', 'Gone'])
    await call('ana', 'change_document', { document: id, changes: [{ op: 'restore_version', version: then.version }] })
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
    const [, { id: gone }] = (await call('ana', 'change_document', { document: id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Kept' } }, { op: 'add_record', table: 't-tasks', values: { 't-title': 'Gone' } }] })).result as unknown as [{ id: string }, { id: string }]
    const then = await latest(id)
    expect((await call('ana', 'what_if', { document: id, changes: [{ op: 'restore_version', version: then.version }] })).result).toEqual({ would: 'change_nothing' })
    await call('ana', 'change_document', { document: id, changes: [{ op: 'delete_record', record: gone }] })
    const before = Y.encodeStateAsUpdate(world.docs.get(`document_${id}`)!)
    expect((await call('ana', 'what_if', { document: id, changes: [{ op: 'restore_record', version: then.version, record: gone }] })).result).toEqual({ would: 'go_through', created: [] })
    expect((await call('ana', 'what_if', { document: id, changes: [{ op: 'restore_field', version: then.version, record: gone, field: 't-title' }] })).result).toMatchObject({ would: 'refuse', reason: 'This record has since been deleted.' })
    expect((await call('ana', 'what_if', { document: id, changes: [{ op: 'restore_record', version: 9999, record: gone }] })).result).toMatchObject({ would: 'refuse', message: 'change 0 (restore_record): there is no version 9999 to restore from' })
    expect(Y.encodeStateAsUpdate(world.docs.get(`document_${id}`)!)).toEqual(before)
  })

  it('refuses a version history does not keep, and the oldest state as a whole version, saying why', async () => {
    const id = await newTasks()
    const refused = await call('ana', 'change_document', { document: id, changes: [{ op: 'restore_record', version: 9999, record: 'r' }] })
    expect(refused.error).toBe('change 0 (restore_record): there is no version 9999 to restore from')
    const { oldest } = (await call('ana', 'read_history', { document: id })).result as unknown as Read
    expect((await call('ana', 'change_document', { document: id, changes: [{ op: 'restore_version', version: oldest }] })).error).toMatch(/^change 0 \(restore_version\): version 0 is the oldest state history keeps/)
  })

  it('restores from more than ten different versions in one list, and refuses a change naming a version not kept', async () => {
    const id = await newTasks()
    const made: { id: string; version: number }[] = []
    for (let each = 0; each < 12; each++) {
      const [{ id: record }] = (await call('ana', 'change_document', { document: id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': `task ${each}` } }] })).result as unknown as [{ id: string }]
      made.push({ id: record, version: (await latest(id)).version })
    }
    expect(new Set(made.map((each) => each.version)).size).toBe(12)
    await call('ana', 'change_document', { document: id, changes: made.map((each) => ({ op: 'delete_record', record: each.id })) })
    const titles = async () => ((await call('ana', 'read_records', { document: id, table: 't-tasks' })).result as unknown as { records: { values: Record<string, unknown> }[] }).records.map((record) => record.values['t-title'])
    expect(await titles()).toEqual([])

    const restores = made.map((each) => ({ op: 'restore_record', version: each.version, record: each.id }))
    const refused = await call('ana', 'change_document', { document: id, changes: [restores[0], { op: 'restore_record', version: 9999, record: made[1]!.id }] })
    expect(refused.error).toBe('change 1 (restore_record): there is no version 9999 to restore from')
    expect(await titles()).toEqual([])
    expect((await call('ana', 'change_document', { document: id, changes: restores })).result).toEqual([])
    expect(await titles()).toEqual(made.map((_, each) => `task ${each}`))
  })

  it('tells an agent asking for a template that does not exist just that, with no place in a list of changes', async () => {
    await expect(world.ask('document_none', { call: 'template', key: 'nope' })).rejects.toThrow(/^no template "nope"$/)
  })
})

describe('when a document last changed', () => {
  it('is recorded in the collection’s list when an agent changes it', async () => {
    const id = await newTasks()
    const entry = () => (world.docs.get(listRoomOf(shared))!.getMap('documents').get(id) as Y.Map<unknown>)
    entry().set('updatedAt', 1)
    await call('ana', 'change_document', { document: id, changes: [{ op: 'add_record', table: 't-tasks' }] })
    expect(entry().get('updatedAt')).toBeGreaterThan(Date.now() - 60_000)
  })
})

describe('blocks saved to place again', () => {
  it.todo('keeps nothing in the list when the document a block is saved from is full and will not record where its copy came from')

  interface Structure {
    tables: { id: string; name: string; fields: { id: string; name: string; kind: string }[] }[]
    blocks: { id: string; kind: string; in: string | null; name: string; opens?: string; of?: string }[]
  }
  const structureOf = async (document: string) => (await call('ana', 'read_structure', { document, full: true })).result as unknown as Structure
  const newFood = async () => ((await call('ana', 'create_document', { collection: shared, title: 'Lunch', template: 'restaurants' })).result as unknown as { id: string }).id
  /** The block Food orders opens on: its restaurants, whose rows open a restaurant's page. */
  interface SavedEntry {
    id: string
    version: string
    name: string
    needs: { id: string; name: string; fields: { id: string }[] }[]
  }
  /** Save a block to the shared collection, and answer the one just saved: the last listed, or the one saved over. */
  const save = async (userId: string, what: { document: string; block: string; name?: string; over?: string }): Promise<SavedEntry> => {
    const entries = (await call(userId, 'saved_blocks', { collection: shared, save: what })).result as unknown as SavedEntry[]
    return what.over ? entries.find((each) => each.id === what.over)! : entries.at(-1)!
  }
  const opening = (structure: Structure) => structure.blocks.find((block) => block.in === null && block.opens !== undefined)!

  it('saves a block to the collection without data, lists it by what it needs, and places a copy that makes the tables a document lacks', async () => {
    const food = await newFood()
    const saved = await save('ana', { document: food, block: opening(await structureOf(food)).id, name: 'Places to eat' })

    const listed = (await call('ben', 'saved_blocks', { collection: shared })).result as unknown as SavedEntry[]
    expect(listed).toMatchObject([{ id: saved.id, name: 'Places to eat' }])
    expect(listed[0]!.needs.map((slot) => slot.name)).toEqual(['Restaurants', 'Orders'])

    const chores = await newTasks()
    const refused = await call('ana', 'change_document', { document: chores, changes: [{ op: 'place_block', saved: saved.id }] })
    expect(refused.error).toContain('Restaurants needs a table')
    expect((await structureOf(chores)).tables.map((table) => table.name)).toEqual(['Tasks'])

    const before = (await structureOf(chores)).blocks.length
    const placed = await call('ana', 'change_document', { document: chores, changes: [{ op: 'place_block', saved: saved.id, make: listed[0]!.needs.map((slot) => slot.id) }] })
    expect(placed.result).toMatchObject([{ change: 0 }])
    const after = await structureOf(chores)
    expect(after.tables.map((table) => table.name)).toEqual(['Tasks', 'Restaurants', 'Orders'])
    expect(after.blocks.length - before).toBe((await structureOf(food)).blocks.length)
    const copy = after.blocks.find((block) => block.id === (placed.result as unknown as [{ id: string }])[0]!.id)!
    expect(copy).toMatchObject({ name: 'Places to eat', in: null, of: after.tables[1]!.id })
  })

  it('says of a saved block that holds code that it does and who saved it, and tells the copy placed from it', async () => {
    const chores = await newTasks()
    const block = { kind: 'code', name: 'Tally', uses: { tasks: { table: 't-tasks', fields: { title: 't-title' } } }, script: "render(String((await data.read('tasks')).length))" }
    const [{ id: made }] = (await call('ana', 'change_document', { document: chores, changes: [{ op: 'add_block', block }] })).result as unknown as [{ id: string }]
    const saved = (await save('ana', { document: chores, block: made })) as unknown as { id: string; code?: boolean; saver?: { by: string; name: string } }
    expect(saved).toMatchObject({ code: true })
    expect(saved.saver).toEqual({ by: 'agent:ana', name: 'Agent of ana' })
    // A saved block with no code says nothing of who saved it.
    const food = await newFood()
    expect(await save('ana', { document: food, block: opening(await structureOf(food)).id, name: 'Places to eat' })).not.toHaveProperty('code')

    const other = await newTasks()
    const [{ id: copy }] = (await call('ana', 'change_document', { document: other, changes: [{ op: 'place_block', saved: saved.id }] })).result as unknown as [{ id: string }]
    // The copy says which saved block and version it came from, and who saved that is read from the collection's record.
    expect(originOf(world.docs.get(`document_${other}`)!, copy)).toMatchObject({ collection: shared, block: saved.id })
    expect(originOf(world.docs.get(`document_${other}`)!, copy)).not.toHaveProperty('by')
  })

  it('names as a saved block’s saver who the room recorded sending it, saved over by someone else or saved before any was recorded', async () => {
    const chores = await newTasks()
    const block = { kind: 'code', name: 'Tally', uses: { tasks: { table: 't-tasks', fields: { title: 't-title' } } }, script: "render('0')" }
    const [{ id: made }] = (await call('ana', 'change_document', { document: chores, changes: [{ op: 'add_block', block }] })).result as unknown as [{ id: string }]
    const first = (await save('ana', { document: chores, block: made })) as unknown as { id: string }
    // Ben's agent saves it over: the room records its writer as Ben's agent, whoever the call is made for.
    world.said.writer = 'agent:ben'
    const over = (await save('ana', { document: chores, block: made, over: first.id })) as unknown as { saver?: { by: string; name: string } }
    expect(over.saver).toEqual({ by: 'agent:ben', name: 'Agent of ben' })
    // A saved block whose saver the room never recorded, as one saved before it did, said who saved it as an app wrote it.
    const list = world.docs.get(listRoomOf(shared))!
    list.getMap<Y.Map<unknown>>('blocks').get(first.id)!.delete('saver')
    list.getMap<Y.Map<unknown>>('blocks').get(first.id)!.set('by', JSON.stringify({ id: 'ana', name: 'Ana' }))
    const listed = (await call('ana', 'saved_blocks', { collection: shared })).result as unknown as { saver?: { by: string; name: string } }[]
    expect(listed[0]!.saver).toEqual({ by: 'unknown', name: 'Unknown' })
  })

  it('names who saved a block, when they have no name, as nobody can be named, never by their address or a blank', async () => {
    await db.prepare(`update "user" set "name" = '' where "id" = 'ana'`).run()
    const chores = await newTasks()
    const block = { kind: 'code', name: 'Tally', uses: { tasks: { table: 't-tasks', fields: { title: 't-title' } } }, script: "render('0')" }
    const [{ id: made }] = (await call('ana', 'change_document', { document: chores, changes: [{ op: 'add_block', block }] })).result as unknown as [{ id: string }]
    expect(((await save('ana', { document: chores, block: made })) as unknown as { saver?: { name: string } }).saver?.name).toBe('An agent')
  })

  it('places a saved block lacking what the document has none of when asked to, says what each block lacks, and wires it when it is placed again', async () => {
    const food = await newFood()
    const saved = await save('ana', { document: food, block: opening(await structureOf(food)).id, name: 'Places to eat' })
    const needs = ((await call('ana', 'saved_blocks', { collection: shared })).result as unknown as SavedEntry[])[0]!.needs
    const chores = await newTasks()
    const [{ id: copy }] = (await call('ana', 'change_document', { document: chores, changes: [{ op: 'place_block', saved: saved.id, unwired: true }] })).result as unknown as [{ id: string }]
    const lacking = (await structureOf(chores)) as unknown as { tables: { name: string }[]; blocks: { id: string; lacks?: string[] }[] }
    expect(lacking.tables.map((table) => table.name)).toEqual(['Tasks'])
    expect(lacking.blocks.find((block) => block.id === copy)!.lacks).toContain('a table for Restaurants')
    // The blocks that were there before lack nothing, and say nothing of it.
    expect(lacking.blocks.filter((block) => block.lacks === undefined).length).toBeGreaterThan(0)

    const wiring = [{ op: 'place_block', saved: saved.id, replace: copy, make: needs.map((slot) => slot.id) }]
    expect(JSON.parse((await call('ana', 'change_document', { document: chores, changes: wiring })).error!)).toMatchObject({ consequences: [{ op: 'place_block', of: { id: copy }, replaced: 'again' }] })
    const [{ id: wired }] = (await call('ana', 'change_document', { document: chores, changes: wiring, confirm: true })).result as unknown as [{ id: string }]
    const after = (await structureOf(chores)) as unknown as { tables: { name: string }[]; blocks: { id: string; lacks?: string[] }[] }
    expect(after.tables.map((table) => table.name)).toEqual(['Tasks', 'Restaurants', 'Orders'])
    expect(after.blocks.some((block) => block.id === copy)).toBe(false)
    expect(after.blocks.find((block) => block.id === wired)).not.toHaveProperty('lacks')
    expect(after.blocks.every((block) => block.lacks === undefined)).toBe(true)
  })

  it('places a newer version where a copy stands, once the saved block is saved over', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    const first = await save('ana', { document: food, block: top, name: 'Places' })
    const other = await newFood()
    const [{ id: copy }] = (await call('ana', 'change_document', { document: other, changes: [{ op: 'place_block', saved: first.id }] })).result as unknown as [{ id: string }]

    await call('ana', 'change_document', { document: food, changes: [{ op: 'change_block', block: top, set: { search: true } }] })
    const second = await save('ana', { document: food, block: top, over: first.id })
    expect(second.id).toBe(first.id)
    expect(second.version).not.toBe(first.version)

    const count = (await structureOf(other)).blocks.length
    const replacing = [{ op: 'place_block', saved: first.id, replace: copy }]
    expect(JSON.parse((await call('ana', 'change_document', { document: other, changes: replacing })).error!)).toMatchObject({ consequences: [{ op: 'place_block', replaced: 'newer' }] })
    const [{ id: newer }] = (await call('ana', 'change_document', { document: other, changes: replacing, confirm: true })).result as unknown as [{ id: string }]
    const structure = await structureOf(other)
    expect(structure.blocks).toHaveLength(count)
    expect(structure.blocks.some((block) => block.id === copy)).toBe(false)
    expect(structure.blocks.find((block) => block.id === newer)).toMatchObject({ name: 'Places', search: true })
  })

  it('records on the block just saved which saved block it is now a copy of', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    const saved = await save('ana', { document: food, block: top })
    const origin = originOf(world.docs.get(`document_${food}`)!, top)!
    expect(origin).toMatchObject({ collection: shared, block: saved.id, version: saved.version })
    expect(origin.pieces[0]).toBe(top)
    expect(Object.keys(origin.filling).sort()).toEqual(saved.needs.flatMap((slot) => [slot.id, ...slot.fields.map((field) => field.id)]).sort())
  })

  it('says there is no such block when asked to save one, or record where one came from, that the document lacks', async () => {
    const food = await newFood()
    expect((await call('ana', 'saved_blocks', { collection: shared, save: { document: food, block: 'nowhere' } })).error).toBe('no block nowhere')
    const origin = { collection: shared, block: 'saved', version: 'v', filling: {}, pieces: ['nowhere'] }
    await expect(world.ask(`document_${food}`, { call: 'adopt', block: 'nowhere', origin })).rejects.toThrow(new ToolError('no block nowhere'))
  })

  it('duplicates a block beside it', async () => {
    const food = await newFood()
    const structure = await structureOf(food)
    const top = opening(structure)
    const [{ id }] = (await call('ana', 'change_document', { document: food, changes: [{ op: 'duplicate_block', block: top.id }] })).result as unknown as [{ id: string }]
    const after = await structureOf(food)
    expect(after.blocks.find((block) => block.id === id)).toMatchObject({ kind: top.kind, of: top.of, in: null })
    expect(after.blocks).toHaveLength(structure.blocks.length * 2)
  })

  it('lets a reader list what is saved, and only someone who can change the collection save to it or take from it', async () => {
    const food = await newFood()
    const top = opening(await structureOf(food)).id
    expect((await call('ben', 'saved_blocks', { collection: shared, save: { document: food, block: top } })).error).toContain('only read')
    const saved = await save('ana', { document: food, block: top })
    expect((await call('ben', 'saved_blocks', { collection: shared, delete: saved.id })).error).toContain('only read')
    expect((await call('cy', 'saved_blocks', { collection: shared })).error).toContain('No such collection')
    expect((await call('ben', 'saved_blocks', { collection: shared })).result).toHaveLength(1)
    expect((await call('ana', 'saved_blocks', { collection: shared, delete: saved.id })).result).toEqual([])
  })
})

describe('the channel onto a collection an agent changes through', () => {
  const access = (userId: string) => ({ db, userId, rooms: world.ask, runtime: world.runtime })
  const channel = (userId: string, collection: string, role: 'editor' | 'reader' = 'editor') => contentsOf(access(userId), collection, role)
  const listed = (collection: string) => (world.docs.get(listRoomOf(collection)) ? readDocuments(world.docs.get(listRoomOf(collection))!).map((each) => each.id) : [])
  const registered = async (id: string) => (await db.prepare(`select "collectionId" from "document" where "room" = ?`).bind(`document_${id}`).first<{ collectionId: string }>())?.collectionId ?? null
  const records = (id: string) => readRecords(world.docs.get(`document_${id}`)!, { table: 't-tasks' }).map((record) => record.values['t-title'])

  async function chores(): Promise<string> {
    const id = await newTasks()
    await call('ana', 'change_document', { document: id, changes: [{ op: 'add_record', table: 't-tasks', values: { 't-title': 'Sweep' } }] })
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
    const [template] = await channel('ana', shared).change([{ op: 'save_template', document: source }])
    const saved = readTemplates(world.docs.get(listRoomOf(shared))!).find((each) => each.id === template!.id)!
    expect(saved).toMatchObject({ title: 'Chores', base: 'tree' })
    expect(saved.structure).not.toContain('Sweep')
    const [made] = await channel('ana', shared).change([{ op: 'add_document', title: 'Next week', saved_template: template!.id }])
    expect(await registered(made!.id)).toBe(shared)
    const started = world.docs.get(`document_${made!.id}`)!
    expect(readStructure(started)).toEqual(readStructure(world.docs.get(`document_${source}`)!))
    expect(records(made!.id)).toEqual([])
  })

  it('saves no template of a document in a collection the account is not in', async () => {
    const theirs = (await createCollection(db, 'cy', 'Cy’s')).id
    const [elsewhere] = await channel('cy', theirs).change([{ op: 'add_document', title: 'Secret', template: 'tasks' }])
    expect((await channel('ana', shared).whatIf([{ op: 'save_template', document: elsewhere!.id }])).would).toBe('refuse')
    await expect(channel('ana', shared).change([{ op: 'save_template', document: elsewhere!.id }])).rejects.toThrow(OperationError)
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
      for (const fill of [{ call: 'fill_structure', structure }, { call: 'fill_contents', contents: copied }] as RoomCall[]) {
        const doc = new Y.Doc()
        put(doc)
        const before = Y.encodeStateVector(doc)
        await expect(answerRoomCall(doc, fill as Exclude<RoomCall, { call: 'writers' }>, await history()), `${fill.call} into a document holding a ${what}`).rejects.toThrow(
          new OperationError('starting contents go only into a new document, and this one already holds tables, fields or blocks'),
        )
        expect(Y.encodeStateVector(doc)).toEqual(before)
      }
    }
    for (const fill of [{ call: 'fill_structure', structure }, { call: 'fill_contents', contents: copied }] as RoomCall[]) {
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
