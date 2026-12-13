import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NAME_MAX, NAME_RULE } from '../lib/account'
import { ChooseNameView, NameInput } from './ChooseName'

const view = (error: string | null = null) =>
  renderToStaticMarkup(<ChooseNameView email="ana@example.com" typed="" busy={false} error={error} onType={() => {}} onSave={() => {}} onSignOut={() => {}} />)

describe('the name field of joining and of choosing a name', () => {
  it('cannot be left empty or take more than a name may be', () => {
    const markup = renderToStaticMarkup(<NameInput value="" onChange={() => {}} />)
    expect(markup).toContain('required=""')
    expect(markup).toContain(`maxLength="${NAME_MAX}"`)
    expect(markup).toContain('autoComplete="name"')
  })
})

describe('what an account with no name sees', () => {
  it('is one field for the name, a way to save it and a way to sign out, and nothing of the app', () => {
    const markup = view()
    expect([...markup.matchAll(/<input/g)]).toHaveLength(1)
    expect([...markup.matchAll(/<button[^>]*>([^<]*(?:<!-- -->[^<]*)*)<\/button>/g)].map((match) => match[1]!.replace(/<!-- -->/g, ''))).toEqual([
      'Save name',
      'Not ana@example.com? Sign out',
    ])
    expect(markup).not.toContain('<a ')
    expect(markup).not.toMatch(/sidebar|shell/)
  })

  it('says why a name was refused', () => {
    expect(view(NAME_RULE)).toContain(`<p class="auth__error">${NAME_RULE}</p>`)
  })
})
