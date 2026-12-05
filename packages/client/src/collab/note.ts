import * as Y from 'yjs'

/** Stored notes live under the "content" key, so renaming it orphans them. */
export function noteFragment(doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment('content')
}

export function noteText(doc: Y.Doc, limit = 200): string {
  const text = fragmentText(noteFragment(doc)).replace(/\s+/g, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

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
