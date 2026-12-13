import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Collection, Member, Role } from '../lib/collections'
import { shorteningQuestion } from '../lib/retention'
import { CollectionSettingsDialog, HistorySection, MembersTable, parseCollectionName } from './CollectionSettingsDialog'
import { CollectionActions, CollectionHeading } from './Sidebar'

const collection = (role: Role): Collection => ({ id: 'c1', name: 'Household', role, personal: false, order: null })
const PRIVATE: Collection = { id: 'c0', name: 'Private', role: 'editor', personal: true, order: null }
const self = { id: 'u-ana', name: 'Ana', email: 'ana@example.com', image: null }

const dialog = (role: Role | Collection) =>
  renderToStaticMarkup(
    <CollectionSettingsDialog
      collection={typeof role === 'string' ? collection(role) : role}
      self={self}
      documents={0}
      onRename={async () => {}}
      onClose={() => {}}
      onLeft={() => {}}
    />,
  )

const actions = (writable: boolean, manageable: boolean, personal = false) =>
  renderToStaticMarkup(
    <CollectionActions personal={personal} writable={writable} manageable={manageable} onSettings={() => {}} onHistory={() => {}} onFreeStorage={() => {}} onDelete={() => {}} />,
  ).replace(/<\/button>/g, '\n').replace(/<[^>]+>/g, '').trim().split('\n')

describe("a shared collection's menu", () => {
  it('offers its settings and its history beside them, and no longer Share or Rename, to an editor', () => {
    expect(actions(true, true)).toEqual(['Settings', 'History', 'Free up storage', 'Delete collection'])
  })

  it('offers its settings and its history to a reader too', () => {
    expect(actions(false, false)).toEqual(['Settings', 'History'])
  })
})

