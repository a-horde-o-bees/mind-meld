import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { valueOfEntry } from '@mind-meld/document/collab/conflict-entries'
import { listPlaceConflicts } from '@mind-meld/document/collab/place-conflicts'
import { getField, moveRecord, renameField, setFieldRules, setValue } from '@mind-meld/document/collab/records'
import { addField, addRecord, listFields, listRecords } from '@mind-meld/document/collab/things'
import { addConflicts } from '../src/conflicts'
import { History } from '../src/history'
import type { Loss } from '../src/history-lost'
import { memoryStorage as storage } from './history-storage'

/** A room that adds as conflicts what its combining chose between, as `Room` does after each message, and the copies people hold. */
async function room() {
  const server = new Y.Doc()
  const history = new History(storage())
  await history.open(null, 0)
  const conflictsFound: Loss[] = []
  history.watch(server, (origin) => (typeof origin === 'string' ? origin : 'room'), () => 0, (found) => conflictsFound.push(...found))
  const copy = () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server))
    return doc
  }
  const send = (doc: Y.Doc, by: string) => {
    Y.applyUpdate(server, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(server)), by)
    addConflicts(server, conflictsFound.splice(0), (at) => history.writerOf(at))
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
  it('keeps both, in conflict with who set each, and neither as the record’s value', async () => {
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

  it('is settled for every user by whoever keeps one', async () => {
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

  // Yjs keeps no word of whether a value's writer had seen the field cleared, so the value stands with no conflict.
  it.todo('puts a value in conflict with its clearing')

  it('adds no conflict when the second was set after seeing the first, or when both set the same', async () => {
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

  it('adds to the conflict again when someone who never saw the settling writes over it', async () => {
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

  it('puts a field’s name and a record’s place in conflict beside the one combining kept, which stands', async () => {
    const { server, ana, ben, name, record, send, receive } = await room()
    addRecord(ana, {})
    addRecord(ana, {})
    send(ana, 'ana')
    receive(ben)
    renameField(ana, name.id, 'Title')
    renameField(ben, name.id, 'Label')
    moveRecord(ana, record.id, 1)
    moveRecord(ben, record.id, 2)
    send(ana, 'ana')
    send(ben, 'ben')
    expect([...server.getMap('conflicts').keys()].filter((key) => valueOfEntry(key) !== null)).toEqual([])
    const inConflict = listPlaceConflicts(server)
    const renamed = inConflict.find((each) => each.map === 'fields')!
    expect(renamed).toMatchObject({ id: name.id, key: 'name', standing: listFields(server)[0]!.name })
    expect([...renamed.candidates].sort((a, b) => String(a.value).localeCompare(String(b.value)))).toEqual([
      { value: 'Label', by: 'ben' },
      { value: 'Title', by: 'ana' },
    ])
    expect(inConflict.filter((each) => each.map === 'records').map((each) => each.key)).toEqual(['$order'])
  })

  it('puts a field’s configuration in conflict with neither as standing, and gives it no effect on any copy until it is written again', async () => {
    const { server, ana, ben, name, send, receive } = await room()
    setFieldRules(ana, name.id, { description: 'From Ana', required: true })
    setFieldRules(ben, name.id, { description: 'From Ben', required: false })
    send(ana, 'ana')
    send(ben, 'ben')
    const inConflict = listPlaceConflicts(server)
    expect(inConflict.map((each) => each.key).sort()).toEqual(['description', 'required'])
    for (const each of inConflict) expect(each).not.toHaveProperty('standing')
    expect([...inConflict.find((each) => each.key === 'description')!.candidates].sort((a, b) => String(a.value).localeCompare(String(b.value)))).toEqual([
      { value: 'From Ana', by: 'ana' },
      { value: 'From Ben', by: 'ben' },
    ])
    for (const doc of [server, ana, ben]) {
      receive(doc)
      expect(getField(doc, name.id)).toMatchObject({ description: '', required: false, unsettled: ['required', 'description'] })
    }
    setFieldRules(ben, name.id, { description: 'Agreed' })
    send(ben, 'ben')
    expect(listPlaceConflicts(server).map((each) => each.key)).toEqual(['required'])
    expect(getField(server, name.id)!.description).toBe('Agreed')
  })
})
