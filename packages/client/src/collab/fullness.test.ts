import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { DOCUMENT_FULL, DOCUMENT_LIMIT, sizeOf } from '@mind-meld/document/collab/fullness'
import { createSavingState, Refused } from '../lib/saving'
import { removedBy, watchRoom } from './fullness'

const COLLECTION_FULL = 'Household stores all it may: 100 MB.'
const said = (saving: object) => `saving:${JSON.stringify(saving)}`
const settled = () => Promise.resolve()

/** A document opened as a device opens one, holding `share` of its limit, watched. */
function opened(share = 0) {
  const doc = new Y.Doc()
  const size = sizeOf(doc)
  const saving = createSavingState()
  const watch = watchRoom(doc, saving, 'c1')
  if (share > 0) doc.getText('body').insert(0, 'x'.repeat(Math.round(DOCUMENT_LIMIT * share)))
  const measures = vi.spyOn(size, 'fullness')
  return { doc, size, saving, watch, measures, body: doc.getText('body') }
}

describe('watching how much room a document has', () => {
  it('reads plenty below the warning without ever encoding the document', async () => {
    const { watch, measures, body } = opened(0.5)
    for (let key = 0; key < 200; key += 1) body.insert(0, 'a')
    await settled()
    expect(watch.current()).toEqual({ kind: 'room' })
    expect(measures).not.toHaveBeenCalled()
  })

  it('reads how full it is from the warning, and typing past it encodes it again only once it may have moved a percent', async () => {
    const { watch, measures, body } = opened(0.85)
    await settled()
    expect(watch.current()).toMatchObject({ kind: 'filling' })
    measures.mockClear()
    for (let key = 0; key < 300; key += 1) {
      body.insert(0, 'a')
      await settled()
    }
    expect(measures).not.toHaveBeenCalled()
  })

  it('reads full at its limit, and has room again once enough is removed, whoever removed it', async () => {
    const { watch, body } = opened(1)
    await settled()
    expect(watch.current()).toMatchObject({ kind: 'document-full' })
    body.delete(0, Math.round(DOCUMENT_LIMIT * 0.5))
    await settled()
    expect(watch.current()).toEqual({ kind: 'room' })
  })

  it('notices a small removal that takes it back under its limit', async () => {
    const { watch, body, size } = opened(0)
    body.insert(0, 'x'.repeat(DOCUMENT_LIMIT - 200))
    await settled()
    while (size.exact() < DOCUMENT_LIMIT) body.insert(0, 'y'.repeat(16))
    await settled()
    expect(watch.current()).toMatchObject({ kind: 'document-full' })
    body.delete(0, 64)
    await settled()
    expect(watch.current()).toMatchObject({ kind: 'filling' })
  })

  it('reads its collection full from what the room last said, still with no connection, and its own fullness first', async () => {
    const { watch, saving, body } = opened(0.5)
    saving.hear(said({ taking: false, reason: 'collection', message: COLLECTION_FULL }))
    await settled()
    expect(watch.current()).toEqual({ kind: 'collection-full', message: COLLECTION_FULL })
    saving.forget()
    body.insert(0, 'x'.repeat(Math.round(DOCUMENT_LIMIT * 0.6)))
    await settled()
    expect(watch.current()).toMatchObject({ kind: 'document-full' })
    saving.hear(said({ taking: true }))
    body.delete(0, Math.round(DOCUMENT_LIMIT * 0.6))
    await settled()
    expect(watch.current()).toEqual({ kind: 'room' })
  })

  it('tells of each change to its room, once for every change of a moment', async () => {
    const { watch, body } = opened(0.79)
    const told = vi.fn()
    watch.subscribe(told)
    body.insert(0, 'x'.repeat(DOCUMENT_LIMIT * 0.02))
    body.insert(0, 'x')
    await settled()
    expect(told).toHaveBeenCalledTimes(1)
  })

  it('says a refusal of typing once, until the document has had room again', async () => {
    const { watch, body } = opened(1)
    await settled()
    expect([watch.firstRefusal(), watch.firstRefusal()]).toEqual([true, false])
    body.delete(0, Math.round(DOCUMENT_LIMIT * 0.5))
    await settled()
    expect(watch.firstRefusal()).toBe(false)
    body.insert(0, 'x'.repeat(Math.round(DOCUMENT_LIMIT * 0.5)))
    await settled()
    expect(watch.firstRefusal()).toBe(true)
  })

  it('gives a refusal the way to free the collection only when its collection is why', () => {
    const { watch, saving } = opened()
    saving.hear(said({ taking: false, reason: 'collection', message: COLLECTION_FULL }))
    expect(watch.refusal(COLLECTION_FULL)).toEqual(new Refused(COLLECTION_FULL, 'c1'))
    expect(watch.refusal(DOCUMENT_FULL)).toEqual(new Refused(DOCUMENT_FULL, null))
  })
})

describe('what a removal took out', () => {
  it('counts what was there before it, and nothing written and removed in the same change', () => {
    const doc = new Y.Doc()
    doc.getText('body').insert(0, 'hello world')
    doc.getMap('values').set('name', 'Ada Lovelace')
    let removed = 0
    doc.on('afterTransaction', (transaction: Y.Transaction) => (removed += removedBy(transaction)))
    doc.getText('body').delete(0, 6)
    expect(removed).toBe(6)
    doc.getMap('values').delete('name')
    expect(removed).toBe(6 + 'Ada Lovelace'.length + 'name'.length)
    removed = 0
    doc.transact(() => {
      doc.getText('body').insert(0, 'fleeting')
      doc.getText('body').delete(0, 8)
    })
    expect(removed).toBe(0)
  })
})
