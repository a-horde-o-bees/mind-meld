import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { HistoryDefaultFields, ProfileFields, StorageFigures } from './Settings'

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

describe('the profile in settings', () => {
  const markup = renderToStaticMarkup(<ProfileFields name="Ana" email="ana@example.com" onRename={async () => {}} />)

  it('shows the name as text with Edit, and the email as text with nothing to change', () => {
    expect(markup).toContain('<span class="field__value">Ana</span><span class="field__actions"><button type="button" class="button">Edit</button>')
    expect(markup).toContain('<span class="settings__email">ana@example.com</span>')
    expect(markup).not.toContain('<input')
    expect([...markup.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1])).toEqual(['Edit'])
  })
})

describe("the account's default history in settings", () => {
  const markup = renderToStaticMarkup(<HistoryDefaultFields days={30} onSave={async () => {}} />)

  it('shows the number as text with Edit, and nothing that goes back to a default or names a recommended number', () => {
    expect(markup).toContain('<span class="field__value">Keep history for 30 days.</span>')
    expect([...markup.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1])).toEqual(['Edit'])
    expect(markup).not.toMatch(/reset|recommended/i)
  })
})
