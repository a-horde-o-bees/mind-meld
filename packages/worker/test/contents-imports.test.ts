import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Every module under the Worker's src, with the source it holds.
const SRC = new URL('../src/', import.meta.url)
const modules = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split('\\').join('/'))
  .filter((file) => file.endsWith('.ts'))
  .map((file) => ({ file, source: readFileSync(new URL(file, SRC), 'utf8') }))

const DOCUMENT = new URL('../../document/src/collab/', import.meta.url)
// What reads or writes a collection's list: every function of the list's own module, and those of the saved blocks' that take the list.
const LIST_FUNCTIONS = {
  'collection-list': [...readFileSync(new URL('collection-list.ts', DOCUMENT), 'utf8').matchAll(/^export function (\w+)\(/gm)].map((found) => found[1]!),
  'saved-blocks': [...readFileSync(new URL('saved-blocks.ts', DOCUMENT), 'utf8').matchAll(/^export function (\w+)\(list: Y\.Doc/gm)].map((found) => found[1]!),
}

function listTakers(): Record<string, string[]> {
  const found: Record<string, string[]> = {}
  for (const { file, source } of modules) {
    for (const [, clause, from] of source.matchAll(/\bimport\s+(?!type\s)\{([^}]*)\}\s*from\s*'@mind-meld\/document\/collab\/(collection-list|saved-blocks)'/g)) {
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

describe("a collection's list in the Worker", () => {
  it("is read and changed only through its channel's operations, but for what the system itself notes in it", () => {
    // Proof the reading finds the list's functions and the modules that take them, so an empty answer is not a pass.
    expect(LIST_FUNCTIONS['collection-list']).toContain('touchListed')
    expect(LIST_FUNCTIONS['saved-blocks']).toEqual(expect.arrayContaining(['listSaved', 'saveBlock', 'recordSavers']))
    expect(listTakers()).toEqual({
      // When a document last changed, which the system notes and no user does.
      'agent.ts': ['touchListed'],
      // Who saved each saved block, which only the collection's room records, from who sent it.
      'saved-savers.ts': ['recordSavers', 'savedTouched'],
    })
  })
})
