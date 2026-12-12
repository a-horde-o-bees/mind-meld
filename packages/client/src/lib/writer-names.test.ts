import { describe, expect, it } from 'vitest'
import { keepLearned, learn, nameWriter, readLearned, type Learned } from './writer-names'

const members = [{ userId: 'u-ana', name: 'Ana' }]

describe('what the app calls a writer a document records', () => {
  it('names a member and their agent by the name the collection has for them today', () => {
    const learned = learn({}, members)
    expect(nameWriter('u-ana', learned)).toBe('Ana')
    expect(nameWriter('agent:u-ana', learned)).toBe('Agent of Ana')
    expect(nameWriter('u-ana', learn(learned, [{ userId: 'u-ana', name: 'Anabel' }]))).toBe('Anabel')
  })

  it('names a former member, and an account that is gone, by what the server answers', () => {
    const learned = learn({}, members, { accounts: ['u-cleo', 'u-gone'], people: { 'u-cleo': 'Cleo' } })
    expect(nameWriter('u-cleo', learned)).toBe('Cleo')
    expect(nameWriter('u-gone', learned)).toBe('Deleted account')
    expect(nameWriter('agent:u-gone', learned)).toBe('Agent of deleted account')
  })

  it('names an agent for nobody, the system itself, and a writer nobody recorded', () => {
    expect(nameWriter('agent', {})).toBe('An agent')
    expect(nameWriter('merge', {})).toBe('Mind Meld')
    expect(nameWriter('unknown', {})).toBe('Unknown')
  })

  it('never takes an account it learned nothing of, offline or after a lookup that failed, for one that is gone', () => {
    expect(nameWriter('u-cleo', {})).toBe('Unknown')
    expect(nameWriter('agent:u-cleo', {})).toBe('An agent')
    const failed = learn({}, [], { accounts: ['u-cleo'], people: {}, unnamed: true })
    expect(nameWriter('u-cleo', failed)).toBe('Unknown')
  })

  it('keeps what it learned on the device, so offline a writer reads as last known', () => {
    const kept = new Map<string, string>()
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) }
    keepLearned(learn({}, members, { accounts: ['u-cleo', 'u-gone'], people: { 'u-cleo': 'Cleo' } }), storage)
    const offline: Learned = learn(readLearned(storage), [])
    expect(['u-ana', 'u-cleo', 'u-gone'].map((writer) => nameWriter(writer, offline))).toEqual(['Ana', 'Cleo', 'Deleted account'])
  })

  it('reads nothing from a kept list it cannot make sense of', () => {
    expect(readLearned({ getItem: () => 'not json' })).toEqual({})
    expect(readLearned({ getItem: () => JSON.stringify({ 'u-ana': 'Ana', 'u-odd': 3 }) })).toEqual({ 'u-ana': 'Ana' })
  })
})
