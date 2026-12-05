import MarkdownIt from 'markdown-it'
import { MarkdownParser, MarkdownSerializer, defaultMarkdownParser, defaultMarkdownSerializer } from 'prosemirror-markdown'
import type { Node } from 'prosemirror-model'
import { yXmlFragmentToProseMirrorRootNode } from 'y-prosemirror'
import type * as Y from 'yjs'
import { schema } from '../components/editor-schema'

/**
 * Text is stored as structure and spoken as Markdown. The schema holds exactly
 * what Markdown can express, so these two directions lose nothing: an agent
 * reads and writes Markdown while people's concurrent edits still merge as
 * structure and stay well-formed.
 */

const { image: _imageToken, ...tokens } = defaultMarkdownParser.tokens
const { image: _imageNode, ...nodes } = defaultMarkdownSerializer.nodes

const parser = new MarkdownParser(
  schema,
  // Raw HTML and images have no place in the schema, so they stay literal text.
  MarkdownIt('commonmark', { html: false }).enable('strikethrough').disable('image'),
  { ...tokens, s: { mark: 'strike' } },
)

const serializer = new MarkdownSerializer(nodes, {
  ...defaultMarkdownSerializer.marks,
  strike: { open: '~~', close: '~~', mixable: true, expelEnclosingWhitespace: true },
})

export function fromMarkdown(markdown: string): Node {
  return parser.parse(markdown)
}

export function toMarkdown(doc: Node): string {
  // The schema does not record whether a list was written loose, so lists are written the compact way.
  return serializer.serialize(doc, { tightLists: true })
}

/** A stored text as Markdown. */
export function readMarkdown(fragment: Y.XmlFragment): string {
  return toMarkdown(yXmlFragmentToProseMirrorRootNode(fragment, schema))
}
