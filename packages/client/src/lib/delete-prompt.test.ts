import { describe, expect, it } from 'vitest'
import { choicePrompt, deletePrompt, fieldPrompt, lossSummary, tablePrompt, trimPrompt, type Loss } from './delete-prompt'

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

describe('lossSummary', () => {
  it('is nothing when nothing anyone filled in is lost', () => {
    expect(lossSummary(loss({ belonging: 2 }))).toBeNull()
  })

  it('lists each kind of loss with its count', () => {
    expect(lossSummary(loss({ records: 1 }))).toBe('1 filled-in record deleted')
    expect(lossSummary(loss({ records: 12, values: 3, stopped: ['Spent', ''] }))).toBe('12 filled-in records deleted; 3 values emptied in records that stay; calculated fields that stop working: Spent, Untitled')
  })
})
