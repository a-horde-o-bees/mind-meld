import { describe, expect, it } from 'vitest'
import { summariseConfiguration, type ConfigurationSummary } from './configuration'

const nothing: ConfigurationSummary = { readOnly: false, search: false, groups: [], sorts: [], filters: [], opens: null, numbered: false }

describe("a block's configuration in a few lines", () => {
  it('says nothing of what is not set', () => {
    expect(summariseConfiguration(nothing)).toEqual([])
  })

  it('says each thing set on a line of its own, in the order the configuration lists them', () => {
    expect(summariseConfiguration({ readOnly: true, search: true, groups: ['Who'], sorts: ['Order'], filters: ['Active is ticked'], opens: 'Orders for one person', nestBy: 'Part of', numbered: true })).toEqual([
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
    expect(summariseConfiguration({ ...nothing, nestBy: 'Part of', children: 'Subtasks' })).toEqual(['Nest by Part of', 'Children column Subtasks'])
  })

  it('chains what is applied one within the next, and joins tests that must all pass', () => {
    expect(summariseConfiguration({ ...nothing, groups: ['Restaurant', 'Who', 'Status'], sorts: ['Name', 'Age, highest first'], filters: ['Active is ticked', 'Order contains fries'] })).toEqual([
      'Group by Restaurant, then by Who, then by Status',
      'Sort by Name, then by Age, highest first',
      'Filter where Active is ticked and Order contains fries',
    ])
  })

  it('says when groups with nothing to show keep their rows, and only of a block that groups', () => {
    const block = { readOnly: false, search: false, groups: ['Who'], sorts: [], filters: ['Active is ticked'], opens: null, numbered: false }
    expect(summariseConfiguration({ ...block, emptyGroups: true })).toEqual(['Group by Who', 'Empty groups shown', 'Filter where Active is ticked'])
    expect(summariseConfiguration({ ...block, groups: [], emptyGroups: true })).toEqual(['Filter where Active is ticked'])
  })
})
