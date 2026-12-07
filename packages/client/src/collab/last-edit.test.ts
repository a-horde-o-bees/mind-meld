import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { watchEdits } from './last-edit'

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
