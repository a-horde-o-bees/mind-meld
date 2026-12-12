import { describe, expect, it } from 'vitest'
import { byOrder, FIRST_KEY, keyBetween, keysBetween, OrderKeyError, orderForIndex } from './fractional'

describe('keyBetween', () => {
  it('produces a key between two keys', () => {
    const a = keyBetween(null, null)
    const b = keyBetween(a, null)
    const middle = keyBetween(a, b)
    expect(a < middle).toBe(true)
    expect(middle < b).toBe(true)
  })

  it('prepends and appends', () => {
    const first = keyBetween(null, null)
    expect(keyBetween(null, first) < first).toBe(true)
    expect(keyBetween(first, null) > first).toBe(true)
  })

  it('always finds room, however many times it is subdivided', () => {
    let low = keyBetween(null, null)
    let high = keyBetween(low, null)
    for (let i = 0; i < 200; i += 1) {
      const middle = keyBetween(low, high)
      expect(low < middle && middle < high).toBe(true)
      // Alternate which side we squeeze so both directions are exercised.
      if (i % 2 === 0) low = middle
      else high = middle
    }
  })

  it('stays ordered across a long run of appends', () => {
    const keys: string[] = []
    let last: string | null = null
    for (let i = 0; i < 500; i += 1) {
      last = keyBetween(last, null)
      keys.push(last)
    }
    expect([...keys].sort()).toEqual(keys)
  })

  it('stays ordered across a long run of prepends', () => {
    const keys: string[] = []
    let first: string | null = null
    for (let i = 0; i < 500; i += 1) {
      first = keyBetween(null, first)
      keys.unshift(first)
    }
    expect([...keys].sort()).toEqual(keys)
  })

  it('never generates a key ending in the zero digit', () => {
    // A trailing zero would leave no room to insert before that key.
    let low: string | null = null
    for (let i = 0; i < 100; i += 1) {
      const key: string = keyBetween(low, null)
      expect(key.endsWith('0')).toBe(false)
      low = key
    }
  })

  it('rejects keys given in the wrong order', () => {
    const a = keyBetween(null, null)
    const b = keyBetween(a, null)
    expect(() => keyBetween(b, a)).toThrow(OrderKeyError)
    expect(() => keyBetween(a, a)).toThrow(OrderKeyError)
  })

  it('rejects malformed keys', () => {
    expect(() => keyBetween('', null)).toThrow(OrderKeyError)
    expect(() => keyBetween('not a key!', null)).toThrow(OrderKeyError)
  })
})

describe('key length at the ends of a list', () => {
  const N = 100_000

  function run(step: (key: string | null) => string): string[] {
    const keys: string[] = []
    let key: string | null = null
    for (let i = 0; i < N; i += 1) {
      key = step(key)
      keys.push(key)
    }
    return keys
  }

  // Bound achieved: after n appends or prepends from an empty list the key is
  // at most 1 + ceil(log62 n) + 1 characters; 100,000 of them end at 4.
  it('stays short across 100,000 appends', () => {
    const keys = run((last) => keyBetween(last, null))
    expect(keys.at(-1)!.length).toBeLessThanOrEqual(4)
    expect(keys.reduce((sum, key) => sum + key.length, 0)).toBeLessThanOrEqual(4 * N)
    for (let i = 1; i < N; i += 1) expect(keys[i - 1]! < keys[i]!).toBe(true)
  })

  it('stays short across 100,000 prepends', () => {
    const keys = run((first) => keyBetween(null, first))
    expect(keys.at(-1)!.length).toBeLessThanOrEqual(4)
    expect(keys.reduce((sum, key) => sum + key.length, 0)).toBeLessThanOrEqual(4 * N)
    for (let i = 1; i < N; i += 1) expect(keys[i - 1]! > keys[i]!).toBe(true)
  })
})

