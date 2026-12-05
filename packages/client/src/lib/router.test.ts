import { describe, expect, it } from 'vitest'
import { buildHash, parseHash } from './router'

describe('parseHash', () => {
  it('reads an item route', () => {
    expect(parseHash('#/c1/note/abc123')).toEqual({
      collectionId: 'c1',
      type: 'note',
      id: 'abc123',
      taskId: null,
    })
  })

  it('reads an open task', () => {
    expect(parseHash('#/c1/tasks/list1?task=t9')).toEqual({
      collectionId: 'c1',
      type: 'tasks',
      id: 'list1',
      taskId: 't9',
    })
  })

  it('treats the root, unknown types and links without a collection as no route', () => {
    const empty = { collectionId: null, type: null, id: null, taskId: null }
    expect(parseHash('')).toEqual(empty)
    expect(parseHash('#/')).toEqual(empty)
    expect(parseHash('#/c1/wat/abc')).toEqual(empty)
    expect(parseHash('#/c1/note')).toEqual(empty)
    expect(parseHash('#/note/abc123')).toEqual(empty)
  })

  it('decodes escaped ids', () => {
    expect(parseHash('#/c1/table/a%2Fb').id).toBe('a/b')
  })
})

describe('buildHash', () => {
  it('round-trips through parseHash', () => {
    const route = { collectionId: 'c 1', type: 'tasks', id: 'list 1', taskId: 't9' } as const
    expect(parseHash(buildHash(route))).toEqual(route)
  })

  it('falls back to the root when incomplete', () => {
    expect(buildHash({})).toBe('#/')
    expect(buildHash({ type: 'note', id: 'abc123' })).toBe('#/')
    expect(buildHash({ collectionId: 'c1', type: 'note' })).toBe('#/')
  })
})
