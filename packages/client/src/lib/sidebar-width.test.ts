import { describe, expect, it } from 'vitest'
import { clampSidebarWidth, SIDEBAR_DEFAULT } from './sidebar-width'

describe('clampSidebarWidth', () => {
  it('keeps a width inside the limits', () => {
    expect(clampSidebarWidth(320.4, 1400)).toBe(320)
  })

  it('stops at the narrowest and widest allowed', () => {
    expect(clampSidebarWidth(40, 1400)).toBe(200)
    expect(clampSidebarWidth(900, 1400)).toBe(520)
  })

  it('never takes more than half a small window', () => {
    expect(clampSidebarWidth(500, 900)).toBe(450)
    expect(clampSidebarWidth(500, 300)).toBe(200)
  })

  it('falls back to the default for a value that is not a number', () => {
    expect(clampSidebarWidth(Number.NaN, 1400)).toBe(SIDEBAR_DEFAULT)
  })
})
