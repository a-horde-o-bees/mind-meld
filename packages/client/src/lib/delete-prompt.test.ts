import { describe, expect, it } from 'vitest'
import type { Consequence } from '../collab/consequences'
import { choicePrompt, consequenceSaid, deletePrompt, fieldPrompt, question, tablePrompt, trimPrompt, type Loss } from './delete-prompt'

const loss = (part: Partial<Loss>): Loss => ({ records: 0, belonging: 0, values: 0, stopped: [], ...part })

describe('deletePrompt', () => {
  it('asks nothing when nothing anyone filled in goes with the record', () => {
    expect(deletePrompt('Thai Palace', loss({}))).toBeNull()
  })

  it('counts every filled-in record that goes with it, at any depth', () => {
    expect(deletePrompt('Thai Palace', loss({ records: 1, belonging: 1 }))).toBe('Delete “Thai Palace”? 1 filled-in record that belongs to it, counted at every depth, is deleted too.')
    expect(deletePrompt('Thai Palace', loss({ records: 12, belonging: 12 }))).toBe('Delete “Thai Palace”? 12 filled-in records that belong to it, counted at every depth, are deleted too.')
  })

  it('counts the values that pointed at what goes', () => {
    expect(deletePrompt('Ada', loss({ values: 1 }))).toBe('Delete “Ada”? 1 value in other records points at what is deleted and is emptied.')
    expect(deletePrompt('Ada', loss({ records: 2, belonging: 2, values: 3 }))).toBe(
      'Delete “Ada”? 2 filled-in records that belong to it, counted at every depth, are deleted too. 3 values in other records point at what is deleted and are emptied.',
    )
  })
})

describe('tablePrompt', () => {
  it('says so when nothing anyone filled in is lost', () => {
    expect(tablePrompt('Orders', loss({}))).toBe('Delete the table “Orders” and its fields? Nothing anyone filled in is lost.')
  })

  it('counts the records of the table and of the tables that belong to it', () => {
    expect(tablePrompt('Orders', loss({ records: 1 }))).toBe('Delete the table “Orders” and its fields? 1 filled-in record is deleted.')
    expect(tablePrompt('Restaurants', loss({ records: 26, belonging: 6, values: 4, stopped: ['Spent'] }))).toBe(
      'Delete the table “Restaurants” and its fields? 26 filled-in records are deleted, 6 of them in other tables, belonging to its records. 4 values in other records point at what is deleted and are emptied. The calculated field “Spent” reads from it and stops working.',
    )
  })
})

describe('fieldPrompt', () => {
  it('counts the records the field is filled in on', () => {
    expect(fieldPrompt('Notes', loss({}))).toBe('Delete the field “Notes”? No record has anything in it.')
    expect(fieldPrompt('Notes', loss({ values: 1 }))).toBe('Delete the field “Notes”? It is filled in on 1 record.')
    expect(fieldPrompt('Notes', loss({ values: 5 }))).toBe('Delete the field “Notes”? It is filled in on 5 records.')
  })

  it('names the calculated fields that read from it', () => {
    expect(fieldPrompt('Price', loss({ values: 2, stopped: ['Spent', ''] }))).toBe(
      'Delete the field “Price”? It is filled in on 2 records. The calculated fields “Spent”, “Untitled” read from it and stop working.',
    )
  })
})

describe('choicePrompt', () => {
  it('asks nothing when no record holds the choice', () => {
    expect(choicePrompt('Done', loss({}))).toBeNull()
  })

  it('counts the records that hold it', () => {
    expect(choicePrompt('Done', loss({ values: 1 }))).toBe('Delete the choice “Done”? 1 record holds it and is left without one.')
    expect(choicePrompt('Done', loss({ values: 7 }))).toBe('Delete the choice “Done”? 7 records hold it and are left without one.')
  })
})

describe('trimPrompt', () => {
  it('asks nothing when no record points at more than one', () => {
    expect(trimPrompt('Assigned to', loss({}))).toBeNull()
  })

  it('says how many records lose links, and which each keeps', () => {
    expect(trimPrompt('Assigned to', loss({ values: 1 }))).toBe('1 record points at more than one through “Assigned to”. Each keeps the first and loses the rest. Make it hold one record?')
    expect(trimPrompt('Assigned to', loss({ values: 4 }))).toBe('4 records point at more than one through “Assigned to”. Each keeps the first and loses the rest. Make it hold one record?')
  })
})

