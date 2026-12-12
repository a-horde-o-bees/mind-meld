import type { Node } from 'prosemirror-model'
import { Plugin, PluginKey } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { ySyncPluginKey } from 'y-prosemirror'
import { nobody, shadeOf } from '../collab/colours'
import { GLOW_MS, type NamedWriter, type Highlights } from '../collab/highlights'

/** A stretch of text someone else just changed, by its writer, or by its number while the server has not said who sent it. Empty when what they did was take text out. */
export interface TextGlow {
  from: number
  to: number
  client: number
  writer: string | null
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
  by?: { client: number; writer: string | null },
): TextGlow[] {
  const kept = glows.filter((glow) => glow.at > now - GLOW_MS)
  if (!change) return kept
  const move = (position: number) =>
    position <= change.from ? position : position >= change.was ? position + change.to - change.was : change.from
  const moved = kept.map((glow) => ({ ...glow, from: move(glow.from), to: move(glow.to) }))
  // One highlight per person at a time would lose the trail of a paragraph
  // being typed; their touching stretches read as one anyway.
  return by ? [...moved, { from: change.from, to: change.to, ...by, at: now }] : moved
}

const key = new PluginKey<TextGlow[]>('glow')
const FADE = 'fade'
const RENAME = 'rename'

function tag(writer: NamedWriter, hue: number): HTMLElement {
  const element = document.createElement('span')
  element.className = 'lit-text__tag'
  element.style.setProperty('--lit-hue', String(hue))
  element.style.setProperty('--lit-shade', `${shadeOf(hue)}%`)
  element.style.animationDuration = `${GLOW_MS}ms`
  element.textContent = writer.name
  return element
}

/** Light up what someone else changes in this text, in their colour and under their name, until it fades. */
export function glowPlugin(highlights: Highlights, now: () => number = Date.now): Plugin<TextGlow[]> {
  /** Who the highlights were last drawn under, so they are drawn again when that changes. */
  let drawnAs = ''
  const writersOf = (glows: TextGlow[]) => glows.map((glow) => highlights.namedWriter(glow.writer))
  /** The glows with each that arrived before the server said who sent it taking the writer it has said since. */
  const settled = (glows: TextGlow[]) => glows.map((glow) => (glow.writer === null ? { ...glow, writer: highlights.writerOf(glow.client) } : glow))
  const signature = (writers: NamedWriter[]) => writers.map((writer) => `${writer.id}:${writer.name}`).join('|')
  return new Plugin<TextGlow[]>({
    key,
    state: {
      init: () => [],
      apply(transaction, glows, before, after) {
        if (transaction.getMeta(key) === FADE) return nextGlows(glows, null, now())
        if (transaction.getMeta(key) === RENAME) return settled(glows)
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
        const writers = writersOf(glows)
        drawnAs = signature(writers)
        if (glows.length === 0) return null
        const at = now()
        const size = state.doc.content.size
        const tagged = new Set<string>()
        const decorations: Decoration[] = []
        // Newest first, so each person's name sits on their latest change only.
        for (let index = glows.length - 1; index >= 0; index -= 1) {
          const glow = glows[index]!
          const writer = writers[index]!
          const from = Math.min(glow.from, size)
          const to = Math.min(glow.to, size)
          if (to > from) {
            const hue = highlights.hueOf(writer)
            decorations.push(
              Decoration.inline(from, to, {
                class: nobody(writer) ? 'lit-text lit-text--unnamed' : 'lit-text',
                // Redrawn text restarts its animation, so each drawing starts
                // the fade from as far along as the highlight already is.
                style: `--lit-hue:${hue};--lit-shade:${shadeOf(hue)}%;animation-duration:${GLOW_MS}ms;animation-delay:-${at - glow.at}ms`,
              }),
            )
          }
          if (!tagged.has(writer.id)) {
            tagged.add(writer.id)
            decorations.push(Decoration.widget(from, () => tag(writer, highlights.hueOf(writer)), { side: -1, key: `${writer.id}:${writer.name}:${glow.at}`, ignoreSelection: true }))
          }
        }
        return DecorationSet.create(state.doc, decorations)
      },
    },
    view(editor) {
      let timer: ReturnType<typeof setTimeout> | null = null
      // The server can say whose a change is just after it arrives, as one from another tab of this browser does.
      const unsubscribe = highlights.subscribe(() => {
        const glows = key.getState(editor.state) ?? []
        if (glows.length > 0 && signature(writersOf(settled(glows))) !== drawnAs) editor.dispatch(editor.state.tr.setMeta(key, RENAME))
      })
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
          unsubscribe()
        },
      }
    },
  })
}
