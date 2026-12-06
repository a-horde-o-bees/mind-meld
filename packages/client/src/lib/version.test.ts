import { describe, expect, it } from 'vitest'
import { versionLabel } from './version'

describe('versionLabel', () => {
  it('appends the first seven characters of the commit', () => {
    expect(versionLabel('0.1.0', '21f6ba704aad9eb4900d48b88d5b8c98c32ab95e')).toBe('0.1.0+21f6ba7')
  })

  it('is the version alone when the build names no commit', () => {
    expect(versionLabel('0.1.0', null)).toBe('0.1.0')
    expect(versionLabel('0.1.0', undefined)).toBe('0.1.0')
    expect(versionLabel('0.1.0', ' \n')).toBe('0.1.0')
  })
})
