import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Updated } from './DocumentMenu'

describe('a document’s menu, saying when it last changed', () => {
  it('shows no line while it has no answer, or none could be had', () => {
    expect(renderToStaticMarkup(<Updated at={null} />)).toBe('')
  })

  it('shows how long ago its latest change was once answered', () => {
    expect(renderToStaticMarkup(<Updated at={Date.now() - 3 * 60 * 60_000} />)).toBe('<div class="menu__hint">Updated 3 hours ago</div>')
  })
})
