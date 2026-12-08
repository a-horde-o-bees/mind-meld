import { describe, expect, it } from 'vitest'
import { summarisePage, type PageSummary } from './properties'

const nothing: PageSummary = { readOnly: false, search: false, groups: [], sorts: [], filters: [], opens: null, numbered: false }

describe("a page's properties in a few lines", () => {
  it('says nothing of what is not set', () => {
    expect(summarisePage(nothing)).toEqual([])
  })

  it('says each thing set on a line of its own, in the order the properties are listed', () => {
    expect(summarisePage({ readOnly: true, search: true, groups: ['Who'], sorts: ['Order'], filters: ['Active is ticked'], opens: 'Orders for one person', nestBy: 'Part of', numbered: true })).toEqual([
      'Read only',
      'Search box',
      'Group by Who',
      'Sort by Order',
      'Filter where Active is ticked',
      'Row opens Orders for one person',
      'Nest by Part of',
      'Numbered',
    ])
  })

  it('names the column that leads to what is under each row', () => {
    expect(summarisePage({ ...nothing, nestBy: 'Part of', children: 'Subtasks' })).toEqual(['Nest by Part of', 'Children column Subtasks'])
  })

  it('chains what is applied one within the next, and joins tests that must all pass', () => {
    expect(summarisePage({ ...nothing, groups: ['Restaurant', 'Who', 'Status'], sorts: ['Name', 'Age, highest first'], filters: ['Active is ticked', 'Order contains fries'] })).toEqual([
      'Group by Restaurant, then by Who, then by Status',
      'Sort by Name, then by Age, highest first',
      'Filter where Active is ticked and Order contains fries',
    ])
  })

  it('says when groups with nothing to show keep their rows, and only of a page that groups', () => {
    const page = { readOnly: false, search: false, groups: ['Who'], sorts: [], filters: ['Active is ticked'], opens: null, numbered: false }
    expect(summarisePage({ ...page, emptyGroups: true })).toEqual(['Group by Who', 'Empty groups shown', 'Filter where Active is ticked'])
    expect(summarisePage({ ...page, groups: [], emptyGroups: true })).toEqual(['Filter where Active is ticked'])
  })
})
