import * as Y from 'yjs'

/**
 * Putting a document back the way an earlier version had it.
 *
 * Nothing is undone: the live document is changed until it holds what the
 * version held, as one change of this person's on top of everything since.
 * History keeps every version between, and the one restored over.
 */

const RICH_PREFIX = 'rt|'

/** Where each restore leaves its mark. It is not part of what a version holds, so restoring never removes one. */
export const RESTORES = 'restores'

export interface Restore {
  /** When the version brought back was made. */
  of: number
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const copyOf = (value: unknown): unknown => (value instanceof Y.AbstractType ? value.clone() : value)

function matchMap(live: Y.Map<unknown>, version: Y.Map<unknown>): void {
  for (const key of [...live.keys()]) if (!version.has(key)) live.delete(key)
  for (const [key, wanted] of version) {
    const held = live.get(key)
    if (wanted instanceof Y.Map && held instanceof Y.Map) matchMap(held, wanted)
    else if (wanted instanceof Y.AbstractType ? !(held instanceof Y.AbstractType) || !same(held.toJSON(), wanted.toJSON()) : held instanceof Y.AbstractType || !same(held, wanted)) live.set(key, copyOf(wanted))
  }
}

function matchText(live: Y.XmlFragment, version: Y.XmlFragment): void {
  if (live.toString() === version.toString()) return
  live.delete(0, live.length)
  live.insert(
    0,
    version.toArray().map((node) => node.clone() as Y.XmlElement | Y.XmlText),
  )
}

/** Change `live` until it holds what `version` holds, in one change. Returns whether anything had to change. */
export function restoreInto(live: Y.Doc, version: Y.Doc, mark: Restore & { id: string }): boolean {
  let changed = false
  live.transact((transaction) => {
    for (const name of new Set([...live.share.keys(), ...version.share.keys()])) {
      if (name === RESTORES) continue
      if (name.startsWith(RICH_PREFIX)) matchText(live.getXmlFragment(name), version.getXmlFragment(name))
      else matchMap(live.getMap(name), version.getMap(name))
    }
    changed = transaction.changed.size > 0
    // In the same change as the restore, so history shows the two as one.
    if (changed) live.getMap<Restore>(RESTORES).set(mark.id, { of: mark.of })
  })
  return changed
}
