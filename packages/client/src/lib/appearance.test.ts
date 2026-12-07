import { describe, expect, it } from 'vitest'
import { applyAppearance, parseAppearance } from './appearance'

describe('how the app looks to an account', () => {
  it('reads a marking it knows and refuses anything else', () => {
    expect(parseAppearance({ diffMark: 'blue' })).toEqual({ diffMark: 'blue' })
    expect(parseAppearance({ diffMark: 'mauve' })).toBeNull()
    expect(parseAppearance(null)).toBeNull()
    expect(parseAppearance('green')).toBeNull()
  })

  it('tells the page which marking to draw', () => {
    const page = { dataset: {} as Record<string, string> } as unknown as HTMLElement
    applyAppearance({ diffMark: 'green' }, page)
    expect(page.dataset.diff).toBe('green')
  })
})
