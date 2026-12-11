import { readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { changeAsking, channelOf, type Change, type Channel } from './channel'
import { NeedsAccepting, OperationError, type WhatIf } from './operations'
import { addField, addTable, setFieldOwned, setFieldTarget } from './records'
import { liftBlock } from './saved-blocks'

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

  it('refuses a delete that takes filled-in records with it, counting them, until the call accepts it', () => {
    const doc = tasks()
    addField(doc, { id: 'part', name: 'Part of', kind: 'reference', parent: 'tasks' })
    setFieldTarget(doc, 'part', 'tasks')
    setFieldOwned(doc, 'part', true)
    const data = channelOf(doc)
    const [whole] = data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Garden' } }])
    data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Water plants', part: whole!.id } }])
    let refused: unknown
    try {
      data.change([{ op: 'delete_record', record: whole!.id }])
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(NeedsAccepting)
    expect((refused as NeedsAccepting).consequences).toEqual([{ change: 0, op: 'delete_record', of: { kind: 'record', id: whole!.id, name: 'Garden' }, records: 1, belonging: 1 }])
    expect(data.read({ table: 'tasks' })).toHaveLength(2)
    data.change([{ op: 'delete_record', record: whole!.id }], { confirm: true })
    expect(data.read({ table: 'tasks' })).toEqual([])
  })

  it('changes the shape too, refusing to delete a choice records hold, counting them, until the call accepts it', () => {
    const data = channelOf(tasks())
    const [, urgent] = data.change([
      { op: 'add_field', table: 'tasks', name: 'Priority', kind: 'choice', as: 'priority' },
      { op: 'change_field', field: '@priority', name: 'Urgency', index: 0 },
      { op: 'add_choice', field: '@priority', name: 'Urgent', as: 'urgent' },
      { op: 'add_record', table: 'tasks', values: { '@priority': '@urgent' } },
    ])
    let refused: unknown
    try {
      data.change([{ op: 'delete_choice', choice: urgent!.id }])
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(NeedsAccepting)
    expect((refused as NeedsAccepting).consequences).toMatchObject([{ change: 0, op: 'delete_choice', structure: true, emptied: 1 }])
    expect(data.schema().tables[0]!.fields[0]).toMatchObject({ name: 'Urgency', choices: [{ id: urgent!.id }] })
    data.change([{ op: 'delete_choice', choice: urgent!.id }], { confirm: true })
    expect(data.schema().tables[0]!.fields[0]).toMatchObject({ name: 'Urgency', choices: [] })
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

describe('a what-if on the channel', () => {
  /** A list of tasks with one in it, and what the channel answers for a list, checked to have left the document as it was and told no watcher. */
  function oneTask() {
    const doc = tasks()
    const data = channelOf(doc)
    const [made] = data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Water plants' } }])
    const asked = (changes: Change[]): WhatIf => {
      const before = Y.encodeStateAsUpdate(doc)
      let told = 0
      const stop = data.watch(() => (told += 1))
      const answer = data.whatIf(changes)
      stop()
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
      expect(told).toBe(0)
      return answer
    }
    return { data, task: made!.id, asked }
  }
  const thrownBy = (made: () => unknown): OperationError => {
    try {
      made()
    } catch (error) {
      if (error instanceof OperationError) return error
      throw error
    }
    throw new Error('it was made')
  }

  it('answers that a list would be refused, with what the refusal of the change says', () => {
    const { data, asked } = oneTask()
    const changes: Change[] = [{ op: 'add_record', table: 'tasks' }, { op: 'set_values', record: 'nobody', values: { title: 'x' } }]
    const answer = asked(changes)
    const refused = thrownBy(() => data.change(changes))
    expect(refused).not.toBeInstanceOf(NeedsAccepting)
    expect(answer).toEqual({ would: 'refuse', message: refused.message, reason: refused.reason })
    expect(asked([])).toEqual({ would: 'refuse', message: 'give at least one change', reason: 'give at least one change' })
  })

  it('answers that a list would need accepting, with what the refusal of the change carries', () => {
    const { data, asked } = oneTask()
    const changes: Change[] = [{ op: 'delete_field', field: 'title' }]
    const answer = asked(changes)
    const refused = thrownBy(() => data.change(changes)) as NeedsAccepting
    expect(refused).toBeInstanceOf(NeedsAccepting)
    expect(answer).toEqual({ would: 'need_accepting', message: refused.message, reason: refused.reason, consequences: refused.consequences })
    expect(refused.consequences).toMatchObject([{ op: 'delete_field', emptied: 1 }])
  })

  it('answers that a list needs accepting even where it would leave every value as it found it', () => {
    const { asked } = oneTask()
    expect(asked([{ op: 'add_field', table: 'tasks', name: 'Spare', kind: 'text', as: 'spare' }, { op: 'delete_field', field: '@spare' }])).toMatchObject({ would: 'need_accepting', consequences: [{ change: 1, op: 'delete_field' }] })
  })

  it('answers that a list would change nothing where it sets what is already there', () => {
    const { data, task, asked } = oneTask()
    expect(asked([{ op: 'set_values', record: task, values: { title: 'Water plants' } }])).toEqual({ would: 'change_nothing' })
    expect(asked([{ op: 'set_values', record: task, values: { title: 'Water the plants' } }, { op: 'set_values', record: task, values: { title: 'Water plants' } }])).toEqual({ would: 'change_nothing' })
    expect(asked([{ op: 'set_values', record: task, values: { title: 'Water the plants' } }])).toMatchObject({ would: 'go_through' })
    expect(data.read({ table: 'tasks' })).toEqual([{ id: task, values: { title: 'Water plants' } }])
  })

  it('answers what a list would create, and a list it says would go through goes through', () => {
    const { data, asked } = oneTask()
    const changes: Change[] = [{ op: 'add_record', table: 'tasks', values: { title: 'Sow seeds' }, as: 'sow' }, { op: 'set_values', record: '@sow', values: { title: 'Sow the seeds' } }]
    const answer = asked(changes)
    expect(answer).toEqual({ would: 'go_through', created: [{ change: 0, as: 'sow', id: expect.any(String) }] })
    expect(data.read({ table: 'tasks' })).toHaveLength(1)
    const made = data.change(changes)
    expect(made).toEqual([{ change: 0, as: 'sow', id: expect.any(String) }])
    expect(data.read({ record: made[0]!.id })[0]!.values).toEqual({ title: 'Sow the seeds' })
  })

  it('asks who is in the collection at each what-if, as a change does', () => {
    const people: Record<string, string> = {}
    const data = channelOf(tasks(), () => ({ people }))
    expect(data.whatIf([{ op: 'add_record', table: 'tasks', values: { who: 'u1' } }])).toMatchObject({ would: 'refuse', reason: expect.stringContaining('member of this collection') })
    people.u1 = 'Ana'
    expect(data.whatIf([{ op: 'add_record', table: 'tasks', values: { who: 'u1' } }])).toMatchObject({ would: 'go_through' })
  })
})

describe('what a removal of a table or a field would lose, as the channel counts it', () => {
  function held(): Channel {
    const doc = tasks()
    const data = channelOf(doc)
    data.change([
      { op: 'add_record', table: 'tasks', values: { title: 'Water plants' } },
      { op: 'add_record', table: 'tasks', values: { title: 'Sow seeds' } },
    ])
    return data
  }
  const refusal = (data: Channel, changes: Change[]): unknown => {
    try {
      data.change(changes)
    } catch (error) {
      return error
    }
    return undefined
  }

  it('refuses to delete a table or a field that holds filled-in records, counting them, and makes neither', () => {
    const data = held()
    const table = refusal(data, [{ op: 'delete_table', table: 'tasks' }])
    expect(table).toBeInstanceOf(NeedsAccepting)
    expect((table as NeedsAccepting).consequences).toEqual([{ change: 0, op: 'delete_table', of: { kind: 'table', id: 'tasks', name: 'Tasks' }, structure: true, records: 2 }])
    const field = refusal(data, [{ op: 'delete_field', field: 'title' }])
    expect(field).toBeInstanceOf(NeedsAccepting)
    expect((field as NeedsAccepting).consequences).toEqual([{ change: 0, op: 'delete_field', of: { kind: 'field', id: 'title', name: 'Task' }, structure: true, emptied: 2 }])
    expect(data.schema().tables.map((each) => each.fields.length)).toEqual([2])
  })
})

// A kitchen: restaurants, and orders that belong to one, with a size to choose, a count of each restaurant's orders,
// and blocks that list, filter by and open what it holds.
function kitchen(): { data: Channel; ids: Record<string, string> } {
  const data = channelOf(new Y.Doc())
  const made = data.change([
    { op: 'add_table', name: 'Restaurants', as: 'places' },
    { op: 'add_table', name: 'Orders', as: 'orders' },
    { op: 'add_field', table: '@places', name: 'Name', kind: 'text', as: 'name' },
    { op: 'add_field', table: '@places', name: 'Orders so far', kind: 'calculated', as: 'count' },
    { op: 'add_field', table: '@orders', name: 'Dish', kind: 'text', as: 'dish' },
    { op: 'add_field', table: '@orders', name: 'Notes', kind: 'text', as: 'notes' },
    { op: 'add_field', table: '@orders', name: 'Empty', kind: 'text', as: 'empty' },
    { op: 'add_field', table: '@orders', name: 'Size', kind: 'choice', choices: [], as: 'size' },
    { op: 'add_choice', field: '@size', name: 'Small', as: 'small' },
    { op: 'add_choice', field: '@size', name: 'Huge', as: 'huge' },
    { op: 'add_field', table: '@orders', name: 'Restaurant', kind: 'reference', target: '@places', owned: true, as: 'at' },
    { op: 'add_field', table: '@orders', name: 'Also from', kind: 'reference', target: '@places', several: true, as: 'also' },
    { op: 'change_field', field: '@count', calc: { over: '@at' } },
    { op: 'add_record', table: '@places', values: { '@name': 'Diner' }, as: 'diner' },
    { op: 'add_record', table: '@places', values: { '@name': 'Cafe' }, as: 'cafe' },
    { op: 'add_record', table: '@places', values: { '@name': 'Bar' }, as: 'bar' },
    { op: 'add_record', table: '@orders', values: { '@dish': 'Soup', '@notes': 'seven', '@size': '@small', '@at': '@diner', '@also': ['@cafe', '@bar'] }, as: 'soup' },
    { op: 'add_record', table: '@orders', values: { '@dish': 'soup', '@notes': '8', '@at': '@diner' }, as: 'stew' },
    { op: 'add_record', table: '@orders', values: { '@at': '@cafe' }, as: 'bare' },
    { op: 'add_block', id: 'page', block: { kind: 'record', name: 'Restaurant', of: '@places' } },
    { op: 'add_block', id: 'home', block: { kind: 'stack', name: 'Home' } },
    { op: 'add_block', id: 'all', in: 'home', block: { kind: 'table', name: 'Every place', of: '@places', fields: 'all', opens: 'page' } },
    { op: 'add_block', id: 'words', in: 'home', block: { kind: 'text', name: 'Words' } },
    { op: 'add_block', id: 'small', block: { kind: 'list', name: 'Small orders', of: '@orders', fields: ['@dish'], filters: [{ field: '@size', test: 'is', value: '@small' }] } },
    { op: 'add_block', id: 'noted', block: { kind: 'table', name: 'Noted', of: '@orders', fields: ['@dish'], filters: [{ field: '@notes', test: 'filled' }] } },
  ])
  return { data, ids: Object.fromEntries(made.flatMap((each) => (each.as ? [[each.as, each.id]] : []))) }
}

const refusedBy = (data: Channel, changes: Change[]): NeedsAccepting => {
  try {
    data.change(changes)
  } catch (error) {
    if (error instanceof NeedsAccepting) return error
    throw error
  }
  throw new Error('it was made')
}

describe('what a change does beyond what it names, answered before it is made', () => {
  it('makes a record delete unasked where nothing else goes and nothing points at it', () => {
    const { data, ids } = kitchen()
    data.change([{ op: 'delete_record', record: ids.bare! }])
    expect(data.read({ table: ids.orders! }).map((record) => record.id)).not.toContain(ids.bare)
  })

  it('asks before a record delete that empties what points at it, counting it', () => {
    const { data, ids } = kitchen()
    expect(refusedBy(data, [{ op: 'delete_record', record: ids.bar! }]).consequences).toEqual([{ change: 0, op: 'delete_record', of: { kind: 'record', id: ids.bar, name: 'Bar' }, emptied: 1 }])
  })

  it('asks before deleting any part of the structure, even where nothing is lost', () => {
    const { data, ids } = kitchen()
    expect(refusedBy(data, [{ op: 'delete_field', field: ids.empty! }]).consequences).toEqual([{ change: 0, op: 'delete_field', of: { kind: 'field', id: ids.empty, name: 'Empty' }, structure: true }])
    expect(refusedBy(data, [{ op: 'delete_choice', choice: ids.huge! }]).consequences).toEqual([{ change: 0, op: 'delete_choice', of: { kind: 'choice', id: ids.huge, name: 'Huge' }, structure: true }])
    expect(refusedBy(data, [{ op: 'delete_block', block: 'words' }]).consequences).toEqual([{ change: 0, op: 'delete_block', of: { kind: 'block', id: 'words', name: 'Words' }, structure: true }])
    const [empty] = data.change([{ op: 'add_table', name: 'Spare' }])
    expect(refusedBy(data, [{ op: 'delete_table', table: empty!.id }]).consequences).toEqual([{ change: 0, op: 'delete_table', of: { kind: 'table', id: empty!.id, name: 'Spare' }, structure: true }])
    expect(data.schema().tables).toHaveLength(3)
  })

  it('counts the records holding a choice, and names the blocks filtering by it', () => {
    const { data, ids } = kitchen()
    expect(refusedBy(data, [{ op: 'delete_choice', choice: ids.small! }]).consequences).toMatchObject([{ structure: true, emptied: 1, lacking: ['Small orders'] }])
  })

  it('names the blocks and calculated fields that read a field or table that goes', () => {
    const { data, ids } = kitchen()
    expect(refusedBy(data, [{ op: 'delete_field', field: ids.notes! }]).consequences).toMatchObject([{ emptied: 2, lacking: ['Noted'] }])
    expect(refusedBy(data, [{ op: 'delete_field', field: ids.at! }]).consequences).toMatchObject([{ emptied: 3, stopped: ['Orders so far'] }])
    expect(refusedBy(data, [{ op: 'delete_table', table: ids.orders! }]).consequences).toEqual([
      { change: 0, op: 'delete_table', of: { kind: 'table', id: ids.orders, name: 'Orders' }, structure: true, records: 2, stopped: ['Orders so far'], lacking: ['Small orders', 'Noted'] },
    ])
  })

  it('names a block that has no name of its own as it was called before the change', () => {
    const { data, ids } = kitchen()
    data.change([{ op: 'add_block', block: { kind: 'list', of: ids.orders!, fields: [ids.dish!] } }])
    expect(refusedBy(data, [{ op: 'delete_table', table: ids.orders! }]).consequences).toMatchObject([{ lacking: ['Small orders', 'Noted', 'List of Orders'] }])
  })

  it('counts the blocks inside a deleted block, and names the blocks whose rows open it', () => {
    const { data } = kitchen()
    expect(refusedBy(data, [{ op: 'delete_block', block: 'home' }]).consequences).toMatchObject([{ of: { name: 'Home' }, inside: 2 }])
    expect(refusedBy(data, [{ op: 'delete_block', block: 'page' }]).consequences).toMatchObject([{ of: { name: 'Restaurant' }, openedBy: ['Every place'] }])
    expect(data.schema().blocks).toHaveLength(6)
  })

  it('counts the values a change of kind leaves unfit, and changes a kind unasked where every value fits', () => {
    const { data, ids } = kitchen()
    expect(refusedBy(data, [{ op: 'change_field', field: ids.notes!, kind: 'number' }]).consequences).toEqual([{ change: 0, op: 'change_field', of: { kind: 'field', id: ids.notes, name: 'Notes' }, unfit: 1 }])
    data.change([{ op: 'change_field', field: ids.dish!, kind: 'choice' }])
    expect(data.schema().tables[1]!.fields.find((field) => field.id === ids.dish)!.kind).toBe('choice')
  })

  it('counts the records a rule would flag: duplicates, blanks and values past a limit', () => {
    const { data, ids } = kitchen()
    expect(refusedBy(data, [{ op: 'change_field', field: ids.dish!, unique: true }]).consequences).toMatchObject([{ flagged: { unique: 2 } }])
    expect(refusedBy(data, [{ op: 'change_field', field: ids.dish!, required: true }]).consequences).toMatchObject([{ flagged: { required: 1 } }])
    expect(refusedBy(data, [{ op: 'change_field', field: ids.notes!, limits: { maxLength: 1 } }]).consequences).toMatchObject([{ flagged: { limits: 1 } }])
    // A value a change of kind leaves unfit is still stored: it is said as unfit, not as nothing in a required field.
    data.change([{ op: 'change_field', field: ids.notes!, required: true }], { confirm: true })
    expect(refusedBy(data, [{ op: 'change_field', field: ids.notes!, kind: 'number' }]).consequences).toEqual([{ change: 0, op: 'change_field', of: { kind: 'field', id: ids.notes, name: 'Notes' }, unfit: 1 }])
    // Unique where no two records share a value: nothing is flagged, so nothing is asked.
    data.change([{ op: 'change_field', field: ids.notes!, unique: true }])
    expect(data.schema().tables[1]!.fields.find((field) => field.id === ids.notes)).toMatchObject({ unique: true })
  })

  it('counts the records a reference cut back to one leaves with only their first', () => {
    const { data, ids } = kitchen()
    expect(refusedBy(data, [{ op: 'change_field', field: ids.also!, several: false }]).consequences).toMatchObject([{ trimmed: 1 }])
  })

  it('counts what a reference pointed at another table leaves empty, and the calculations it stops', () => {
    const { data, ids } = kitchen()
    expect(refusedBy(data, [{ op: 'change_field', field: ids.at!, target: ids.orders! }]).consequences).toEqual([
      { change: 0, op: 'change_field', of: { kind: 'field', id: ids.at, name: 'Restaurant' }, unpointed: 3, stopped: ['Orders so far'] },
    ])
  })

  it('asks before a placed copy is replaced, by a newer version or by the same one placed again', () => {
    const { data } = kitchen()
    const doc = new Y.Doc()
    const copyOf = channelOf(doc)
    copyOf.change([{ op: 'add_table', name: 'Restaurants', as: 't' }, { op: 'add_field', table: '@t', name: 'Name', kind: 'text' }, { op: 'add_block', id: 'b', block: { kind: 'list', name: 'Places', of: '@t', fields: 'all' } }])
    const { saved } = liftBlock(doc, 'b')
    const from = { collection: 'c', block: 'k', version: 'v1' }
    const [placed] = data.change([{ op: 'place_block', saved, from }])
    expect(refusedBy(data, [{ op: 'place_block', saved, from: { ...from, version: 'v2' }, replace: placed!.id }]).consequences).toEqual([
      { change: 0, op: 'place_block', of: { kind: 'block', id: placed!.id, name: 'Places' }, replaced: 'newer' },
    ])
    expect(refusedBy(data, [{ op: 'place_block', saved, from, replace: placed!.id }]).consequences).toMatchObject([{ replaced: 'again' }])
  })

  it('answers every consequence of a list at once, each with the place of its change, and makes none of it', () => {
    const { data, ids } = kitchen()
    const refused = refusedBy(data, [
      { op: 'delete_record', record: ids.bar! },
      { op: 'change_field', field: ids.dish!, name: 'Meal' },
      { op: 'delete_field', field: ids.empty! },
    ])
    expect(refused.consequences.map((each) => [each.change, each.op])).toEqual([
      [0, 'delete_record'],
      [2, 'delete_field'],
    ])
    expect(data.schema().tables[1]!.fields.map((field) => field.name)).toContain('Dish')
    expect(data.read({ table: ids.places! })).toHaveLength(3)
  })

  it('measures each change after the ones before it: a table deleted after its record does not count that record', () => {
    const { data, ids } = kitchen()
    // Soup is filled in and nothing goes with it or points at it, so deleting it alone is no consequence.
    const consequences = refusedBy(data, [
      { op: 'delete_record', record: ids.soup! },
      { op: 'delete_table', table: ids.orders! },
    ]).consequences
    expect(consequences).toMatchObject([{ change: 1, op: 'delete_table', records: 1 }])
  })

  it('makes the whole list when the call accepts it', () => {
    const { data, ids } = kitchen()
    data.change(
      [
        { op: 'delete_record', record: ids.bar! },
        { op: 'change_field', field: ids.notes!, kind: 'number' },
        { op: 'delete_block', block: 'home' },
      ],
      { confirm: true },
    )
    expect(data.read({ table: ids.places! })).toHaveLength(2)
    expect(data.schema().blocks.map((block) => block.id)).not.toContain('home')
    expect(data.read({ record: ids.soup! })[0]!.unfit).toEqual({ [ids.notes!]: 'seven' })
  })

  it('asks a person once, with everything an action does, and makes it only on yes', () => {
    const { data, ids } = kitchen()
    const asked: string[][] = []
    const list: Change[] = [{ op: 'delete_record', record: ids.bar! }, { op: 'delete_field', field: ids.empty! }]
    expect(changeAsking(data, list, (consequences) => asked.push(consequences.map((each) => each.op)) < 0)).toBeNull()
    expect(data.read({ table: ids.places! })).toHaveLength(3)
    expect(changeAsking(data, list, (consequences) => asked.push(consequences.map((each) => each.op)) > 0)).toEqual([])
    expect(asked).toEqual([
      ['delete_record', 'delete_field'],
      ['delete_record', 'delete_field'],
    ])
    expect(data.read({ table: ids.places! })).toHaveLength(2)
    expect(changeAsking(data, [{ op: 'change_field', field: ids.dish!, name: 'Meal' }], () => {
      throw new Error('asked about a change that does nothing beyond itself')
    })).toEqual([])
  })

  it.todo('names the blocks a change of kind leaves unable to use a field, such as a checklist ticked by a field that is no longer a checkbox')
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

// What a module takes from one of the collab modules, by the names it imports.
const taken = (file: string, from = 'records'): string[] => {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const found = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from '\\.\\./collab/${from}'`).exec(source)
  return (found?.[1] ?? '').split(',').map((name) => name.trim().replace(/^type\s+/, '')).filter((name) => name !== '')
}

// countUnfit only reads, so of the names that start with count only countBy writes.
const writes = (names: string[]) => names.filter((name) => /^(add|set|change|delete|remove|move|rename|place|replace|keep|clear|settle|flag|apply|restore)[A-Z]|^(countBy|rewire)$/.test(name))

// What a module takes from the collab modules, `at` being how it names them: the values it imports from each, by
// module, leaving out types. Anything that would take a module whole, load one as it runs, or name one in a way not
// read as an import fails the reading.
function collabIn(source: string, at = '../collab/'): Record<string, string[]> {
  if (/\bimport\s*\(|\brequire\s*\(/.test(source)) throw new Error('it loads a module as it runs')
  const quoted = `'${at.replace(/[./]/g, (char) => `\\${char}`)}`
  const found: Record<string, string[]> = {}
  let read = 0
  for (const [, clause, from] of source.matchAll(new RegExp(`\\b(?:import|export)\\s+([\\w\\s{},*$]*?)\\s*from\\s*${quoted}([^']+)'`, 'g'))) {
    read += 1
    if (/^type\s/.test(clause!)) continue
    const named = /^\{([^}]*)\}$/.exec(clause!.trim())
    if (!named) throw new Error(`it takes all of collab/${from}: ${clause}`)
    const values = named[1]!
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== '' && !/^type\s/.test(name))
      .map((name) => name.split(/\s+as\s+/)[0]!)
    if (values.length > 0) found[from!] = [...(found[from!] ?? []), ...values].sort()
  }
  // Every mention of a collab module is an import read above, so none is missed by its being written another way.
  const mentioned = source.match(new RegExp(quoted, 'g'))?.length ?? 0
  if (mentioned !== read) throw new Error(`it names a collab module ${mentioned} times and ${read} were read as imports`)
  return found
}

const collabTaken = (file: string, at?: string) => collabIn(readFileSync(new URL(file, import.meta.url), 'utf8'), at)

// Where a component reaches a Yjs document's storage itself, past any module: taking a type out of it, or listening to it.
const reachesStorage = (file: string): string[] => readFileSync(new URL(file, import.meta.url), 'utf8').match(/\.(getMap|getArray|getText|getXmlFragment|observe|observeDeep)\(|\.on\('update'|^import (?!type)[^\n]*from 'yjs'/gm) ?? []

describe('the views and panels that read a document only through the channel', () => {
  it('take nothing from the collab modules that reads or writes a document: the conflicts, the filters, a coded block\'s wiring and the view menu', () => {
    // Each takes types alone, or what works out from what was read, so it is handed a reading and nothing else.
    expect(collabTaken('../components/ConflictsPanel.tsx')).toEqual({})
    expect(collabTaken('../components/Filters.tsx')).toEqual({})
    expect(collabTaken('../components/CodedSetup.tsx')).toEqual({})
    expect(collabTaken('../components/ViewMenu.tsx')).toEqual({ outline: ['openingBlocks', 'openingName', 'openingOn'] })
    // Proof the reading finds imports, so an empty answer is not a pass: each of these four still takes types.
    for (const file of ['ConflictsPanel', 'Filters', 'CodedSetup', 'ViewMenu']) expect(readFileSync(new URL(`../components/${file}.tsx`, import.meta.url), 'utf8')).toMatch(/import type \{ Reading \} from '\.\.\/collab\/reading'/)
  })

  it('take nothing from the collab modules that reads or writes a document: the blocks editor', () => {
    expect(collabTaken('../components/BlocksEditor.tsx')).toEqual({
      // A text block's words are typed into where they are kept.
      blocks: ['blockText'],
      outline: ['KIND_NAMES', 'blocksIn', 'called', 'fitsIn', 'handedIn', 'holdersFor', 'many', 'offers', 'openingBlocks', 'openingName', 'outlineBlocks', 'opensTargets', 'recordBlockOf', 'rewiring', 'throughFields'].sort(),
      channel: ['changeAsking'],
      operations: ['OperationError'],
      // nests takes a field, not a document.
      records: ['SchemaError', 'nests'],
      'shape-diff': ['blockKey'],
    })
  })

  it('take nothing from the collab modules that reads or writes a document: saved blocks, but for the index and where a block was placed from', () => {
    expect(collabTaken('../components/SavedBlocks.tsx')).toEqual({
      channel: ['changeAsking'],
      // Saved blocks are kept in a collection's index, which is not a document and has no channel.
      hooks: ['useYValue'],
      operations: ['OperationError'],
      outline: ['fieldsFor', 'matchFields', 'matchSlots', 'unfilled'],
      records: ['SchemaError'],
      'saved-blocks': [
        // Take no document.
        'calledAs',
        'canMake',
        'exactFilling',
        'hasCode',
        'newerFor',
        // The index's own reads and writes.
        'deleteKept',
        'keepBlock',
        'keepOver',
        'listKept',
        // Where a block was placed from, and a text block's own words that saving one takes, are not carried by the channel.
        'copyOf',
        'liftBlock',
        'originOf',
      ].sort(),
    })
  })

  it('take nothing from the collab modules that reads or writes a document: the frame of the document around its blocks, and the blocks', () => {
    expect(collabTaken('../components/RecordsView.tsx')).toEqual({
      // Formatted text is typed into where it is kept: a text block's words, a record's formatted text and what either holds.
      blocks: ['blockText', 'hasShape'].sort(),
      'rich-text': ['fragmentText'],
      channel: ['changeAsking', 'channelOf'],
      // The collection's index, which is not a document, takes the icon of a starting shape.
      'collection-index': ['updateItem'],
      colours: ['paint'],
      // Who just changed what, and when the document was last edited, come with each change as it arrives, not from a read.
      highlights: ['GLOW_MS', 'showIn'],
      hooks: ['useGlows'],
      'last-edit': ['useLastEdit'],
      outline: ['blocksIn', 'openingBlocks', 'openingOn', 'recordBlockOf'],
      'read-only': ['ReadOnlyProvider', 'useReadOnly'],
      reading: ['readingOf'],
      // duplicates, holds, inTable and nests take no document. The channel does not carry the rest: formatted text where it is
      // typed, the name remembered for someone who left, and, with hasShape, whether a document nobody has given a shape
      // holds a field or a record outside any table.
      records: ['duplicates', 'holds', 'inTable', 'listRecords', 'nests', 'rememberedName', 'richText'],
      templates: ['BASIC', 'iconAfter'],
      version: ['movedAmong', 'sameValue', 'useVersion', 'withGone'],
    })
  })

  it('take nothing from the collab modules that reads or writes a document: the shape panel', () => {
    expect(collabTaken('../components/ShapePanel.tsx')).toEqual({
      channel: ['changeAsking', 'channelOf'],
      operations: ['OperationError'],
      outline: ['calculationSources'],
      // None takes a document.
      records: ['CHANGEABLE_KINDS', 'FIELD_KINDS', 'canBeUnique', 'canChangeKind'],
      'shape-diff': ['levelKey', 'tableKey'],
    })
  })

  it('take nothing from the collab modules that reads or writes a document: history', () => {
    expect(collabTaken('../components/HistoryView.tsx')).toEqual({
      channel: ['channelOf'],
      // The collection's index, which is not a document, is told the document changed.
      'collection-index': ['touchItem'],
      colours: ['createColours', 'paint'],
      docs: ['roomFor'],
      // The walk makes each version a copy of the document from the history the server sends, which is handed on to be shown and read through its own channel.
      'history-walk': ['authorsOf', 'barHeight', 'glowsOf', 'madeOn', 'openWalk'],
      operations: ['OperationError'],
      // The version copies are held read-only and carried to the views that show them.
      'read-only': ['ReadOnlyProvider', 'useReadOnlyGuard'],
      reading: ['readingOf'],
      // The channel does not carry the name remembered for someone who left.
      records: ['rememberedName'],
      standing: ['standingHandle'],
      version: ['VersionProvider'],
    })
  })

  it('reach no document past the modules: none takes a part of one or listens to it, but for the index of saved blocks', () => {
    for (const file of ['ConflictsPanel', 'Filters', 'CodedSetup', 'ViewMenu', 'BlocksEditor', 'RecordsView', 'ShapePanel', 'HistoryView']) expect(reachesStorage(`../components/${file}.tsx`)).toEqual([])
    expect(reachesStorage('../components/SavedBlocks.tsx')).toEqual(['.getMap(', '.getMap('])
  })

  it('work out what they show from what was read with modules that reach no document', () => {
    expect(readFileSync(new URL('./outline.ts', import.meta.url), 'utf8')).not.toMatch(/Y\.Doc|'yjs'/)
    expect(reachesStorage('./outline.ts')).toEqual([])
    // A field's nesting and the error a refused block throws take no document. Proof the reading finds imports, so an empty answer is not a pass.
    expect(collabTaken('./outline.ts', './')).toEqual({ records: ['SchemaError', 'nests'] })
  })

  it('cannot slip a read past the reading: a module taken whole, loaded as it runs or named another way is refused', () => {
    expect(collabIn("import { type Field, listFields } from '../collab/records'\nimport type { Reading } from '../collab/reading'")).toEqual({ records: ['listFields'] })
    expect(() => collabIn("import * as records from '../collab/records'")).toThrow('takes all of collab/records')
    expect(() => collabIn("import records from '../collab/records'")).toThrow('takes all of collab/records')
    expect(() => collabIn("import { getField } from '../collab/outline'\nconst records = await import('../collab/records')")).toThrow('loads a module as it runs')
    expect(() => collabIn("import { getField } from '../collab/outline'\nimport {\n  // the one that reads\n  listFields,\n} from '../collab/records'")).toThrow('names a collab module 2 times and 1 were read')
  })
})

describe('the history and the choice of a starting shape', () => {
  it('change a document only through the channel: history takes nothing that writes, and the starter chooser no template that does', () => {
    const history = Object.values(collabTaken('../components/HistoryView.tsx')).flat()
    const starters = taken('../components/RecordsView.tsx', 'templates')
    // Proof each import was found, so an empty answer is not a pass. History restores through the channel it opens onto the live document.
    expect(history).toContain('channelOf')
    expect(starters).toContain('BASIC')
    expect([...writes(history), ...writes(starters)]).toEqual([])
  })
})

// Every module under src apart from tests, with the names it takes from each module it imports or re-exports from, that module given by its path under src.
const SRC = new URL('../', import.meta.url)
const imports = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split('\\').join('/'))
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .flatMap((file) => {
    const source = readFileSync(new URL(file, SRC), 'utf8')
    const from = (spec: string) => (spec.startsWith('.') ? posix.join(posix.dirname(file), spec) : spec)
    const named = [...source.matchAll(/(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'([^']+)'/g)].map((found) => ({
      file,
      from: from(found[2]!),
      names: found[1]!.split(',').map((name) => name.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!).filter((name) => name !== ''),
    }))
    const whole = [...source.matchAll(/(?:import|export)\s+\*(?:\s+as\s+\w+)?\s+from\s*'([^']+)'/g)].map((found) => ({ file, from: from(found[1]!), names: ['*'] }))
    return [...named, ...whole]
  })

// The modules that take `name` from `module`, a module that takes all of it included.
const importers = (name: string, module: string): string[] =>
  [...new Set(imports.filter((each) => each.from === module && (each.names.includes(name) || each.names.includes('*'))).map((each) => each.file))].sort()

describe('filling a document directly, which is done only as it is made', () => {
  it('is reached only from making a document and from the channel: nothing else takes a fill', () => {
    // Proof the scan finds the modules that take a fill, and reads the components, so an empty answer is not a pass.
    expect(importers('applyTemplate', 'collab/templates')).toContain('collab/operations.ts')
    expect(importers('applyShape', 'collab/templates')).toContain('collab/transfer.ts')
    expect(importers('starterOf', 'collab/transfer')).toContain('components/NewDocumentMenu.tsx')

    expect(importers('applyTemplate', 'collab/templates').filter((file) => !['collab/operations.ts', 'collab/transfer.ts'].includes(file))).toEqual([])
    expect(importers('applyShape', 'collab/templates').filter((file) => file !== 'collab/transfer.ts')).toEqual([])
    expect(importers('seedCopy', 'collab/transfer')).toEqual([])
  })
})

describe('a change the channel refuses', () => {
  it('says which change of the list it was, and carries the reason alone for a person', () => {
    const data = channelOf(tasks())
    let refused: unknown
    try {
      data.change([{ op: 'add_record', table: 'tasks' }, { op: 'change_block', block: 'nowhere', set: { name: 'x' } }])
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(OperationError)
    expect((refused as OperationError).message).toBe('change 1 (change_block): no block nowhere')
    expect((refused as OperationError).reason).toBe('no block nowhere')
  })

  it('carries the reason alone on a refused removal too', () => {
    const doc = tasks()
    const data = channelOf(doc)
    const [made] = data.change([{ op: 'add_record', table: 'tasks', values: { title: 'Kept' } }])
    let refused: unknown
    try {
      data.change([{ op: 'delete_field', field: 'title' }])
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(NeedsAccepting)
    expect((refused as NeedsAccepting).message).toBe('nothing was changed, because these changes do more than they name. change 0 (delete_field), deleting the field “Task”: 1 value emptied in records that stay. Repeat the call with "confirm": true to make them all')
    expect((refused as NeedsAccepting).reason).toBe('deleting the field “Task”: 1 value emptied in records that stay')
    expect(data.read({ record: made!.id })[0]!.values.title).toBe('Kept')
  })
})
