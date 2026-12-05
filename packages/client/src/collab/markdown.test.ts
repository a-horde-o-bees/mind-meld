import { describe, expect, it } from 'vitest'
import { prosemirrorToYXmlFragment } from 'y-prosemirror'
import * as Y from 'yjs'
import { schema } from '../components/editor-schema'
import { fromMarkdown, readMarkdown, toMarkdown } from './markdown'

const sample = `# Trip plan

Leave on the **5th**, *early*, with ~~two~~ three bags and \`passport\`.

## To do

* Book the [flat](https://example.com/flat)
* Check the ferry
  1. Times
  2. Prices

> Pack light.

\`\`\`
total = 3 * 120
\`\`\`

---

Done.`

describe('markdown', () => {
  it('comes back unchanged after a trip through the stored structure', () => {
    expect(toMarkdown(fromMarkdown(sample))).toBe(sample)
  })

  it('rebuilds the same structure from the Markdown it wrote', () => {
    const doc = fromMarkdown(sample)
    expect(fromMarkdown(toMarkdown(doc)).eq(doc)).toBe(true)
  })

  it('uses every node and mark the schema allows, so none lacks a Markdown form', () => {
    const doc = fromMarkdown(`${sample}\n\nline one\\\nline two`)
    const used = new Set<string>()
    doc.descendants((node) => {
      used.add(node.type.name)
      for (const mark of node.marks) used.add(mark.type.name)
    })
    used.add('doc')
    expect([...used].sort()).toEqual([...Object.keys(schema.nodes), ...Object.keys(schema.marks)].sort())
  })

  it('keeps images and raw HTML as plain text', () => {
    const doc = fromMarkdown('![cat](https://example.com/cat.png) and <b>bold</b>')
    expect(doc.textContent).toContain('<b>bold</b>')
    expect(doc.textContent).toContain('!')
    doc.descendants((node) => {
      expect(node.type.name).not.toBe('image')
    })
  })

  it('reads a stored text as Markdown', () => {
    const fragment = new Y.Doc().getXmlFragment('text')
    prosemirrorToYXmlFragment(fromMarkdown(sample), fragment)
    expect(readMarkdown(fragment)).toBe(sample)
  })

  it.todo('applies Markdown written by an agent as a diff, so it does not overwrite what someone is typing')
})
