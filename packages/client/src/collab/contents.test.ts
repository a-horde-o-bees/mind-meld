import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { liftBlock } from '@mind-meld/core/collab/custom-blocks'
import { addBlock } from '@mind-meld/core/collab/blocks'
import { contentsOf } from './contents'
import { deleteDocument, deleteCustomBlock, deleteTemplate } from './deleting'

/** A collection's list with one document, a template saved from it and a custom block, and what was removed beyond the list. */
async function household() {
  const removed: string[] = []
  const contents = contentsOf(new Y.Doc(), {
    id: 'c1',
    writer: 'u1',
    beyond: {
      register: async () => {},
      template: async () => ({ structure: '{}', base: 'table' }),
      remove: async (id) => {
        removed.push(id)
      },
    },
  })
  const [listed] = await contents.change([{ op: 'add_document', title: 'Groceries' }])
  const block = new Y.Doc()
  await contents.change([
    { op: 'save_custom_template', document: listed!.id, title: 'Shopping' },
    { op: 'save_custom_block', block: liftBlock(block, addBlock(block, { kind: 'text', name: 'Notes' }).id).customBlock },
  ])
  return { contents, removed, listed: contents.document(listed!.id)!, template: contents.templates()[0]!, entry: contents.customBlocks()[0]! }
}

describe('deleting from a collection in the app', () => {
  it('asks the questions it always asked, and deletes nothing when the person declines', async () => {
    const { contents, removed, listed, template, entry } = await household()
    const asked: string[] = []
    const decline = (question: string) => {
      asked.push(question)
      return false
    }
    expect(await deleteDocument(contents, listed, decline)).toBe(false)
    expect(await deleteTemplate(contents, template, decline)).toBe(false)
    expect(await deleteCustomBlock(contents, entry, 'Household', decline)).toBe(false)
    expect(asked).toEqual([
      'Delete “Groceries”? This cannot be undone.',
      'Delete the template “Shopping”? Documents made from it stay.',
      'Delete the custom block “Notes” from Household? Copies already placed stay.',
    ])
    expect([contents.documents().length, contents.templates().length, contents.customBlocks().length]).toEqual([1, 1, 1])
    expect(removed).toEqual([])
  })

  it('deletes each once the person agrees, and removes a deleted document’s storage', async () => {
    const { contents, removed, listed, template, entry } = await household()
    const agree = () => true
    expect(await deleteDocument(contents, listed, agree)).toBe(true)
    expect(await deleteTemplate(contents, template, agree)).toBe(true)
    expect(await deleteCustomBlock(contents, entry, 'Household', agree)).toBe(true)
    expect([contents.documents().length, contents.templates().length, contents.customBlocks().length]).toEqual([0, 0, 0])
    expect(removed).toEqual([listed.id])
  })

  // The server is told with a request that fails silently offline, and nothing asks again when the device reconnects.
  it.todo('removes the storage of a document deleted while offline once the device reconnects')
})

// Every module under the client's src, apart from tests, with the source it holds.
const SRC = new URL('../', import.meta.url)
const modules = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split('\\').join('/'))
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .map((file) => ({ file, source: readFileSync(new URL(file, SRC), 'utf8') }))

const DOCUMENT = new URL('../../../core/src/collab/', import.meta.url)
// What reads or writes a collection's list: every function of the list's own module, and those of the custom blocks' that take the list.
const LIST_FUNCTIONS = {
  'collection-list': [...readFileSync(new URL('collection-list.ts', DOCUMENT), 'utf8').matchAll(/^export function (\w+)\(/gm)].map((found) => found[1]!),
  'custom-blocks': [...readFileSync(new URL('custom-blocks.ts', DOCUMENT), 'utf8').matchAll(/^export function (\w+)\(list: Y\.Doc/gm)].map((found) => found[1]!),
}

/** Each module that takes a function reading or writing the list, with the names it takes. */
function listTakers(): Record<string, string[]> {
  const found: Record<string, string[]> = {}
  for (const { file, source } of modules) {
    for (const [, clause, from] of source.matchAll(/\bimport\s+(?!type\s)\{([^}]*)\}\s*from\s*'@mind-meld\/core\/collab\/(collection-list|custom-blocks)'/g)) {
      const names = clause!
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== '' && !name.startsWith('type '))
        .map((name) => name.split(/\s+as\s+/)[0]!)
        .filter((name) => LIST_FUNCTIONS[from as keyof typeof LIST_FUNCTIONS].includes(name))
      if (names.length > 0) found[file] = [...(found[file] ?? []), ...names].sort()
    }
    if (/\.getMap(<[^>]*>)?\('(documents|folders|templates|blocks)'\)/.test(source)) found[file] = [...(found[file] ?? []), 'getMap']
  }
  return found
}

describe("a collection's list in the app", () => {
  it('is read and changed only through its channel, but for the note of when a document last changed', () => {
    // Proof the reading finds the list's functions and the modules that take them, so an empty answer is not a pass.
    expect(LIST_FUNCTIONS['collection-list']).toContain('updateListed')
    expect(LIST_FUNCTIONS['custom-blocks']).toEqual(expect.arrayContaining(['listCustomBlocks', 'saveBlock', 'saveOver', 'deleteCustomBlock']))
    expect(listTakers()).toEqual({
      // The system's own note of when a document last changed, not something a user does.
      'collab/last-edit.ts': ['touchListed'],
      'components/HistoryView.tsx': ['touchListed'],
    })
  })
})

// The routes the online kind of a collection's channel is carried out through, and those it replaced.
const ONLINE_ROUTES = /\/api\/collections|\/history\/(?:discard|sizes)\b/
const ORDERING = /request\('\/api\/collections', 'PATCH'/g

describe("a collection's online side in the app", () => {
  it('is reached only through its channel, but for ordering one’s own collections, an account setting', () => {
    const calling = modules.filter(({ source }) => ONLINE_ROUTES.test(source)).map(({ file }) => file)
    expect(calling.sort()).toEqual(['collab/online.ts', 'lib/collections.ts'])
    // The one mention there is the order of the account's own collections in its sidebar.
    const collections = modules.find(({ file }) => file === 'lib/collections.ts')!.source
    expect(collections.match(/\/api\/collections/g)).toHaveLength(collections.match(ORDERING)?.length ?? -1)
    expect(collections.match(ORDERING)).toHaveLength(1)
  })

  it('moves no document to another collection from the app: the server does, as one online change', () => {
    // A room's own route is how the contents kind registers and removes a document's storage; moving was a PATCH to it.
    const rooms = modules.filter(({ source }) => /\/api\/rooms\//.test(source))
    expect(rooms.length).toBeGreaterThan(0)
    expect(rooms.filter(({ source }) => /'PATCH'/.test(source)).map(({ file }) => file)).toEqual([])
  })
})
