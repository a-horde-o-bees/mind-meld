import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { StorageFigures } from './Settings'

const MB = 1024 * 1024
const text = (markup: string) => markup.replace(/<li>/g, '\n').replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'")

describe('the storage figures in settings', () => {
  it('give each collection a line of its own, in the order the server lists them, with no document count', () => {
    const markup = renderToStaticMarkup(
      <StorageFigures
        failed={false}
        usage={{
          collections: [
            { id: 'p', name: 'Private', used: 0, limit: 100 * MB },
            { id: 'w', name: 'Work', used: 12.4 * MB, limit: 100 * MB },
            { id: 'h', name: 'Household', used: 1536, limit: 100 * MB },
          ],
        }}
      />,
    )
    expect(text(markup).split('\n').slice(1)).toEqual(['Private: 0 KB of 100 MB', 'Work: 12 MB of 100 MB', 'Household: 2 KB of 100 MB'])
    expect(markup).not.toMatch(/document(s)?:/i)
  })

  it('offer an editor, and only an editor, the way to free each collection', () => {
    const markup = renderToStaticMarkup(
      <StorageFigures
        failed={false}
        editable={new Set(['w'])}
        usage={{
          collections: [
            { id: 'w', name: 'Work', used: MB, limit: 100 * MB },
            { id: 'r', name: 'Read only', used: MB, limit: 100 * MB },
          ],
        }}
      />,
    )
    expect(text(markup).split('\n').slice(1)).toEqual(['Work: 1 MB of 100 MB Free up storage', 'Read only: 1 MB of 100 MB'])
    expect(markup).toContain('href="#/storage/w"')
  })

  it('show no figure while loading or offline, rather than zeros standing in for what is unknown', () => {
    expect(text(renderToStaticMarkup(<StorageFigures usage={null} failed={false} />))).toContain('Loading…')
    const offline = text(renderToStaticMarkup(<StorageFigures usage={null} failed />))
    expect(offline).toContain('What your collections store could not be loaded. Open settings again once you are online.')
    expect(offline).not.toMatch(/\d/)
  })
})
