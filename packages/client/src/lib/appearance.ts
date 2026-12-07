import { PALETTES, setPalette, type Palette } from '../collab/colours'
import { request } from './collections'

/**
 * How the app looks to this account. The account holds the choice, so it is
 * the same wherever the person signs in; this device keeps the last answer so
 * the next start looks right before the server has been asked.
 */

/** How a document's history marks what a change put in and took out. What it took out is struck through in every one. */
export const DIFF_MARKS = [
  { id: 'plain', name: 'No colour', hint: 'Added text on grey, removed text greyed out.' },
  { id: 'green', name: 'Green and red', hint: 'Added text on green, removed text on red: the usual pair.' },
  { id: 'blue', name: 'Blue and orange', hint: 'Added text on blue, removed text on orange: clear with red-green colour blindness.' },
] as const
export type DiffMark = (typeof DIFF_MARKS)[number]['id']

export interface Appearance {
  diffMark: DiffMark
  /** The set of colours other people's changes are drawn in. */
  palette: Palette
}

const ACCOUNT = '/api/account/appearance'
const KEPT = 'mind-meld:appearance'

/** An appearance read from the server or from this device, or null when it is not one this version knows. */
export function parseAppearance(raw: unknown): Appearance | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { diffMark, palette } = raw as { diffMark?: unknown; palette?: unknown }
  if (!DIFF_MARKS.some((each) => each.id === diffMark) || !PALETTES.some((each) => each.id === palette)) return null
  return { diffMark: diffMark as DiffMark, palette: palette as Palette }
}

/** Make the page look this way. Styles read the marking from the document element; colours are handed out from the palette. */
export function applyAppearance(appearance: Appearance, page: HTMLElement = document.documentElement): void {
  page.dataset.diff = appearance.diffMark
  setPalette(appearance.palette)
}

function keep(appearance: Appearance): Appearance {
  applyAppearance(appearance)
  try {
    localStorage.setItem(KEPT, JSON.stringify(appearance))
  } catch {
    // A device that keeps nothing asks the server each time.
  }
  return appearance
}

/** Look the way this device last knew the account to want, until the server answers. */
export function applyKeptAppearance(): void {
  try {
    const kept = parseAppearance(JSON.parse(localStorage.getItem(KEPT) ?? 'null'))
    if (kept) applyAppearance(kept)
  } catch {
    // Nothing kept, or nothing readable: the default stands.
  }
}

export async function readAppearance(): Promise<Appearance> {
  const read = parseAppearance(await request(ACCOUNT, 'GET'))
  if (!read) throw new Error('The server sent an appearance this version does not know.')
  return keep(read)
}

export async function saveAppearance(appearance: Appearance): Promise<Appearance> {
  const saved = parseAppearance(await request(ACCOUNT, 'PUT', appearance))
  if (!saved) throw new Error('The server sent an appearance this version does not know.')
  return keep(saved)
}
