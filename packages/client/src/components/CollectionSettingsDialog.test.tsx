import { isValidElement, type FormEvent, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Collection, Role } from '../lib/collections'
import { CollectionSettingsDialog, NameForm, nameToSave } from './CollectionSettingsDialog'
import { CollectionActions, CollectionHeading } from './Sidebar'

const collection = (role: Role): Collection => ({ id: 'c1', name: 'Household', role, personal: false, order: null })
const self = { id: 'u-ana', name: 'Ana', email: 'ana@example.com', image: null }

const dialog = (role: Role) =>
  renderToStaticMarkup(
    <CollectionSettingsDialog
      collection={collection(role)}
      self={self}
      documents={0}
      onRename={async () => {}}
      onClose={() => {}}
      onLeft={() => {}}
    />,
  )

const actions = (writable: boolean, manageable: boolean) =>
  renderToStaticMarkup(
    <CollectionActions writable={writable} manageable={manageable} onSettings={() => {}} onFreeStorage={() => {}} onDelete={() => {}} />,
  ).replace(/<\/button>/g, '\n').replace(/<[^>]+>/g, '').trim().split('\n')

/** The first element of `type` in what a component without hooks returned. */
function find(node: ReactNode, type: string): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, type)
      if (found) return found
    }
    return null
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return null
  if (node.type === type) return node as ReactElement<Record<string, unknown>>
  return find(node.props.children, type)
}

describe("a shared collection's menu", () => {
  it('offers its settings, and no longer Share or Rename, to an editor', () => {
    expect(actions(true, true)).toEqual(['Settings', 'Free up storage', 'Delete collection'])
  })

  it('offers its settings to a reader too', () => {
    expect(actions(false, false)).toEqual(['Settings'])
  })
})

describe("a collection's name in the sidebar", () => {
  it('only shows and hides its documents, and starts no rename on a double-click', () => {
    const heading = CollectionHeading({ name: 'Household', collapsed: false, onToggle: () => {} })
    expect(heading.props).not.toHaveProperty('onDoubleClick')
    expect(heading.props).not.toHaveProperty('title')
    expect(renderToStaticMarkup(heading)).not.toMatch(/rename/i)
  })
})

describe("a collection's settings", () => {
  it('are titled with its name and hold its name, its members and its change history, in that order', () => {
    const markup = dialog('editor')
    expect(markup).toContain('aria-label="Settings for Household"')
    expect(markup).toContain('<h2>Settings for “Household”</h2>')
    expect([...markup.matchAll(/<h3>([^<]*)<\/h3>/g)].map((match) => match[1])).toEqual(['Name', 'Members', 'Change history'])
  })

  it('give an editor a field holding the name, with nothing to save until it changes', () => {
    const markup = dialog('editor')
    expect(markup).toMatch(/<input aria-label="Collection name" value="Household"\/>/)
    expect(markup).toMatch(/<button type="submit" class="button button--primary" disabled="">Save<\/button>/)
  })

  it('show a reader the name as text, with no field and no Save', () => {
    const markup = dialog('reader')
    expect(markup).toContain('<h3>Name</h3><p>Household</p>')
    expect(markup).not.toContain('aria-label="Collection name"')
    expect(markup).not.toContain('>Save<')
  })
})

describe('saving a new name for a collection', () => {
  it('is offered only for a name that is not empty and not the current one, trimmed', () => {
    expect(nameToSave('Household', 'Household')).toBeNull()
    expect(nameToSave('  Household ', 'Household')).toBeNull()
    expect(nameToSave('   ', 'Household')).toBeNull()
    expect(nameToSave(' Home ', 'Household')).toBe('Home')
  })

  it('enables Save once the name has changed', () => {
    const markup = renderToStaticMarkup(<NameForm name="Household" draft="Home" onDraft={() => {}} onSave={() => {}} />)
    expect(markup).not.toContain('disabled')
  })

  it('sends a changed name to the rename, and nothing for an unchanged one', () => {
    const submit = (draft: string, onSave: (name: string) => void) => {
      const form = find(NameForm({ name: 'Household', draft, onDraft: () => {}, onSave }), 'form')!
      ;(form.props.onSubmit as (event: Pick<FormEvent, 'preventDefault'>) => void)({ preventDefault: () => {} })
    }
    const onSave = vi.fn()
    submit(' Home ', onSave)
    expect(onSave).toHaveBeenCalledExactlyOnceWith('Home')
    onSave.mockClear()
    submit('Household', onSave)
    submit('', onSave)
    expect(onSave).not.toHaveBeenCalled()
  })
})
