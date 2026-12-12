import { glowsOf } from '@mind-meld/document/collab/history-walk'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { createColours } from './colours'
import { standingHandle } from './standing'

describe('a copy that stands at one version', () => {
  it('hands a standing copy its highlights, and tells whoever draws them when they change', () => {
    const standing = standingHandle('records_x', new Y.Doc(), createColours())
    let told = 0
    const stop = standing.handle.highlights.subscribe(() => (told += 1))
    const glows = glowsOf([['r1', 'f1']], null, 0, 1)
    standing.show(glows)
    expect(standing.handle.highlights.glows()).toBe(glows)
    expect(told).toBe(1)
    stop()
    standing.show(new Map())
    expect(told).toBe(1)
  })

  it('hands back the same list of writers each time, so a screen reading it settles', () => {
    const { handle } = standingHandle('document_x', new Y.Doc(), createColours())
    expect(handle.highlights.writers()).toBe(handle.highlights.writers())
  })
})
