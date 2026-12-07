import type { Node } from 'prosemirror-model'
import { Plugin, PluginKey } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { ySyncPluginKey } from 'y-prosemirror'
import { shadeOf } from '../collab/colours'
import { GLOW_MS, type Author, type Highlights } from '../collab/highlights'

/** A stretch of text someone else just changed. Empty when what they did was take text out. */
export interface TextGlow {
  from: number
  to: number
  author: Author | null
  at: number
}

/**
 * Where two versions of a text differ: the stretch of `after` that replaced
 * `before`'s `from`..`was`, or null when they are the same.
 */
export function changedRange(before: Node, after: Node): { from: number; was: number; to: number } | null {
  const from = before.content.findDiffStart(after.content)
  if (from === null) return null
  let { a: was, b: to } = before.content.findDiffEnd(after.content)!
  // The ends are found from the back, so text repeated across the change can
  // put them ahead of the start.
  const overlap = from - Math.min(was, to)
  if (overlap > 0) {
    was += overlap
    to += overlap
  }
  return { from, was, to }
}

/**
 * Carry earlier highlights across a change and drop the ones that have faded.
 * The change gets a highlight of its own when it is someone else's.
 */
export function nextGlows(
  glows: TextGlow[],
  change: { from: number; was: number; to: number } | null,
  now: number,
  by?: { author: Author | null },
): TextGlow[] {
  const kept = glows.filter((glow) => glow.at > now - GLOW_MS)
  if (!change) return kept
  const move = (position: number) =>
    position <= change.from ? position : position >= change.was ? position + change.to - change.was : change.from
  const moved = kept.map((glow) => ({ ...glow, from: move(glow.from), to: move(glow.to) }))
  // One highlight per person at a time would lose the trail of a paragraph
  // being typed; their touching stretches read as one anyway.
  return by ? [...moved, { from: change.from, to: change.to, author: by.author, at: now }] : moved
}

const key = new PluginKey<TextGlow[]>('glow')
const FADE = 'fade'

function tag(author: Author, hue: number): HTMLElement {
  const element = document.createElement('span')
  element.className = 'lit-text__tag'
  element.style.setProperty('--lit-hue', String(hue))
  element.style.setProperty('--lit-shade', `${shadeOf(hue)}%`)
  element.style.animationDuration = `${GLOW_MS}ms`
  element.textContent = author.name
  return element
}

/** Light up what someone else changes in this text, in their colour and under their name, until it fades. */
export function glowPlugin(highlights: Highlights, now: () => number = Date.now): Plugin<TextGlow[]> {
  return new Plugin<TextGlow[]>({
    key,
    state: {
      init: () => [],
      apply(transaction, glows, before, after) {
        if (transaction.getMeta(key) === FADE) return nextGlows(glows, null, now())
        // A change from the shared document replaces the whole text, so where
        // it differs is found by comparing, not from the transaction's steps.
        if (transaction.getMeta(ySyncPluginKey)?.isChangeOrigin) {
          return nextGlows(glows, changedRange(before.doc, after.doc), now(), highlights.arriving() ?? undefined)
        }
        if (glows.length === 0 || !transaction.docChanged) return glows
        return glows.map((glow) => ({
          ...glow,
          from: transaction.mapping.map(glow.from, 1),
          to: Math.max(transaction.mapping.map(glow.from, 1), transaction.mapping.map(glow.to, -1)),
        }))
      },
    },
    props: {
      decorations(state) {
        const glows = key.getState(state) ?? []
        if (glows.length === 0) return null
        const at = now()
        const size = state.doc.content.size
        const tagged = new Set<string>()
        const decorations: Decoration[] = []
        // Newest first, so each person's name sits on their latest change only.
        for (const glow of [...glows].reverse()) {
          const from = Math.min(glow.from, size)
          const to = Math.min(glow.to, size)
          if (to > from) {
            const hue = highlights.hueOf(glow.author)
            decorations.push(
              Decoration.inline(from, to, {
                class: glow.author ? 'lit-text' : 'lit-text lit-text--unnamed',
                // Redrawn text restarts its animation, so each drawing starts
                // the fade from as far along as the highlight already is.
                style: `--lit-hue:${hue};--lit-shade:${shadeOf(hue)}%;animation-duration:${GLOW_MS}ms;animation-delay:-${at - glow.at}ms`,
              }),
            )
          }
          if (glow.author && !tagged.has(glow.author.id)) {
            tagged.add(glow.author.id)
            const author = glow.author
            decorations.push(Decoration.widget(from, () => tag(author, highlights.hueOf(author)), { side: -1, key: `${author.id}:${glow.at}`, ignoreSelection: true }))
          }
        }
        return DecorationSet.create(state.doc, decorations)
      },
    },
    view() {
      let timer: ReturnType<typeof setTimeout> | null = null
      return {
        update(view) {
          if (timer !== null) clearTimeout(timer)
          timer = null
          const glows = key.getState(view.state) ?? []
          if (glows.length === 0) return
          const first = Math.min(...glows.map((glow) => glow.at))
          timer = setTimeout(() => view.dispatch(view.state.tr.setMeta(key, FADE)), Math.max(0, first + GLOW_MS - now()) + 1)
        },
        destroy() {
          if (timer !== null) clearTimeout(timer)
        },
      }
    },
  })
}
