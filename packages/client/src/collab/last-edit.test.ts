import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { askChangedAt, createLastChange, readChangedMessage, watchEdits } from './last-edit'

describe('hearing a document change', () => {
  const LIVE = Symbol('live')

  function heard() {
    const doc = new Y.Doc()
    const edits: boolean[] = []
    const stop = watchEdits(doc, (origin) => origin === LIVE, (local) => edits.push(local))
    return { doc, edits, stop }
  }

  const change = () => {
    const other = new Y.Doc()
    other.getMap('records').set('a', 1)
    return Y.encodeStateAsUpdate(other)
  }

  it('hears a change made here as local', () => {
    const { doc, edits } = heard()
    doc.getMap('records').set('a', 1)
    expect(edits).toEqual([true])
  })

  it('hears a change arriving as someone makes it, as theirs', () => {
    const { doc, edits } = heard()
    Y.applyUpdate(doc, change(), LIVE)
    expect(edits).toEqual([false])
  })

  it('does not take what the local cache or a reconnect brings in for a change made now', () => {
    const { doc, edits } = heard()
    Y.applyUpdate(doc, change(), 'cache')
    expect(edits).toEqual([])
  })

  it('stops when told to', () => {
    const { doc, edits, stop } = heard()
    stop()
    doc.getMap('records').set('a', 1)
    expect(edits).toEqual([])
  })
})

describe('when an open document last changed', () => {
  it('is what its room says as this device joins it, until a later change is seen', () => {
    const last = createLastChange()
    let heard = 0
    last.subscribe(() => heard++)
    expect(last.current()).toBe(0)
    last.hear('copies:2')
    last.hear('changed:1700000000000')
    expect(last.current()).toBe(1_700_000_000_000)
    last.saw(1_700_000_060_000)
    expect(last.current()).toBe(1_700_000_060_000)
    // A room joined again says what this device has seen already, or less.
    last.hear('changed:1700000000000')
    expect(last.current()).toBe(1_700_000_060_000)
    expect(heard).toBe(2)
  })

  it('stays unknown, never made up, while the room says it knows no change or is not heard from', () => {
    const last = createLastChange()
    last.hear('changed:null')
    last.hear('changed:nonsense')
    expect(last.current()).toBe(0)
  })

  it('reads only its own message from the room', () => {
    expect(readChangedMessage('changed:1700000000000')).toBe(1_700_000_000_000)
    expect(readChangedMessage('changed:null')).toBeNull()
    expect(readChangedMessage('copies:1')).toBeUndefined()
  })
})

describe('asking a document’s room when it last changed', () => {
  const answering = (respond: (url: string) => Response | Promise<Response>) => {
    const asked: string[] = []
    const fetcher = (async (url: string) => {
      asked.push(url)
      return respond(url)
    }) as unknown as typeof fetch
    return { asked, fetcher }
  }

  it('asks the room by its name and answers the time it gives', async () => {
    const { asked, fetcher } = answering(() => Response.json({ changedAt: 1_700_000_000_000 }))
    expect(await askChangedAt('document_a b', fetcher)).toBe(1_700_000_000_000)
    expect(asked).toEqual(['/api/rooms/document_a%20b/changed'])
  })

  it('answers null for a document with no change, a refusal, and no connection', async () => {
    expect(await askChangedAt('document_a', answering(() => Response.json({ changedAt: null })).fetcher)).toBeNull()
    expect(await askChangedAt('document_a', answering(() => Response.json({ error: 'unknown room' }, { status: 404 })).fetcher)).toBeNull()
    expect(await askChangedAt('document_a', answering(() => Promise.reject(new TypeError('Failed to fetch'))).fetcher)).toBeNull()
  })
})
