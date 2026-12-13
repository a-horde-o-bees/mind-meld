import { describe, expect, it } from 'vitest'
import { accountOf, writerName } from './writers'

describe('naming who made a change from what was recorded', () => {
  const people = { 'u-ana': 'Ana', 'u-blank': '  ' }

  it('names a person by their account name, and an account that is gone as deleted', () => {
    expect(writerName('u-ana', people)).toBe('Ana')
    expect(writerName('u-gone', people)).toBe('Deleted account')
  })

  it("names an agent after its person, or says it has none", () => {
    expect(writerName('agent:u-ana', people)).toBe('Agent of Ana')
    expect(writerName('agent:u-gone', people)).toBe('Agent of deleted account')
    expect(writerName('agent', people)).toBe('An agent')
  })

  it("names the system's own writes after it", () => {
    expect(writerName('system', people)).toBe('Mind Meld')
  })

  it('says "Unknown" where nobody can be named, never nothing', () => {
    expect(writerName('unknown', people)).toBe('Unknown')
    expect(writerName(undefined, people)).toBe('Unknown')
    expect(writerName(null, people)).toBe('Unknown')
    expect(writerName('', people)).toBe('Unknown')
  })

  it('never words a blank name as a blank', () => {
    expect(writerName('u-blank', people)).toBe('Unknown')
    expect(writerName('agent:u-blank', people)).toBe('An agent')
  })

  it('names nobody as deleted when names could not be looked up', () => {
    expect(writerName('u-gone', {}, false)).toBe('Unknown')
    expect(writerName('agent:u-gone', {}, false)).toBe('An agent')
    expect(writerName('u-ana', people, false)).toBe('Ana')
  })

  it('takes a name inherited from nothing for no account', () => {
    expect(writerName('toString', {})).toBe('Deleted account')
  })

  it('tells the account a writer is or acts for', () => {
    expect(accountOf('u-ana')).toBe('u-ana')
    expect(accountOf('agent:u-ana')).toBe('u-ana')
    for (const nobody of ['agent', 'system', 'unknown']) expect(accountOf(nobody)).toBeNull()
  })
})
