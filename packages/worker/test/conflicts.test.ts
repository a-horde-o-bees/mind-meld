import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addField, addRecord, listRecords, moveRecord, renameField, setValue } from '@mind-meld/client/src/collab/records'
import { flagCollisions } from '../src/conflicts'
import { History } from '../src/history'
import type { Found } from '../src/history-flags'
import { memoryStorage as storage } from './history-storage'

/** A room that flags what its merges chose between, as `DocRoom` does after each message, and the copies people hold. */
async function room() {
  const server = new Y.Doc()
  const history = new History(storage())
  await history.open(null, 0)
  const collided: Found[] = []
  history.watch(server, (origin) => (typeof origin === 'string' ? origin : 'room'), () => 0, (found) => collided.push(...found))
  const copy = () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server))
    return doc
  }
  const send = (doc: Y.Doc, by: string) => {
    Y.applyUpdate(server, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(server)), by)
    flagCollisions(server, collided.splice(0), (client) => history.writerOf(client))
  }
  const receive = (doc: Y.Doc) => Y.applyUpdate(doc, Y.encodeStateAsUpdate(server, Y.encodeStateVector(doc)))
  const ana = copy()
  const name = addField(ana, { name: 'Name', kind: 'text' })
  const record = addRecord(ana, { values: { [name.id]: 'first' } })
  send(ana, 'ana')
  return { server, ana, ben: copy(), name, record, send, receive }
}

const only = (doc: Y.Doc) => listRecords(doc)[0]!

describe('two people setting one value without seeing each other’s', () => {
  it('keeps both, flagged with who set each, and neither as the record’s value', async () => {
    const { server, ana, ben, name, record, send, receive } = await room()
    setValue(ana, record.id, name.id, 'from ana')
    setValue(ben, record.id, name.id, 'from ben')
    send(ana, 'ana')
    send(ben, 'ben')

    for (const doc of [server, ana, ben]) {
      receive(doc)
      expect(only(doc).values).toEqual({})
      expect([...only(doc).conflicts![name.id]!].sort((a, b) => String(a.value).localeCompare(String(b.value)))).toEqual([
        { value: 'from ana', by: 'ana' },
        { value: 'from ben', by: 'ben' },
      ])
    }
  })

  it('is settled for everyone by whoever keeps one', async () => {
    const { server, ana, ben, name, record, send, receive } = await room()
    setValue(ana, record.id, name.id, 'from ana')
    setValue(ben, record.id, name.id, 'from ben')
    send(ana, 'ana')
    send(ben, 'ben')
    receive(ana)
    setValue(ana, record.id, name.id, 'from ben')
    send(ana, 'ana')
    receive(ben)
    for (const doc of [server, ana, ben]) expect(only(doc)).toMatchObject({ values: { [name.id]: 'from ben' } })
    for (const doc of [server, ana, ben]) expect(only(doc).conflicts).toBeUndefined()
  })

  // Yjs keeps no word of whether a value's author had seen the field cleared, so the value stands unflagged.
  it.todo('flags a value against its clearing')

  it('flags nothing when the second was set after seeing the first, or when both set the same', async () => {
    const { server, ana, ben, name, record, send, receive } = await room()
    setValue(ana, record.id, name.id, 'from ana')
    send(ana, 'ana')
    receive(ben)
    setValue(ben, record.id, name.id, 'from ben')
    send(ben, 'ben')
    expect(only(server)).toMatchObject({ values: { [name.id]: 'from ben' } })

    receive(ana)
    setValue(ana, record.id, name.id, 'same')
    setValue(ben, record.id, name.id, 'same')
    send(ana, 'ana')
    send(ben, 'ben')
    expect(only(server).values).toEqual({ [name.id]: 'same' })
    expect(server.getMap('conflicts').size).toBe(0)
  })

  it('flags again when someone who never saw the settling writes over it', async () => {
    const { server, ana, ben, name, record, send, receive } = await room()
    setValue(ana, record.id, name.id, 'from ana')
    setValue(ben, record.id, name.id, 'from ben')
    send(ana, 'ana')
    receive(ana)
    setValue(ana, record.id, name.id, 'settled')
    send(ana, 'ana')
    send(ben, 'ben')
    expect(only(server).conflicts![name.id]!.map((each) => each.value).sort()).toEqual(['from ben', 'settled'])
  })

  it('leaves a field’s name and a record’s place to the history alone', async () => {
    const { server, ana, ben, name, record, send } = await room()
    const other = addRecord(ana, {})
    send(ana, 'ana')
    Y.applyUpdate(ben, Y.encodeStateAsUpdate(server))
    renameField(ana, name.id, 'Title')
    renameField(ben, name.id, 'Label')
    moveRecord(ana, record.id, 1)
    moveRecord(ben, other.id, 0)
    send(ana, 'ana')
    send(ben, 'ben')
    expect(server.getMap('conflicts').size).toBe(0)
  })
})
