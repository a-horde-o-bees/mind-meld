import { describe, expect, it } from 'vitest'
import { createColours, hueAt, paint, setPalette, shadeOf } from './colours'

const person = (id: string) => ({ id, name: id })
const apart = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b))

describe('the colours people show in', () => {
  it('gives a person the same colour every time, whatever they are called', () => {
    const colours = createColours()
    const first = colours.hueOf(person('ada'))
    colours.hueOf(person('ben'))
    expect(colours.hueOf({ id: 'ada', name: 'Ada Lovelace' })).toBe(first)
  })

  it('gives no person’s colour to changes nobody can be named for, or to the system’s own', () => {
    const colours = createColours()
    expect(colours.hueOf({ id: 'unknown', name: 'Unknown' })).toBe(0)
    expect(colours.hueOf({ id: 'merge', name: 'Mind Meld' })).toBe(0)
    expect(colours.hueOf(person('ada'))).toBe(hueAt(0))
  })

  it('hands colours out in the order people appear, not by who they are', () => {
    const one = createColours()
    const other = createColours()
    expect(one.hueOf(person('ada'))).toBe(other.hueOf(person('zed')))
    expect(one.hueOf(person('ben'))).toBe(other.hueOf(person('ada')))
  })

  it('keeps the first eight people at least a tenth of the wheel apart, and the first four a fifth', () => {
    const hues = Array.from({ length: 8 }, (_, position) => hueAt(position))
    for (let a = 0; a < hues.length; a += 1) {
      for (let b = a + 1; b < hues.length; b += 1) {
        expect(apart(hues[a]!, hues[b]!)).toBeGreaterThanOrEqual(a < 4 && b < 4 ? 72 : 25)
      }
    }
  })

  it('never gives two of the first thirty people the same colour', () => {
    expect(new Set(Array.from({ length: 30 }, (_, position) => hueAt(position))).size).toBe(30)
  })

  it('has no colour for a change nobody is named for', () => {
    const colours = createColours()
    expect(colours.hueOf(null)).toBe(0)
    expect(colours.hueOf(person('ada'))).toBe(hueAt(0))
  })

  it('recolours the people already in a document when the palette changes', () => {
    const colours = createColours()
    const ada = colours.hueOf(person('ada'))
    setPalette('safe')
    try {
      expect(colours.hueOf(person('ada'))).toBe(hueAt(0, 'safe'))
      expect(colours.hueOf(person('ben'))).toBe(hueAt(1, 'safe'))
    } finally {
      setPalette('standard')
    }
    expect(colours.hueOf(person('ada'))).toBe(ada)
  })

  it('tells the eight colour-blind safe colours apart by hue and tone together, and starts again at the ninth person', () => {
    const drawn = Array.from({ length: 8 }, (_, position) => `${hueAt(position, 'safe')}/${shadeOf(hueAt(position, 'safe'), 'safe')}`)
    expect(new Set(drawn).size).toBe(8)
    expect(hueAt(8, 'safe')).toBe(hueAt(0, 'safe'))
    expect(Array.from({ length: 8 }, (_, position) => hueAt(position, 'safe'))).not.toContain(0)
  })

  it('draws every standard colour at the usual tone', () => {
    expect(Array.from({ length: 30 }, (_, position) => shadeOf(hueAt(position, 'standard'), 'standard'))).toEqual(Array(30).fill(0))
    expect(paint(hueAt(0))).toEqual({ '--lit-hue': hueAt(0), '--lit-shade': '0%' })
  })
})
