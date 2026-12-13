import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { NeedsAccepting, OperationError } from '@mind-meld/core/collab/operations'
import { MIXED, OFFLINE, type OnlineChange } from '@mind-meld/core/collab/online'
import { readFolders } from '@mind-meld/core/collab/contents'
import { contentsOf } from './contents'
import { onlineOf, refusalSaid, serverOnline } from './online'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Every request the app sends, as path, method and body, answered by `answer`. */
function server(answer: () => Response | Promise<Response>) {
  const sent: { path: string; method: string; body?: unknown }[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    sent.push({ path, method: init.method ?? 'GET', ...(init.body ? { body: JSON.parse(init.body as string) as unknown } : {}) })
    return answer()
  })
  return sent
}

const refusal = async (made: Promise<unknown>) => {
  const err = await made.then(() => null, (thrown: unknown) => thrown)
  if (!(err instanceof OperationError)) throw new Error(`expected a refusal, got ${String(err)}`)
  return err
}

describe("a collection's online side, from this device", () => {
  it('sends a list of changes in one request to the collection, and answers what each did', async () => {
    const sent = server(() => Response.json({ done: [{ change: 0, op: 'rename_collection' }] }))
    expect(await onlineOf('c 1').change([{ op: 'rename_collection', name: 'Home', was: 'House' }])).toEqual([{ change: 0, op: 'rename_collection' }])
    await onlineOf('c 1').change([{ op: 'delete_collection' }], { confirm: true })
    await onlineOf('c 1').read({ of: 'history_sizes', document: 'd1' })
    expect(sent).toEqual([
      { path: '/api/collections/c%201/changes', method: 'POST', body: { changes: [{ op: 'rename_collection', name: 'Home', was: 'House' }] } },
      { path: '/api/collections/c%201/changes', method: 'POST', body: { changes: [{ op: 'delete_collection' }], confirm: true } },
      { path: '/api/collections/c%201/reads?of=history_sizes&document=d1', method: 'GET' },
    ])
  })

  it('is refused with no connection, in words that say one is needed, and nothing on the device changes', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch')
    })
    const list = new Y.Doc()
    const channel = contentsOf(list, { id: 'c1' })
    const before = Y.encodeStateAsUpdate(list)
    const err = await refusal(channel.change([{ op: 'rename_collection', name: 'Home', was: 'House' }] as OnlineChange[]))
    expect([err.message, err.reason]).toEqual([OFFLINE, OFFLINE])
    expect(OFFLINE).toBe('The server could not be reached. Try again when you are online.')
    expect(await refusal(serverOnline.collections())).toMatchObject({ reason: OFFLINE })
    expect(Y.encodeStateAsUpdate(list)).toEqual(before)
  })

  it('refuses a list that mixes in a change to the contents, sending nothing and changing nothing', async () => {
    const sent = server(() => Response.json({ done: [] }))
    const list = new Y.Doc()
    const mixed = [{ op: 'add_folder', title: 'Bills' }, { op: 'invite', email: 'ben@example.com', role: 'reader' }] as unknown as OnlineChange[]
    expect((await refusal(contentsOf(list, { id: 'c1' }).change(mixed))).reason).toBe(MIXED)
    expect(sent).toEqual([])
    expect(readFolders(list)).toEqual([])
  })

  it('says a refusal in the server’s words, and passes on what is to be accepted for the app to ask', async () => {
    server(() => Response.json({ error: 'Only an editor can do that.' }, { status: 403 }))
    const refused = await refusal(onlineOf('c1').change([{ op: 'rename_collection', name: 'Home', was: 'House' }]))
    expect(refusalSaid(refused)).toBe('Only an editor can do that.')

    const consequences = [{ change: 0, op: 'remove_member', of: { kind: 'collection', id: 'c1', name: 'Household' }, documents: 2 }]
    server(() => Response.json({ error: 'held', consequences }, { status: 409 }))
    const held = await refusal(onlineOf('c1').change([{ op: 'remove_member', member: 'u1' }]))
    expect(held).toBeInstanceOf(NeedsAccepting)
    expect(refusalSaid(held)).toBe('You are the last editor. Leaving deletes this collection and its documents for all its members. Make another member an editor first, or leave and delete it.')
  })
})
