import { describe, expect, it } from 'vitest'
import { prosemirrorToYXmlFragment } from 'y-prosemirror'
import * as Y from 'yjs'
import { schema } from '../components/editor-schema'
import { fromMarkdown, readMarkdown, TextConflict, toMarkdown, writeMarkdown } from './markdown'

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

})

/** Two copies of one text that have synced once, as a person's device and the server have. */
function twoCopies(markdown: string) {
  const server = new Y.Doc()
  writeMarkdown(server.getXmlFragment('text'), markdown)
  const device = new Y.Doc()
  Y.applyUpdate(device, Y.encodeStateAsUpdate(server))
  const sync = () => {
    Y.applyUpdate(server, Y.encodeStateAsUpdate(device, Y.encodeStateVector(server)))
    Y.applyUpdate(device, Y.encodeStateAsUpdate(server, Y.encodeStateVector(device)))
  }
  return { server: server.getXmlFragment('text'), device: device.getXmlFragment('text'), sync }
}

/** Type at the end of a paragraph, as an editor bound to the text does. */
function typeInto(fragment: Y.XmlFragment, paragraph: number, text: string): void {
  const node = (fragment.get(paragraph) as Y.XmlElement).get(0) as Y.XmlText
  node.insert(node.length, text)
}

describe('writing Markdown', () => {
  it('stores what it is given', () => {
    const fragment = new Y.Doc().getXmlFragment('text')
    writeMarkdown(fragment, sample)
    expect(readMarkdown(fragment)).toBe(sample)
    writeMarkdown(fragment, 'Short now.')
    expect(readMarkdown(fragment)).toBe('Short now.')
    writeMarkdown(fragment, '')
    expect(readMarkdown(fragment)).toBe('')
  })

  it('applies Markdown written by an agent as a diff, so it does not overwrite what someone is typing', () => {
    const { server, device, sync } = twoCopies('One.\n\nTwo.\n\nThree.')
    // The typing has not reached the server when the agent rewrites another paragraph.
    typeInto(device, 0, ' And more')
    writeMarkdown(server, 'One.\n\nTwo, rewritten.\n\nThree.')
    sync()
    expect(readMarkdown(server)).toBe('One. And more\n\nTwo, rewritten.\n\nThree.')
    expect(readMarkdown(device)).toBe(readMarkdown(server))
  })

  it('keeps typing in the very paragraph an agent rewrote', () => {
    const { server, device, sync } = twoCopies('The plan is good.')
    typeInto(device, 0, ' Mostly')
    writeMarkdown(server, 'The plan is great.')
    sync()
    expect(readMarkdown(server)).toBe('The plan is great. Mostly')
  })

  it('leaves alone what changed after the agent read the text, when told what the agent read', () => {
    const { server, device, sync } = twoCopies('One.\n\nTwo.\n\nThree.')
    const read = readMarkdown(server)
    typeInto(device, 0, ' And more')
    sync()
    // The agent's Markdown still has the first paragraph as it was read.
    writeMarkdown(server, 'One.\n\nTwo.\n\nThree, rewritten.\n\nFour.', read)
    expect(readMarkdown(server)).toBe('One. And more\n\nTwo.\n\nThree, rewritten.\n\nFour.')
  })

  it('adds to the end of a text whose last paragraph someone is typing in', () => {
    const { server, device, sync } = twoCopies('One.\n\nTwo.')
    const read = readMarkdown(server)
    typeInto(device, 1, ' And more')
    sync()
    writeMarkdown(server, 'One.\n\nTwo.\n\nThree.', read)
    expect(readMarkdown(server)).toBe('One.\n\nTwo. And more\n\nThree.')
  })

  it('refuses a write to a paragraph that changed since the agent read it, and changes nothing', () => {
    const { server, device, sync } = twoCopies('One.\n\nTwo.')
    const read = readMarkdown(server)
    typeInto(device, 1, ' And more')
    sync()
    expect(() => writeMarkdown(server, 'One.\n\nTwo, rewritten.', read)).toThrow(TextConflict)
    expect(readMarkdown(server)).toBe('One.\n\nTwo. And more')
  })

  it('removes and reorders blocks relative to what the agent read', () => {
    const { server } = twoCopies('One.\n\nTwo.\n\nThree.')
    writeMarkdown(server, 'Three.\n\nOne.', 'One.\n\nTwo.\n\nThree.')
    expect(readMarkdown(server)).toBe('Three.\n\nOne.')
  })
})
