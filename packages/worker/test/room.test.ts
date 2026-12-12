import { describe, expect, it } from 'vitest'
import { createCollection, resolveRoomAccess } from '../src/collections'
import { CAPS, recordDocumentBytes } from '../src/limits'
import { AGENT_PATH, DocRoom, syncUpdate, USER_HEADERS } from '../src/room'
import { addUser, migratedDatabase } from './d1'
import { memoryStorage } from './history-storage'
import { agentAuthor, authorsMessage, COLLECTIONS_MESSAGE, copiesMessage, readClient, NEW_LEDGER, recheckDue, recheckIntervalMs } from '../src/room-ledger'

describe('what keeps a room billed', () => {
  it('sleeps between messages', () => {
    expect(DocRoom.options.hibernate).toBe(true)
  })

  it('holds no timer worth billing for between a change and its save', () => {
    expect(DocRoom.callbackOptions.debounceWait).toBeLessThanOrEqual(10)
    expect(DocRoom.callbackOptions.debounceMaxWait).toBeLessThanOrEqual(10)
  })

  it('never wakes itself on a timer', () => {
    expect(Object.hasOwn(DocRoom.prototype, 'onAlarm')).toBe(false)
  })
})

describe('re-checking open sockets when a change arrives', () => {
  const FIVE_MINUTES = 5 * 60 * 1000

  it('is due for a room that has never checked', () => {
    expect(recheckDue(NEW_LEDGER, Date.now(), {})).toBe(true)
  })

  it('waits out the interval after a check', () => {
    const ledger = { ...NEW_LEDGER, recheckedAt: 1_000_000 }
    expect(recheckDue(ledger, 1_000_000 + FIVE_MINUTES - 1, {})).toBe(false)
    expect(recheckDue(ledger, 1_000_000 + FIVE_MINUTES, {})).toBe(true)
  })

  it('takes its interval from the environment, and ignores one under a second', () => {
    expect(recheckIntervalMs({ MIND_MELD_SESSION_RECHECK_MS: '2000' })).toBe(2000)
    expect(recheckIntervalMs({ MIND_MELD_SESSION_RECHECK_MS: '10' })).toBe(FIVE_MINUTES)
    expect(recheckIntervalMs({ MIND_MELD_SESSION_RECHECK_MS: 'soon' })).toBe(FIVE_MINUTES)
  })
})

describe('telling open copies how many there are', () => {
  it('uses the message the client reads', () => {
    expect(copiesMessage(2)).toBe('copies:2')
  })
})

describe('telling open copies whose changes are whose', () => {
  it('uses the message the client reads', () => {
    expect(authorsMessage([{ client: 7, id: 'u1', name: 'Ada' }])).toBe('authors:[{"client":7,"id":"u1","name":"Ada"}]')
  })

  it('shows an agent’s change under the person it acts for', () => {
    expect(agentAuthor(9, { id: 'u1', name: 'Ada' })).toEqual({ client: 9, id: 'u1', name: 'Agent of Ada' })
    expect(agentAuthor(9, null)).toEqual({ client: 9, id: 'agent', name: 'An agent' })
    expect(agentAuthor(9, { id: 'u1', name: '' }).name).toBe('An agent')
  })

  it('reads the number a copy writes under from its address, and nothing else as one', () => {
    expect(readClient('https://example.test/parties/doc-room/a?collection=c&client=4021')).toBe(4021)
    expect(readClient('https://example.test/parties/doc-room/a?collection=c')).toBeNull()
    expect(readClient('https://example.test/parties/doc-room/a?client=me')).toBeNull()
    expect(readClient('https://example.test/parties/doc-room/a?client=1.5')).toBeNull()
  })
})

describe('telling open apps their collections changed', () => {
  it('uses the message the client reads', () => {
    expect(COLLECTIONS_MESSAGE).toBe('collections')
  })
})

describe('reading the changes out of a sync message', () => {
  const update = Uint8Array.from({ length: 200 }, (_, index) => index)
  // A length of 200 takes two bytes: the low seven bits with the high bit set, then the rest.
  const message = (...head: number[]) => Uint8Array.from([...head, 0xc8, 0x01, ...update])

  it('finds them in a change and in a reply to what the room lacks', () => {
    expect(syncUpdate(message(0, 2))).toEqual(update)
    expect(syncUpdate(message(0, 1).buffer)).toEqual(update)
  })

  it('finds none in a request, in presence or in a message cut short', () => {
    expect(syncUpdate(message(0, 0))).toBeNull()
    expect(syncUpdate(message(1, 2))).toBeNull()
    expect(syncUpdate(message(0, 2).subarray(0, 50))).toBeNull()
    expect(syncUpdate(new Uint8Array())).toBeNull()
  })
})

describe('an agent asking a room whose creator is out of storage', () => {
  /** The room of a second document, its creator's first filling all their storage when `full`. */
  async function room(full: boolean) {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    const collection = await createCollection(db, ana, 'Household')
    await resolveRoomAccess(db, ana, 'doc_first', collection.id)
    await resolveRoomAccess(db, ana, 'doc_second', collection.id)
    if (full) await recordDocumentBytes(db, 'doc_first', CAPS.storageBytesPerAccount + 1)
    const ctx = { id: { name: 'doc_second' }, storage: memoryStorage(), blockConcurrencyWhile: (run: () => unknown) => run(), getWebSockets: () => [], waitUntil: () => {} }
    const docRoom = new DocRoom(ctx as never, { DB: db } as never)
    return async (call: unknown) => {
      const response = await docRoom.fetch(new Request(`https://room.internal${AGENT_PATH}`, { method: 'POST', body: JSON.stringify(call), headers: { [USER_HEADERS.id]: ana } }))
      return { status: response.status, body: (await response.json()) as { result?: unknown; error?: string } }
    }
  }
  const changes = [{ op: 'add_table', name: 'Chores' }]

  it('answers a what-if that the list would be refused, in the words the change is refused with, and makes nothing', async () => {
    const ask = await room(true)
    const refused = await ask({ call: 'change', changes, people: {} })
    expect(refused.status).toBe(400)
    expect(await ask({ call: 'what_if', changes, people: {} })).toEqual({ status: 200, body: { result: { would: 'refuse', message: refused.body.error, reason: refused.body.error } } })
    expect((await ask({ call: 'schema' })).body.result).toMatchObject({ tables: [] })
  })

  it('answers a what-if as the typed layer does while the creator has storage left', async () => {
    const ask = await room(false)
    expect((await ask({ call: 'what_if', changes, people: {} })).body.result).toMatchObject({ would: 'go_through' })
    expect((await ask({ call: 'schema' })).body.result).toMatchObject({ tables: [] })
  })
})
