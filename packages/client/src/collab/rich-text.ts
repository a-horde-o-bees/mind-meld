import * as Y from 'yjs'

/** The plain text of formatted content, for one-line previews. */
export function fragmentText(node: Y.XmlFragment | Y.XmlElement | Y.XmlText | Y.XmlHook): string {
  if (node instanceof Y.XmlText) return node.toString()
  if (node instanceof Y.XmlHook) return ''

  const parts: string[] = []
  for (const child of node.toArray()) {
    parts.push(fragmentText(child as Y.XmlElement | Y.XmlText | Y.XmlHook))
  }
  // Block boundaries should read as separate sentences in a one-line preview.
  return parts.join(node instanceof Y.XmlFragment ? ' ' : '')
}
