import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { EditorState, TextSelection } from 'prosemirror-state'
import { toMarkdown } from '../collab/markdown'
import { lineBreak, schema } from './editor-schema'

describe('text schema', () => {
  it('holds only what Markdown can express', () => {
    expect(Object.keys(schema.nodes).sort()).toEqual(
      [
        'blockquote',
        'bullet_list',
        'code_block',
        'doc',
        'hard_break',
        'heading',
        'horizontal_rule',
        'list_item',
        'ordered_list',
        'paragraph',
        'text',
      ].sort(),
    )
    expect(Object.keys(schema.marks).sort()).toEqual(['code', 'em', 'link', 'strike', 'strong'])
  })
})

describe('typing a new line', () => {
  // With it the browser answers Enter on a phone by putting a newline character into the paragraph, which reads back as a space,
  // where the editor waits for a new block to know Enter was pressed.
  it('leaves the editor a rich text box, so Enter on a phone keyboard starts a new paragraph', () => {
    expect(readFileSync(new URL('../styles.css', import.meta.url), 'utf8')).not.toContain('plaintext-only')
  })

  it('breaks the line inside the paragraph on Shift+Enter, kept as a Markdown hard break', () => {
    const doc = schema.node('doc', null, [schema.node('paragraph', null, [schema.text('onetwo')])])
    let state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, 4) })
    lineBreak(state, (tr) => (state = state.apply(tr)))
    expect(state.doc.childCount).toBe(1)
    expect(toMarkdown(state.doc)).toBe('one\\\ntwo')
  })
})

