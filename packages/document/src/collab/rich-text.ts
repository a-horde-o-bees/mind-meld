import * as Y from 'yjs'

/** The words of formatted content without their formatting, for previews and for showing what a change did to them. */
export function fragmentText(node: Y.XmlFragment | Y.XmlElement | Y.XmlText | Y.XmlHook): string {
  if (node instanceof Y.XmlText) {
    return (node.toDelta() as { insert: unknown }[]).map(({ insert }) => (typeof insert === 'string' ? insert : '')).join('')
  }
  if (node instanceof Y.XmlHook) return ''

  // Whatever holds other things holds blocks or the lines of one, which read as separate sentences when run together.
  return node
    .toArray()
    .map((child) => fragmentText(child as Y.XmlElement | Y.XmlText | Y.XmlHook))
    .filter((words) => words !== '')
    .join(' ')
}
