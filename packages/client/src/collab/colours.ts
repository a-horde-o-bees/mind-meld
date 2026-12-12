import { SYSTEM_WRITER, UNKNOWN_WRITER } from '@mind-meld/document/lib/writers'
import type { NamedWriter } from './highlights'

/**
 * The colour each person's changes show in, in one document on this device.
 * Colours are handed out as people appear, each the next of a run chosen to
 * sit well apart, so the few people in a document never share or nearly share
 * one. A person keeps theirs for as long as the document stays open.
 */
export interface Colours {
  /** The hue for a person, taking the next free one the first time they are asked for. */
  hueOf(writer: NamedWriter | null): number
}

/**
 * The sets of colours a person can have others shown in. The account chooses
 * one (`lib/appearance.ts`), and it holds for every document on the page.
 */
export const PALETTES = [
  { id: 'standard', name: 'Standard', hint: 'Colours spread around the whole wheel, a new one for every user.' },
  { id: 'safe', name: 'Colour-blind safe', hint: 'Eight colours that differ in lightness as well as hue. A ninth user shares the first colour.' },
] as const
export type Palette = (typeof PALETTES)[number]['id']

let chosen: Palette = 'standard'

/** Draw people in this set from now on. Colours already on the page change with it. */
export function setPalette(palette: Palette): void {
  chosen = palette
}

/** Hues in the order they are handed out: each as far as it can be from those before it. */
const APART = [215, 35, 125, 305, 170, 260, 350, 80]

/** Past the hues chosen by hand, each next one turns by the golden angle, which never lands near a recent one. */
const TURN = 137.508

/**
 * The colour-blind safe set, each a hue and how much lighter or darker than the
 * usual tone it is drawn. Hue alone cannot hold eight colours apart for someone
 * who sees no red, no green or no blue, so these also differ in lightness. No
 * hue is 0, which is the hue of a change made by no person.
 */
const SAFE: readonly (readonly [hue: number, shade: number])[] = [
  [20, 6],
  [220, 6],
  [165, 6],
  [60, 0],
  [240, -18],
  [358, -18],
  [315, -18],
  [340, 0],
]

/** The hue of the person who appears `position`th, counting from 0. */
export function hueAt(position: number, palette: Palette = chosen): number {
  if (palette === 'safe') return SAFE[position % SAFE.length]![0]
  return APART[position] ?? Math.round(((12 + (position - APART.length) * TURN) % 360) * 10) / 10
}

/** How much lighter (or, below zero, darker) than the usual tone a hue is drawn, in points of lightness. */
export function shadeOf(hue: number, palette: Palette = chosen): number {
  return palette === 'safe' ? (SAFE.find(([each]) => each === hue)?.[1] ?? 0) : 0
}

/** The style properties that draw an element in a person's colour. */
export function paint(hue: number, property: '--lit-hue' | '--hue' = '--lit-hue'): Record<string, string | number> {
  return { [property]: hue, '--lit-shade': `${shadeOf(hue)}%` }
}

/**
 * Whether changes are shown as made by no person: by nobody that can be
 * named, or by the system itself. They show in one muted colour and take
 * none of the colours handed out to people.
 */
export function nobody(writer: NamedWriter | null): boolean {
  return !writer || writer.id === UNKNOWN_WRITER || writer.id === SYSTEM_WRITER
}

export function createColours(): Colours {
  // The order people appeared in, so a change of palette recolours them all.
  const given = new Map<string, number>()
  return {
    hueOf(writer) {
      if (!writer || nobody(writer)) return 0
      let position = given.get(writer.id)
      if (position === undefined) {
        position = given.size
        given.set(writer.id, position)
      }
      return hueAt(position)
    },
  }
}
