import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { changeAsking, channelOf, type Change, type Channel } from './channel'
import { NeedsAccepting, OperationError, type WhatIf } from './operations'
import { addField, addTable, setFieldOwned, setFieldTarget } from './records'
import { liftBlock } from './custom-blocks'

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
    expect(data.structure().tables.map((table) => table.name)).toEqual(['Tasks'])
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

  it('changes the structure too, refusing to delete a choice records hold, counting them, until the call accepts it', () => {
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
    expect(data.structure().tables[0]!.fields[0]).toMatchObject({ name: 'Urgency', choices: [{ id: urgent!.id }] })
    data.change([{ op: 'delete_choice', choice: urgent!.id }], { confirm: true })
    expect(data.structure().tables[0]!.fields[0]).toMatchObject({ name: 'Urgency', choices: [] })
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
    expect(data.structure().tables.map((each) => each.fields.length)).toEqual([2])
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
    expect(data.structure().tables).toHaveLength(3)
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
    expect(data.structure().blocks).toHaveLength(6)
  })

  it('counts the values a change of kind leaves unfit, and changes a kind unasked where every value fits', () => {
    const { data, ids } = kitchen()
    expect(refusedBy(data, [{ op: 'change_field', field: ids.notes!, kind: 'number' }]).consequences).toEqual([{ change: 0, op: 'change_field', of: { kind: 'field', id: ids.notes, name: 'Notes' }, unfit: 1 }])
    data.change([{ op: 'change_field', field: ids.dish!, kind: 'choice' }])
    expect(data.structure().tables[1]!.fields.find((field) => field.id === ids.dish)!.kind).toBe('choice')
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
    expect(data.structure().tables[1]!.fields.find((field) => field.id === ids.notes)).toMatchObject({ unique: true })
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
    const { customBlock } = liftBlock(doc, 'b')
    const from = { collection: 'c', block: 'k', version: 'v1' }
    const [placed] = data.change([{ op: 'place_block', custom_block: customBlock, from }])
    expect(refusedBy(data, [{ op: 'place_block', custom_block: customBlock, from: { ...from, version: 'v2' }, replace: placed!.id }]).consequences).toEqual([
      { change: 0, op: 'place_block', of: { kind: 'block', id: placed!.id, name: 'Places' }, replaced: 'newer' },
    ])
    expect(refusedBy(data, [{ op: 'place_block', custom_block: customBlock, from, replace: placed!.id }]).consequences).toMatchObject([{ replaced: 'again' }])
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
    expect(data.structure().tables[1]!.fields.map((field) => field.name)).toContain('Dish')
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
    expect(data.structure().blocks.map((block) => block.id)).not.toContain('home')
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
