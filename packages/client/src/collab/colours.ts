import type { Author } from './highlights'

/**
 * The colour each person's changes show in, in one document on this device.
 * Colours are handed out as people appear, each the next of a run chosen to
 * sit well apart, so the few people in a document never share or nearly share
 * one. A person keeps theirs for as long as the document stays open.
 */
export interface Colours {
  /** The hue for a person, taking the next free one the first time they are asked for. */
  hueOf(author: Author | null): number
}

/** Hues in the order they are handed out: each as far as it can be from those before it. */
const APART = [215, 35, 125, 305, 170, 260, 350, 80]

/** Past the hues chosen by hand, each next one turns by the golden angle, which never lands near a recent one. */
const TURN = 137.508

/** The hue of the person who appears `position`th, counting from 0. */
export function hueAt(position: number): number {
  return APART[position] ?? Math.round(((12 + (position - APART.length) * TURN) % 360) * 10) / 10
}

export function createColours(): Colours {
  const given = new Map<string, number>()
  return {
    hueOf(author) {
      if (!author) return 0
      let hue = given.get(author.id)
      if (hue === undefined) {
        hue = hueAt(given.size)
        given.set(author.id, hue)
      }
      return hue
    },
  }
}