describe('keys already stored', () => {
  // Stored documents hold end keys made by halving the space left, which no call makes now.
  const appended = ['V', 'l', 't', 'x', 'z', 'zV', 'zl', 'zzzzzzzzzzzzV', `${'z'.repeat(1778)}V`]
  const prepended = ['G', '8', '4', '2', '1', '0V', '0G', '01', '0000V', '00001', `${'0'.repeat(500)}1`]

  it('appends after a long key without growing more than the counter does', () => {
    const long = `${'z'.repeat(1778)}V`
    let last = long
    for (let i = 0; i < 4000; i += 1) {
      const next = keyBetween(last, null)
      expect(next > last).toBe(true)
      last = next
    }
    expect(last.length).toBeLessThanOrEqual(long.length + 3)
  })

  it('prepends before a very small key without growing more than the counter does', () => {
    const small = `${'0'.repeat(500)}1`
    let first = small
    for (let i = 0; i < 4000; i += 1) {
      const next = keyBetween(null, first)
      expect(next < first).toBe(true)
      first = next
    }
    expect(first.length).toBeLessThanOrEqual(small.length + 4)
  })

  it('reaches short keys again soon after appending past a short one', () => {
    let last = 'l'
    for (let i = 0; i < 1000; i += 1) {
      last = keyBetween(last, null)
      expect(last.length).toBeLessThanOrEqual(4)
    }
  })

  it('keeps every key in order through random appends, prepends and inserts', () => {
    let seed = 7
    const random = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed % below
    }
    for (const start of [[...prepended].reverse(), appended, [...[...prepended].reverse(), ...appended]]) {
      const list = [...start]
      expect([...list].sort()).toEqual(list)
      for (let i = 0; i < 3000; i += 1) {
        const at = random(3) === 0 ? (random(2) === 0 ? 0 : list.length) : random(list.length + 1)
        const low = list[at - 1] ?? null
        const high = list[at] ?? null
        const key = keyBetween(low, high)
        expect(key).toMatch(/^[0-9A-Za-z]*[1-9A-Za-z]$/)
        if (low !== null) expect(key > low).toBe(true)
        if (high !== null) expect(key < high).toBe(true)
        list.splice(at, 0, key)
      }
      expect([...list].sort()).toEqual(list)
    }
  })
})

describe('concurrent moves', () => {
  it('keeps both items when two people move different items at once', () => {
    const a = keyBetween(null, null)
    const b = keyBetween(a, null)
    const c = keyBetween(b, null)
    const d = keyBetween(c, null)

    // Peer one drags `d` to the front; peer two drags `a` to the end. Each
    // rewrites only its own item's key, computed against the list it saw.
    const movedD = keyBetween(null, a)
    const movedA = keyBetween(d, null)

    const merged = [
      { id: 'a', order: movedA },
      { id: 'b', order: b },
      { id: 'c', order: c },
      { id: 'd', order: movedD },
    ].sort(byOrder)

    expect(merged.map((item) => item.id)).toEqual(['d', 'b', 'c', 'a'])
  })

  it('tolerates two items landing on the same key', () => {
    const key = keyBetween(null, null)
    const merged = [
      { id: 'z', order: key },
      { id: 'a', order: key },
    ].sort(byOrder)
    // Ties break by id, so every peer agrees on the same order.
    expect(merged.map((item) => item.id)).toEqual(['a', 'z'])
  })
})

describe('keysBetween', () => {
  it('returns n ordered keys inside the bounds', () => {
    const low = keyBetween(null, null)
    const high = keyBetween(low, null)
    const keys = keysBetween(low, high, 5)
    expect(keys).toHaveLength(5)
    expect([...keys].sort()).toEqual(keys)
    expect(keys.every((key) => key > low && key < high)).toBe(true)
  })

  it('returns nothing for a non-positive count', () => {
    expect(keysBetween(null, null, 0)).toEqual([])
  })
})

describe('orderForIndex', () => {
  const ordered = ['1', '2', '3']

  it('places at the front, middle and end', () => {
    expect(orderForIndex(ordered, 0) < '1').toBe(true)
    const middle = orderForIndex(ordered, 1)
    expect(middle > '1' && middle < '2').toBe(true)
    expect(orderForIndex(ordered, 3) > '3').toBe(true)
  })
})

describe('FIRST_KEY', () => {
  it('leaves room on both sides', () => {
    expect(keyBetween(null, FIRST_KEY) < FIRST_KEY).toBe(true)
    expect(keyBetween(FIRST_KEY, null) > FIRST_KEY).toBe(true)
  })
})
