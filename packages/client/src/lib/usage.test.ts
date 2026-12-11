import { describe, expect, it } from 'vitest'
import { formatBytes, formatCount } from './usage'

describe('a stored size', () => {
  it('reads as nothing only when nothing is stored', () => {
    expect(formatBytes(0, 'en')).toBe('0 KB')
    expect(formatBytes(1, 'en')).toBe('1 KB')
    expect(formatBytes(1536, 'en')).toBe('2 KB')
  })

  it('is in KB below a megabyte and MB from one', () => {
    expect(formatBytes(1023 * 1024, 'en')).toBe('1,023 KB')
    expect(formatBytes(1024 * 1024 - 1, 'en')).toBe('1 MB')
    expect(formatBytes(1024 * 1024, 'en')).toBe('1 MB')
  })

  it('keeps a tenth of a megabyte below ten and whole ones above', () => {
    expect(formatBytes(2.56 * 1024 * 1024, 'en')).toBe('2.5 MB')
    expect(formatBytes(12.9 * 1024 * 1024, 'en')).toBe('12 MB')
  })

  it('reads as the limit only once it is reached', () => {
    expect(formatBytes(100 * 1024 * 1024 - 1, 'en')).toBe('99 MB')
    expect(formatBytes(100 * 1024 * 1024, 'en')).toBe('100 MB')
  })
})

describe('a count', () => {
  it('groups its thousands', () => {
    expect(formatCount(40, 'en')).toBe('40')
    expect(formatCount(1000, 'en')).toBe('1,000')
  })
})
