import { describe, expect, it } from 'vitest'
import { GLOW_MS } from '../collab/highlights'
import { changedRange, nextGlows } from './editor-glow'
import { schema } from '@mind-meld/document/collab/editor-schema'

const text = (...paragraphs: string[]) =>
  schema.node('doc', null, paragraphs.map((each) => schema.node('paragraph', null, each ? [schema.text(each)] : [])))

const ADA = 7

describe('finding what a change to a text touched', () => {
  it('finds text typed into a paragraph', () => {
    expect(changedRange(text('hello world'), text('hello brave world'))).toEqual({ from: 7, was: 7, to: 13 })
  })

  it('finds an empty stretch where text was taken out', () => {
    expect(changedRange(text('hello brave world'), text('hello world'))).toEqual({ from: 7, was: 13, to: 7 })
  })

  it('finds only the added letters when they repeat what is beside them', () => {
    const change = changedRange(text('aa'), text('aaaa'))!
    expect(change.to - change.from).toBe(2)
    expect(change.was).toBe(change.from)
  })

  it('finds nothing between two texts that are the same', () => {
    expect(changedRange(text('same'), text('same'))).toBeNull()
  })
})

describe('keeping highlights through later changes', () => {
  const earlier = [{ from: 10, to: 14, client: ADA, writer: 'u-ada', at: 1000 }]

  it('moves a highlight along when text arrives ahead of it, and adds the new one', () => {
    expect(nextGlows(earlier, { from: 2, was: 2, to: 5 }, 2000, { client: 9, writer: null })).toEqual([
      { from: 13, to: 17, client: ADA, writer: 'u-ada', at: 1000 },
      { from: 2, to: 5, client: 9, writer: null, at: 2000 },
    ])
  })

  it('moves a highlight without adding one for a change nobody else made', () => {
    expect(nextGlows(earlier, { from: 2, was: 4, to: 2 }, 2000)).toEqual([{ from: 8, to: 12, client: ADA, writer: 'u-ada', at: 1000 }])
  })

  it('drops a highlight once it has faded', () => {
    expect(nextGlows(earlier, null, 1000 + GLOW_MS)).toEqual([])
  })
})
