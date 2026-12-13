import { describe, expect, it } from 'vitest'
import { cleanName, forgetThisDevice, NAME_MAX, needsName, siteOf } from './account'

describe('the site shown beside an agent app', () => {
  it('is the address the app identifies itself by, when it has one', () => {
    expect(siteOf({ clientId: 'https://agent.example.com/client.json', uri: 'https://elsewhere.example' })).toBe('agent.example.com')
  })

  it('falls back to the homepage a self-registered app gave', () => {
    expect(siteOf({ clientId: 'abc123', uri: 'https://desk.example/app' })).toBe('desk.example')
  })

  it('is nothing when neither is a web address', () => {
    expect(siteOf({ clientId: 'abc123', uri: null })).toBeNull()
    expect(siteOf({ clientId: 'abc123', uri: 'javascript:alert(1)' })).toBeNull()
  })
})

describe('forgetting an account on this device', () => {
  it('removes this app\'s stored settings and document copies and nothing else', async () => {
    const kept = new Map([
      ['mind-meld:collections:ana', '[]'],
      ['mind-meld:sidebar-width', '300'],
      ['other-app', 'x'],
    ])
    const storage = {
      get length() {
        return kept.size
      },
      key: (index: number) => [...kept.keys()][index] ?? null,
      removeItem: (key: string) => void kept.delete(key),
    }
    const deleted: string[] = []
    await forgetThisDevice(storage, {
      databases: async () => [{ name: 'mind-meld:document_a' }, { name: 'someone-else' }],
      deleteDatabase: (name: string) => (deleted.push(name), {} as IDBOpenDBRequest),
    })
    expect([...kept.keys()]).toEqual(['other-app'])
    expect(deleted).toEqual(['mind-meld:document_a'])
  })
})

describe('a display name', () => {
  it('is trimmed and kept on one line', () => {
    expect(cleanName('  Ana \n Lee ')).toBe('Ana Lee')
  })

  it('is refused when empty or too long', () => {
    expect(cleanName('   ')).toBeNull()
    expect(cleanName('a'.repeat(NAME_MAX))).toHaveLength(NAME_MAX)
    expect(cleanName('a'.repeat(NAME_MAX + 1))).toBeNull()
  })
})

describe('an account that has yet to choose a name', () => {
  it('is one whose name is missing, empty or only spaces, never one named by its address', () => {
    expect(needsName({ name: '' })).toBe(true)
    expect(needsName({ name: '   ' })).toBe(true)
    expect(needsName({ name: null })).toBe(true)
    expect(needsName({})).toBe(true)
    expect(needsName({ name: 'Ana' })).toBe(false)
    expect(needsName({ name: 'ana@example.com' })).toBe(false)
  })
})
