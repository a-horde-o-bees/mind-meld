/**
 * Numbers for the records of an outline. Nothing is stored on a record: its
 * number is worked out from where it stands, so moving one renumbers the rest
 * and two people reordering at once never leave a gap or a repeat.
 */

export const NUMBER_STYLES = ['1', 'A', 'a', 'I', 'i', 'none'] as const
export type NumberStyle = (typeof NUMBER_STYLES)[number]

export interface LevelNumber {
  style: NumberStyle
  /** Whether the number of the record above stands before it, as in 1.2.3. */
  joined?: boolean
}

/** One entry for each depth, top first. Records deeper than the last entry are numbered as it says. */
export type Numbering = LevelNumber[]

export const NUMBER_PRESETS: { key: string; label: string; levels: Numbering }[] = [
  { key: 'numbers', label: '1. 2. 3.', levels: [{ style: '1' }] },
  { key: 'legal', label: '1. 1.1 1.1.1', levels: [{ style: '1', joined: true }] },
  { key: 'classic', label: 'I. A. 1. a. i.', levels: [{ style: 'I' }, { style: 'A' }, { style: '1' }, { style: 'a' }, { style: 'i' }] },
]

/** Numbering read from storage, or undefined when there is none to apply. */
export function parseNumbering(raw: unknown): Numbering | undefined {
  if (!Array.isArray(raw)) return undefined
  const levels = raw.flatMap((each): LevelNumber[] => {
    const style = NUMBER_STYLES.find((known) => known === (each as { style?: unknown } | null)?.style)
    return style ? [{ style, ...((each as { joined?: unknown }).joined === true ? { joined: true } : {}) }] : []
  })
  return levels.length > 0 ? levels : undefined
}

const ROMAN: [number, string][] = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]

function roman(n: number): string {
  let left = n
  let out = ''
  for (const [value, letters] of ROMAN) {
    while (left >= value) {
      out += letters
      left -= value
    }
  }
  return out
}

// After Z comes AA, as spreadsheet columns count.
function letters(n: number): string {
  let left = n
  let out = ''
  while (left > 0) {
    left -= 1
    out = String.fromCharCode(65 + (left % 26)) + out
    left = Math.floor(left / 26)
  }
  return out
}

function one(style: NumberStyle, n: number): string {
  if (style === 'none') return ''
  if (style === '1') return String(n)
  if (style === 'A') return letters(n)
  if (style === 'a') return letters(n).toLowerCase()
  return style === 'I' ? roman(n) : roman(n).toLowerCase()
}

/**
 * What stands before a record. `path` is its place among its siblings at each
 * depth, counted from 1 and ending with its own.
 */
export function numberOf(path: number[], numbering: Numbering): string {
  const parts: string[] = []
  for (let depth = path.length - 1; depth >= 0; depth -= 1) {
    const level = numbering[Math.min(depth, numbering.length - 1)]!
    const part = one(level.style, path[depth]!)
    // A level without a number has none to hand down either.
    if (part === '') break
    parts.unshift(part)
    if (!level.joined) break
  }
  if (parts.length === 0) return ''
  return parts.length === 1 ? `${parts[0]}.` : parts.join('.')
}