const said = (op: string, kind: Consequence['of']['kind'], name: string, part: Partial<Consequence> = {}): Consequence => ({ change: 0, op, of: { kind, id: 'x', name }, ...part })

describe('consequenceSaid, a line for an agent', () => {
  it('says a structure delete that loses nothing is still a delete', () => {
    expect(consequenceSaid(said('delete_block', 'block', 'Board', { structure: true }))).toBe('deleting the block “Board”: nothing anyone filled in is lost')
  })

  it('lists each consequence with its count', () => {
    expect(consequenceSaid(said('delete_table', 'table', 'Places', { structure: true, records: 12, belonging: 2, emptied: 3, stopped: ['Spent', ''], lacking: ['Table of Places'] }))).toBe(
      'deleting the table “Places”: 12 filled-in records deleted, 2 of them in other tables; 3 values emptied in records that stay; calculated fields that stop working: Spent, Untitled; blocks left lacking it: Table of Places',
    )
    expect(consequenceSaid(said('change_field', 'field', 'Code', { unfit: 1, flagged: { unique: 2, required: 1, limits: 3 } }))).toBe(
      'changing the field “Code”: 1 value no longer fitting its kind, kept and flagged; 1 record flagged for having nothing in it; 2 records flagged for sharing a value with another; 3 values flagged for breaking its limits',
    )
    expect(consequenceSaid(said('place_block', 'block', 'Board', { replaced: 'newer' }))).toBe('replacing the copy “Board” with the newer version of its saved block: what was changed in the copy since it was placed is lost')
  })
})

describe('question, what a person is asked', () => {
  it('keeps the wording of each delete it already asked about', () => {
    expect(question([said('delete_record', 'record', 'Thai Palace', { records: 1, belonging: 1 })])).toBe(deletePrompt('Thai Palace', loss({ records: 1, belonging: 1 })))
    expect(question([said('delete_field', 'field', 'Notes', { structure: true, emptied: 5 })])).toBe('Delete the field “Notes”? It is filled in on 5 records.')
    expect(question([said('change_field', 'field', 'Assigned to', { trimmed: 4 })])).toBe(trimPrompt('Assigned to', loss({ values: 4 })))
    expect(question([said('place_block', 'block', 'Board', { replaced: 'newer' })])).toBe('Replace this block with the newer version? What was changed in this copy since it was placed is lost. The records stay.')
  })

  it('asks about a choice no record holds, and a block, with what opens it', () => {
    expect(question([said('delete_choice', 'choice', 'Done', { structure: true })])).toBe('Delete the choice “Done”? No record holds it.')
    expect(question([said('delete_block', 'block', 'Places', { structure: true, inside: 2, openedBy: ['List of Places'] })])).toBe(
      'Delete the block “Places” and the 2 blocks inside it? The records stay. The rows of “List of Places” open it, and open nothing once it is deleted.',
    )
  })

  it('says which blocks a deleted field leaves lacking', () => {
    expect(question([said('delete_field', 'field', 'Status', { structure: true, lacking: ['Open tasks', 'Board'] })])).toBe(
      'Delete the field “Status”? No record has anything in it. The blocks “Open tasks”, “Board” use it and are left lacking it.',
    )
  })

  it('says what a change to a field does to the values already in it', () => {
    expect(question([said('change_field', 'field', 'Price', { unfit: 2 })])).toBe('Change the field “Price”? 2 values do not fit its new type. They are kept, and flagged in the table until someone enters a value that fits or discards them.')
    expect(question([said('change_field', 'field', 'Code', { flagged: { unique: 2 } })])).toBe('Change the field “Code”? 2 records share a value with another and are flagged.')
    expect(question([said('change_field', 'field', 'Code', { flagged: { required: 1, limits: 3 } })])).toBe('Change the field “Code”? 1 record has nothing in it and is flagged. 3 values break its limits and are flagged.')
    expect(question([said('change_field', 'field', 'Place', { unpointed: 1 })])).toBe('Change the field “Place”? 1 record points at a record of the table it pointed at before, and is left empty.')
  })

  it('asks once for everything an action does', () => {
    expect(question([said('delete_record', 'record', 'Ada', { emptied: 1 }), said('delete_record', 'record', 'Bo', { emptied: 2 })])).toBe(
      'Delete “Ada”? 1 value in other records points at what is deleted and is emptied. Delete “Bo”? 2 values in other records point at what is deleted and are emptied.',
    )
  })
})
