import MarkdownIt from 'markdown-it'
import { MarkdownParser, MarkdownSerializer, defaultMarkdownParser, defaultMarkdownSerializer } from 'prosemirror-markdown'
import type { Node } from 'prosemirror-model'
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from 'y-prosemirror'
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

/** Thrown when a write was based on text that has since changed in the same place. */
export class TextConflict extends Error {}

/** The blocks of a text. A text nobody has typed in reads as one empty paragraph, which is no block at all. */
function blocksOf(doc: Node): Node[] {
  const blocks: Node[] = []
  doc.forEach((block) => blocks.push(block))
  return blocks.length === 1 && blocks[0]!.type === schema.nodes.paragraph && blocks[0]!.childCount === 0 ? [] : blocks
}

/** For each block of `from`, the index of the block of `to` it survives as, or -1 when it was changed or removed. */
function survivors(from: Node[], to: Node[]): number[] {
  const lengths = Array.from({ length: from.length + 1 }, () => new Array<number>(to.length + 1).fill(0))
  for (let i = from.length - 1; i >= 0; i--) {
    for (let j = to.length - 1; j >= 0; j--) {
      lengths[i]![j] = from[i]!.eq(to[j]!) ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!)
    }
  }
  const kept = new Array<number>(from.length).fill(-1)
  for (let i = 0, j = 0; i < from.length && j < to.length; ) {
    if (from[i]!.eq(to[j]!)) kept[i++] = j++
    else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) i++
    else j++
  }
  return kept
}

/**
 * The blocks `current` should hold once the change from `base` to `next` is
 * made to it. Blocks the writer left alone keep whatever `current` has in
 * them, so text typed there since the writer read `base` is not undone.
 */
function rebase(base: Node[], next: Node[], current: Node[]): Node[] {
  const inNext = survivors(base, next)
  const inCurrent = survivors(base, current)
  const result = [...current]
  // Walked from the end, so an edit never shifts the positions of those still to make.
  let nextEnd = next.length
  let end = base.length
  while (end >= 0) {
    let start = end
    while (start > 0 && inNext[start - 1] === -1) start--
    const nextStart = start > 0 ? inNext[start - 1]! + 1 : 0
    const replacement = next.slice(nextStart, nextEnd)
    if (start < end || replacement.length > 0) {
      const removed = inCurrent.slice(start, end)
      const conflict = () => new TextConflict('The text was changed in the same place since it was read. Read it again and redo the change.')
      if (removed.some((index, offset) => index === -1 || index !== removed[0]! + offset)) throw conflict()
      // New blocks go beside whichever neighbour is still as the writer saw it.
      let at: number
      if (removed.length > 0) at = removed[0]!
      else if (start > 0 && inCurrent[start - 1] !== -1) at = inCurrent[start - 1]! + 1
      else if (end < base.length && inCurrent[end] !== -1) at = inCurrent[end]!
      else if (start === 0) at = 0
      else if (end === base.length) at = current.length
      else throw conflict()
      result.splice(at, removed.length, ...replacement)
    }
    end = start - 1
    nextEnd = nextStart - 1
  }
  return result
}

/**
 * Store Markdown as a text's new content, changing only what differs, so
 * typing that reaches the server later still lands in the block it was typed
 * in. A whole replacement would delete those blocks and the typing with them.
 *
 * With `base`, the Markdown the writer read before changing it, only the
 * blocks the writer changed are touched, and the write is refused with a
 * `TextConflict` when someone has since changed one of those same blocks.
 */
export function writeMarkdown(fragment: Y.XmlFragment, markdown: string, base?: string): void {
  const ydoc = fragment.doc
  if (!ydoc) throw new Error('the text is not part of a document')
  const current = yXmlFragmentToProseMirrorRootNode(fragment, schema)
  const next = blocksOf(fromMarkdown(markdown))
  const blocks = base === undefined ? next : rebase(blocksOf(fromMarkdown(base)), next, blocksOf(current))
  ydoc.transact(() => {
    if (blocks.length === 0) fragment.delete(0, fragment.length)
    else updateYFragment(ydoc, fragment, schema.topNodeType.create(null, blocks), { mapping: new Map(), isOMark: new Map() })
  })
}
