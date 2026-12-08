import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { channelOf } from './channel'
import { OperationError } from './operations'
import { addField, addTable } from './records'

function tasks(): Y.Doc {
  const doc = new Y.Doc()
  addTable(doc, 'Tasks', 'tasks')
  addField(doc, { id: 'title', name: 'Task', kind: 'text', parent: 'tasks' })
  addField(doc, { id: 'who', name: 'Who', kind: 'person', parent: 'tasks' })
  return doc
}

describe('the channel a block reaches a document through', () => {
  it('reads and changes records as the typed layer does', () => {
    const data = channelOf(tasks())
    const [made] = data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Water plants' } }])
    data.change([{ op: 'set_values', record: made!.id, values: { title: 'Water the plants' } }])
    expect(data.read({ table: 'tasks' })).toEqual([{ id: made!.id, values: { title: 'Water the plants' } }])
    expect(data.schema().tables.map((table) => table.name)).toEqual(['Tasks'])
  })

  it('makes a list of changes whole or not at all', () => {
    const data = channelOf(tasks())
    expect(() =>
      data.change([
        { op: 'add_record', table: 'tasks', values: { title: 'Kept only if the next is' } },
        { op: 'set_values', record: 'nobody', values: { title: 'x' } },
      ]),
    ).toThrow(OperationError)
    expect(data.read({ table: 'tasks' })).toEqual([])
  })

  it('asks who is in the collection at each change, not when it was made', () => {
    const people: Record<string, string> = {}
    const data = channelOf(tasks(), () => ({ people }))
    expect(() => data.change([{ op: 'add_record', table: 'tasks', values: { who: 'u1' } }])).toThrow('member of this collection')
    people.u1 = 'Ana'
    data.change([{ op: 'add_record', table: 'tasks', values: { who: 'u1' } }])
    expect(data.read({ table: 'tasks' }).map((record) => record.values.who)).toEqual(['u1'])
  })
})

describe('watching a document through its channel', () => {
  it('is told of every change, its own and anyone else\'s, until it stops watching', () => {
    const doc = tasks()
    const data = channelOf(doc)
    let told = 0
    const stop = data.watch(() => (told += 1))
    data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Mine' } }])
    expect(told).toBe(1)
    // Someone else's change arrives as an update from their copy.
    const theirs = new Y.Doc()
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc))
    channelOf(theirs).change([{ op: 'add_record', table: 'tasks', values: { title: 'Theirs' } }])
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(doc)))
    expect(told).toBe(2)
    stop()
    data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Unheard' } }])
    expect(told).toBe(2)
  })
})

describe('the views that draw blocks', () => {
  // What a module takes from record storage, by the names it imports.
  const taken = (file: string): string[] => {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    const from = /import\s*\{([^}]*)\}\s*from '\.\.\/collab\/records'/.exec(source)
    return (from?.[1] ?? '').split(',').map((name) => name.trim().replace(/^type\s+/, '')).filter((name) => name !== '')
  }

  it('change records only through the channel: they take nothing from record storage that writes', () => {
    const names = taken('../components/RecordsView.tsx')
    // Proof the import was found, so an empty answer is not a pass.
    expect(names).toContain('listRecords')
    expect(names.filter((name) => /^(add|set|delete|remove|move|rename|count|clear|settle|flag)[A-Z]/.test(name))).toEqual([])
  })
})
