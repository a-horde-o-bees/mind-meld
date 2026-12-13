import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { prosemirrorToYXmlFragment } from 'y-prosemirror'
import { fromMarkdown } from './markdown'
import { fragmentText } from './rich-text'

type Run = string | [string, Record<string, unknown>]

/** An element holding runs of text, each mark stored as a format attribute the way the editor stores it. */
const element = (name: string, runs: Run[]) => {
  const text = new Y.XmlText()
  const made = new Y.XmlElement(name)
  made.insert(0, [text])
  let at = 0
  for (const run of runs) {
    const [words, marks] = typeof run === 'string' ? [run, {}] : run
    text.insert(at, words, marks)
    at += words.length
  }
  return made
}

const fragmentOf = (...children: Y.XmlElement[]) => {
  const doc = new Y.Doc()
  const fragment = doc.getXmlFragment('text')
  fragment.insert(0, children)
  return fragment
}

describe('the plain text of formatted content', () => {
  it('gives the words of marked runs without their formatting', () => {
    const fragment = fragmentOf(element('paragraph', ['Plain then ', ['bold words', { strong: {} }]]))
    expect(fragmentText(fragment)).toBe('Plain then bold words')
  })

  it('gives the words of a run whose mark carries attributes, without the attributes', () => {
    const fragment = fragmentOf(element('paragraph', ['See ', ['the guide', { link: { href: 'https://example.com/' } }], ' first']))
    expect(fragmentText(fragment)).toBe('See the guide first')
  })

  it('joins paragraphs with a space', () => {
    const fragment = fragmentOf(element('paragraph', ['One ', ['two', { em: {} }]]), element('paragraph', ['three']))
    expect(fragmentText(fragment)).toBe('One two three')
  })

  it('gives the words inside a block nested in another', () => {
    const quote = new Y.XmlElement('blockquote')
    quote.insert(0, [element('paragraph', ['Quoted ', ['loudly', { strong: {} }]])])
    expect(fragmentText(fragmentOf(quote))).toBe('Quoted loudly')
  })

  /** A text as the editor stores it, from its Markdown. */
  const stored = (markdown: string) => {
    const fragment = new Y.Doc().getXmlFragment('text')
    prosemirrorToYXmlFragment(fromMarkdown(markdown), fragment)
    return fragment
  }

  it('separates blocks nested in another, such as the items of a list', () => {
    expect(fragmentText(stored('- one\n- **two**\n  - three\n\nafter'))).toBe('one two three after')
    expect(fragmentText(stored('> first\n>\n> second'))).toBe('first second')
  })

  it('puts one space between the lines of a paragraph', () => {
    expect(fragmentText(stored('one\\\ntwo'))).toBe('one two')
  })

  it('puts one space between blocks that have one holding no words between them', () => {
    expect(fragmentText(stored('one\n\n---\n\ntwo'))).toBe('one two')
  })

  it('gives nothing for an embed', () => {
    const fragment = fragmentOf(element('paragraph', ['before']))
    const text = (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText
    text.insertEmbed(text.length, { image: 'x' })
    text.insert(text.length, ' after')
    expect(fragmentText(fragment)).toBe('before after')
  })
})
