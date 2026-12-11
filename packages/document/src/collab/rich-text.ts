import * as Y from 'yjs'

/** The words of formatted content without their formatting, for previews and for showing what a change did to them. */
export function fragmentText(node: Y.XmlFragment | Y.XmlElement | Y.XmlText | Y.XmlHook): string {
  if (node instanceof Y.XmlText) {
    return (node.toDelta() as { insert: unknown }[]).map(({ insert }) => (typeof insert === 'string' ? insert : '')).join('')
  }
  if (node instanceof Y.XmlHook) return ''

  const parts: string[] = []
  for (const child of node.toArray()) {
    parts.push(fragmentText(child as Y.XmlElement | Y.XmlText | Y.XmlHook))
  }
  // Block boundaries should read as separate sentences in a one-line preview.
  return parts.join(node instanceof Y.XmlFragment ? ' ' : '')
}
