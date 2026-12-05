import { describe, expect, it } from 'vitest'
import { schema } from './editor-schema'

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
