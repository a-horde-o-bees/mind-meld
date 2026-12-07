/** A stretch of text that both versions hold, or that only one does. */
export interface Stretch {
  kind: 'same' | 'added' | 'removed'
  text: string
}

/** Past this many word pairs the two texts are shown as one removed and one added, not compared word by word. */
const MOST_PAIRS = 4_000_000

// A word carries the space after it, so a space alone never counts as something two texts share.
const words = (text: string) => text.match(/\S+\s*|\s+/g) ?? []

/**
 * What changed between two texts, word by word: the stretches kept, taken out
 * and put in, in reading order, with what was taken out ahead of what replaced it.
 */
export function diffWords(before: string, after: string): Stretch[] {
  const was = words(before)
  const now = words(after)
  let head = 0
  while (head < was.length && head < now.length && was[head] === now[head]) head += 1
  let tail = 0
  while (tail < was.length - head && tail < now.length - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail += 1

  const a = was.slice(head, was.length - tail)
  const b = now.slice(head, now.length - tail)
  const out: Stretch[] = []
  const push = (kind: Stretch['kind'], text: string) => {
    if (text === '') return
    const last = out[out.length - 1]
    if (last?.kind === kind) last.text += text
    else out.push({ kind, text })
  }

  push('same', was.slice(0, head).join(''))
  if (a.length * b.length > MOST_PAIRS) {
    push('removed', a.join(''))
    push('added', b.join(''))
  } else {
    // longest[i][j]: how many words a from i and b from j share in order.
    const width = b.length + 1
    const longest = new Uint32Array((a.length + 1) * width)
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        longest[i * width + j] = a[i] === b[j] ? longest[(i + 1) * width + j + 1]! + 1 : Math.max(longest[(i + 1) * width + j]!, longest[i * width + j + 1]!)
      }
    }
    let i = 0
    let j = 0
    let removed = ''
    let added = ''
    const settle = () => {
      push('removed', removed)
      push('added', added)
      removed = ''
      added = ''
    }
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        settle()
        push('same', a[i]!)
        i += 1
        j += 1
      } else if (longest[(i + 1) * width + j]! >= longest[i * width + j + 1]!) {
        removed += a[i]
        i += 1
      } else {
        added += b[j]
        j += 1
      }
    }
    removed += a.slice(i).join('')
    added += b.slice(j).join('')
    settle()
  }
  push('same', was.slice(was.length - tail).join(''))
  return out
}
