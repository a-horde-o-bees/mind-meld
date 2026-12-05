import { createFolder, moveItem } from '@mind-meld/client/src/collab/collection-index'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { beforeEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { answerRoomCall, OperationError, type RoomCall } from '../src/agent'
import { createCollection } from '../src/collections'
import { CAPS } from '../src/limits'
import { indexRoomOf } from '../src/routing'
import { agentServer, ToolError, TOOLS } from '../src/mcp'
import { addMember, addUser, migratedDatabase } from './d1'

/** Rooms as plain documents, answering as a room does. */
function rooms() {
  const docs = new Map<string, Y.Doc>()
  const ask = async (room: string, call: RoomCall) => {
    if (!docs.has(room)) docs.set(room, new Y.Doc())
    try {
      return answerRoomCall(docs.get(room)!, call)
    } catch (err) {
      if (err instanceof OperationError) throw new ToolError(err.message)
      throw err
    }
  }
  return { docs, ask }
}

let db: D1Database
let world: ReturnType<typeof rooms>
let shared: string

/** Call a tool the way an agent does: as JSON-RPC over HTTP, through the MCP server. */
async function call(userId: string, name: string, args: Record<string, unknown> = {}) {
  const handler = createMcpHandler(() => agentServer({ db, userId, rooms: world.ask }))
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
    const handler = createMcpHandler(() => agentServer({ db, userId: 'ana', rooms: world.ask }))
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
    ])
  })

  it('creates a document from a template, lists it and works with its records', async () => {
    const id = await newTasks()
    expect((await call('ana', 'list_documents', { collection: shared })).result).toEqual([{ id, title: 'Chores', icon: '🗂️' }])

    const schema = (await call('ana', 'read_schema', { document: id })).result as unknown as { fields: { name: string }[] }
    expect(schema.fields.map((field) => field.name)).toEqual(['Task', 'Status', 'Assigned to', 'When', 'Notes'])

    const changed = await call('ana', 'change_document', {
      document: id,
      changes: [{ op: 'add_record', values: { 't-title': 'Bins', 't-assignee': 'ben', 't-notes': 'Out by **7**.' } }],
    })
    expect(changed.result).toMatchObject([{ change: 0 }])
    expect((await call('ana', 'read_records', { document: id })).result).toMatchObject([
      { values: { 't-title': 'Bins', 't-assignee': 'ben', 't-notes': 'Out by **7**.' } },
    ])

    await call('ana', 'rename_document', { document: id, title: 'Jobs' })
    expect((await call('ben', 'list_documents', { collection: shared })).result).toMatchObject([{ title: 'Jobs' }])
  })

  it('says which folder each document is filed in', async () => {
    const id = await newTasks()
    const index = world.docs.get(indexRoomOf(shared))!
    const outer = createFolder(index, 'Home')
    const inner = createFolder(index, 'Weekly', outer.id)
    moveItem(index, id, 0, inner.id)
    expect((await call('ana', 'list_documents', { collection: shared })).result).toEqual([
      { id, title: 'Chores', icon: '🗂️', folder: 'Home / Weekly' },
    ])
  })

  it('counts a new document against its creator, and lists none once their storage is used up', async () => {
    const id = await newTasks()
    expect(await db.prepare(`select "createdBy" from "document" where "room" = ?`).bind(`doc_${id}`).first()).toEqual({ createdBy: 'ana' })

    await db.prepare(`update "document" set "bytes" = ? where "room" = ?`).bind(CAPS.storageBytesPerAccount, `doc_${id}`).run()
    const refused = await call('ana', 'create_document', { collection: shared, title: 'One more' })
    expect(refused.error).toContain('no storage left')
    expect((await call('ana', 'list_documents', { collection: shared })).result).toHaveLength(1)
  })

  it('tells the agent in words why a change could not be made, and makes none of it', async () => {
    const id = await newTasks()
    const refused = await call('ana', 'change_document', {
      document: id,
      changes: [{ op: 'add_record', values: { 't-title': 'Kept?' } }, { op: 'add_record', values: { 't-assignee': 'cy' } }],
    })
    expect(refused.error).toContain('change 1 (add_record)')
    expect(refused.error).toContain('member of this collection')
    expect((await call('ana', 'read_records', { document: id })).result).toEqual([])
  })
})

describe('what an agent may reach', () => {
  it('lets a reader read and refuses every change', async () => {
    const id = await newTasks()
    expect((await call('ben', 'read_schema', { document: id })).result).toBeDefined()
    expect((await call('ben', 'read_records', { document: id })).result).toEqual([])

    const before = Y.encodeStateAsUpdate(world.docs.get(`doc_${id}`)!)
    for (const [name, args] of [
      ['change_document', { document: id, changes: [{ op: 'add_record' }] }],
      ['rename_document', { document: id, title: 'Mine' }],
      ['create_document', { collection: shared, title: 'Mine' }],
    ] as const) {
      expect((await call('ben', name, args)).error).toMatch(/can only read/)
    }
    expect(Y.encodeStateAsUpdate(world.docs.get(`doc_${id}`)!)).toEqual(before)
    expect((await call('ana', 'list_documents', { collection: shared })).result).toHaveLength(1)
  })

  it('answers someone outside the collection as if nothing were there', async () => {
    const id = await newTasks()
    expect((await call('cy', 'list_collections')).result).toMatchObject([{ name: 'Personal' }])
    expect((await call('cy', 'list_documents', { collection: shared })).error).toBe('No such collection.')
    expect((await call('cy', 'list_members', { collection: shared })).error).toBe('No such collection.')
    for (const name of ['read_schema', 'read_records']) {
      expect((await call('cy', name, { document: id })).error).toBe('No such document.')
    }
    expect((await call('cy', 'change_document', { document: id, changes: [{ op: 'add_record' }] })).error).toBe('No such document.')
    expect((await call('cy', 'read_schema', { document: 'never-made' })).error).toBe('No such document.')
    expect((await call('cy', 'read_schema', { document: '../index_x' })).error).toBe('No such document.')
  })

  it('follows a change of role at once', async () => {
    const id = await newTasks()
    await db.prepare(`update "collection_member" set "role" = 'editor' where "userId" = 'ben'`).run()
    expect((await call('ben', 'change_document', { document: id, changes: [{ op: 'add_record' }] })).result).toHaveLength(1)
    await db.prepare(`delete from "collection_member" where "userId" = 'ben'`).run()
    expect((await call('ben', 'read_records', { document: id })).error).toBe('No such document.')
  })

  it('lists the members a person field can name, without their addresses', async () => {
    expect((await call('ben', 'list_members', { collection: shared })).result).toEqual([
      { id: 'ana', name: 'ana', role: 'owner' },
      { id: 'ben', name: 'ben', role: 'reader' },
    ])
  })
})
