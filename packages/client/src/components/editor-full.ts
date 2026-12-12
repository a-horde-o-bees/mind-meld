import type { ResolvedPos } from 'prosemirror-model'
import { keymap } from 'prosemirror-keymap'
import { Plugin, type Command, type Transaction } from 'prosemirror-state'
import { ySyncPluginKey } from 'y-prosemirror'

/** Whether nothing follows `pos` inside any node it is in, below the depth `above`. */
function lastIn(pos: ResolvedPos, above: number): boolean {
  if (pos.parentOffset < pos.parent.content.size) return false
  for (let depth = pos.depth - 1; depth > above; depth -= 1) {
    if (pos.indexAfter(depth) < pos.node(depth).childCount) return false
  }
  return true
}

/**
 * Whether an edit only takes text or whole nodes out, so that what the text
 * holds in the document is only deleted, never written: within one paragraph,
 * or whole paragraphs and what holds them. Joining two paragraphs moves the
 * words of one into the other, which writes them anew.
 */
export function takesOutOnly(tr: Transaction): boolean {
  return tr.steps.every((step, at) => {
    const made = step.toJSON() as { stepType?: string; from?: number; to?: number; slice?: unknown }
    if (made.stepType !== 'replace' || made.slice !== undefined || made.from === undefined || made.to === undefined) return false
    const doc = tr.docs[at]!
    const from = doc.resolve(made.from)
    const to = doc.resolve(made.to)
    if (from.sameParent(to)) return true
    const meet = from.sharedDepth(made.to)
    return lastIn(from, meet) && lastIn(to, meet)
  })
}

/**
 * Keep a text editor to removing while its document or collection is full.
 * `refusing` says why an addition is refused now, or null while it is taken;
 * `refused` is told each edit dropped. What arrives from the document itself
 * passes, and so does an edit that only takes out. Undoing and redoing write
 * the document directly, so they wait until there is room.
 */
export function onlyRemoving(refusing: () => string | null, refused: (reason: string) => void): Plugin[] {
  const held: Command = () => {
    const reason = refusing()
    if (reason === null) return false
    refused(reason)
    return true
  }
  return [
    keymap({ 'Mod-z': held, 'Mod-y': held, 'Shift-Mod-z': held }),
    new Plugin({
      filterTransaction(tr) {
        if (!tr.docChanged || tr.getMeta(ySyncPluginKey) !== undefined) return true
        const reason = refusing()
        if (reason === null || takesOutOnly(tr)) return true
        refused(reason)
        return false
      },
    }),
  ]
}