describe("the Private collection's menu", () => {
  it('offers only its settings and its history', () => {
    expect(actions(true, false, true)).toEqual(['Settings', 'History'])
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

  it('show an editor the name as text with Edit, and no field until Edit is pressed', () => {
    const markup = dialog('editor')
    expect(markup).toContain('<h3>Name</h3><div class="field"><div class="field__row"><span class="field__value">Household</span>')
    expect(markup).toContain('>Edit</button>')
    expect(markup).not.toContain('aria-label="Collection name"')
  })

  it('show a reader the name as text, with no Edit and nothing to save', () => {
    const markup = dialog('reader')
    expect(markup).toContain('<span class="field__value">Household</span></div>')
    expect(markup).not.toContain('>Edit<')
    expect(markup).not.toContain('Save')
  })

  it('end with Close', () => {
    expect(dialog('editor')).toMatch(/<div class="modal__actions"><button type="button" class="button">Close<\/button><\/div>/)
    expect(dialog('editor')).not.toContain('>Done<')
  })

  it('offer editors and readers alike a button of its own to leave', () => {
    for (const role of ['editor', 'reader'] as const) {
      expect(dialog(role)).toMatch(/<div class="members__leave"><button type="button" class="button button--danger"[^>]*>Leave collection<\/button><\/div>/)
    }
  })
})

describe("the Private collection's settings", () => {
  it('are titled with its name and hold only its change history: no name, no members and no Leave', () => {
    const markup = dialog(PRIVATE)
    expect(markup).toContain('<h2>Settings for “Private”</h2>')
    expect([...markup.matchAll(/<h3>([^<]*)<\/h3>/g)].map((match) => match[1])).toEqual(['Change history'])
    expect(markup).not.toContain('Leave')
    expect(markup).not.toContain('Household')
  })
})

describe("a collection's change history in its settings", () => {
  const section = (editable: boolean) =>
    renderToStaticMarkup(<HistorySection name="Household" days={30} editable={editable} onSave={async () => {}} />)

  it('says every document keeps its history that many days, and warns an editor that shortening discards', () => {
    expect(section(true)).toContain('Every document in this collection keeps its history for this many days. Shortening it discards what is older for good.')
    expect(section(false)).toContain('Every document in this collection keeps its history for this many days.</p>')
  })

  it('shows the number as text with Edit for an editor, and no way back to anyone’s default', () => {
    expect(section(true)).toContain('<span class="field__value">Keep history for 30 days.</span>')
    expect([...section(true).matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1])).toEqual(['Edit'])
    expect(section(true)).not.toMatch(/default/i)
  })

  it('shows a reader the number with nothing to change', () => {
    expect(section(false)).toContain('<span class="field__value">Keep history for 30 days.</span>')
    expect(section(false)).not.toContain('<button')
  })
})

describe('shortening how long a collection keeps its history', () => {
  it('asks first, naming the collection and the days, and that what is older goes for good from every document', () => {
    expect(shorteningQuestion('Household', 365, 30)).toBe(
      'Keep history for 30 days instead of 365 days? History older than 30 days is discarded for good, for “Household” and every document in it. It cannot be brought back.',
    )
    expect(shorteningQuestion('Household', 2, 1)).toContain('History older than 1 day is discarded')
  })

  it('asks nothing when the new number keeps as much or more', () => {
    expect(shorteningQuestion('Household', 30, 30)).toBeNull()
    expect(shorteningQuestion('Household', 30, 365)).toBeNull()
  })
})

describe('a new name for a collection', () => {
  it('is what was typed, trimmed, from 1 to 80 characters', () => {
    expect(parseCollectionName(' Home ')).toBe('Home')
    expect(parseCollectionName('   ')).toBeNull()
    expect(parseCollectionName('x'.repeat(80))).toBe('x'.repeat(80))
    expect(parseCollectionName('x'.repeat(81))).toBeNull()
  })
})

describe("a collection's members", () => {
  const member = (userId: string, role: Role, email?: string): Member => ({ userId, name: userId, ...(email ? { email } : {}), image: null, role })
  const table = (editor: boolean) =>
    renderToStaticMarkup(
      <MembersTable
        members={[member('u-ana', 'editor', 'ana@example.com'), member('u-ben', 'reader')]}
        invites={[
          { id: 'i-dee', email: 'dee@example.com', role: 'reader', invitedBy: ['u-ana'] },
          { id: 'i-eve', role: 'editor', invitedBy: ['u-ben', 'u-cal'] },
        ]}
        selfId="u-ana"
        editor={editor}
        onRole={() => {}}
        onRemove={() => {}}
        onInviteRole={() => {}}
        onWithdraw={() => {}}
      />,
    )
  const rows = (editor: boolean) => table(editor).split('<tr>').slice(2)
  const buttons = (editor: boolean) => rows(editor).map((row) => [...row.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]))
  const selects = (editor: boolean) => rows(editor).map((row) => [...row.matchAll(/aria-label="([^"]*)"/g)].map((match) => match[1]))

  it('give an editor Remove on every other member and Withdraw on each invite, and nothing on their own row', () => {
    expect(buttons(true)).toEqual([[], ['Remove'], ['Withdraw'], ['Withdraw']])
  })

  it('give a reader no button and no role to change on any row', () => {
    expect(buttons(false)).toEqual([[], [], [], []])
    expect(selects(false)).toEqual([[], [], [], []])
  })

  it('let an editor change the role every invite offers, whoever sent it', () => {
    expect(selects(true)).toEqual([['Role of u-ana'], ['Role of u-ben'], ['Role offered to dee@example.com'], ['Role offered to Someone invited by u-ben and u-cal']])
  })

  it('show only the addresses the answer carries, a picture labelled by name alone for anyone else, and each other invite as who invited it', () => {
    const shown = table(true)
    expect(shown.match(/[a-z]+@example\.com/g)).toEqual(['ana@example.com', 'ana@example.com', 'dee@example.com', 'dee@example.com'])
    expect(shown).toContain('Someone invited by u-ben and u-cal')
    expect(rows(true).map((row) => /title="([^"]*)"/.exec(row)?.[1])).toEqual(['u-ana (ana@example.com)', 'u-ben', undefined, undefined])
    expect(rows(true)[1]).not.toContain('members__email')
  })
})
