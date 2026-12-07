import { describe, expect, it } from 'vitest'
import { hueAt } from '../collab/colours'
import { applyAppearance, parseAppearance } from './appearance'

describe('how the app looks to an account', () => {
  it('reads a marking it knows and refuses anything else', () => {
    expect(parseAppearance({ diffMark: 'blue', palette: 'safe' })).toEqual({ diffMark: 'blue', palette: 'safe' })
    expect(parseAppearance({ diffMark: 'mauve', palette: 'safe' })).toBeNull()
    expect(parseAppearance({ diffMark: 'blue', palette: 'neon' })).toBeNull()
    expect(parseAppearance({ diffMark: 'blue' })).toBeNull()
    expect(parseAppearance(null)).toBeNull()
    expect(parseAppearance('green')).toBeNull()
  })

  it('tells the page which marking to draw', () => {
    const page = { dataset: {} as Record<string, string> } as unknown as HTMLElement
    applyAppearance({ diffMark: 'green', palette: 'standard' }, page)
    expect(page.dataset.diff).toBe('green')
  })

  it('hands colours out from the palette the account chose', () => {
    const page = { dataset: {} } as unknown as HTMLElement
    applyAppearance({ diffMark: 'plain', palette: 'safe' }, page)
    expect(hueAt(0)).toBe(hueAt(0, 'safe'))
    applyAppearance({ diffMark: 'plain', palette: 'standard' }, page)
    expect(hueAt(0)).toBe(hueAt(0, 'standard'))
  })
})
