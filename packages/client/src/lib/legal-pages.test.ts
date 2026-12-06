import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const page = (name: string) => readFileSync(new URL(`../../public/${name}.html`, import.meta.url), 'utf8')
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

// Google's consent screen is configured with these addresses, so the files
// that answer them and the links to them are part of the app's interface.
describe('legal pages', () => {
  it.each(['privacy', 'terms'])('/%s is a page of its own that names the operator and a contact', (name) => {
    const html = page(name)
    expect(html).toContain('A Horde o Bees')
    expect(html).toContain('mailto:support@ahordeobees.com')
    expect(html).not.toContain('<script')
  })

  it('links the two pages to each other', () => {
    expect(page('privacy')).toContain('href="/terms"')
    expect(page('terms')).toContain('href="/privacy"')
  })

  // What the policy says a person can do themselves has to be where it says it is.
  it('points at the account dialog for deleting an account and revoking agent apps', () => {
    const label = 'Account and agent apps'
    expect(page('privacy')).toContain(label)
    expect(page('terms')).toContain(label)
    expect(source('../components/Sidebar.tsx')).toContain(label)
    const dialog = source('../components/AccountDialog.tsx')
    expect(dialog).toContain('Delete account')
    expect(dialog).toContain('Revoke')
  })

  it('is linked from the sign-in page', () => {
    const screens = source('../components/AuthScreens.tsx')
    expect(screens).toContain('href="/privacy"')
    expect(screens).toContain('href="/terms"')
  })
})
