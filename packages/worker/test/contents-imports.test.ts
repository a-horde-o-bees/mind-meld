import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Every module under the Worker's src, with the source it holds.
const SRC = new URL('../src/', import.meta.url)
const modules = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split('\\').join('/'))
  .filter((file) => file.endsWith('.ts'))
  .map((file) => ({ file, source: readFileSync(new URL(file, SRC), 'utf8') }))

const DOCUMENT = new URL('../../core/src/collab/', import.meta.url)
// What reads or writes a collection's list: every function of the list's own module, and those of the custom blocks' that take the list.
const LIST_FUNCTIONS = {
  'collection-list': [...readFileSync(new URL('collection-list.ts', DOCUMENT), 'utf8').matchAll(/^export function (\w+)\(/gm)].map((found) => found[1]!),
  'custom-blocks': [...readFileSync(new URL('custom-blocks.ts', DOCUMENT), 'utf8').matchAll(/^export function (\w+)\(list: Y\.Doc/gm)].map((found) => found[1]!),
}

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

describe("a collection's list in the Worker", () => {
  it("is read and changed only through its channel's operations, but for what the system itself notes in it", () => {
    // Proof the reading finds the list's functions and the modules that take them, so an empty answer is not a pass.
    expect(LIST_FUNCTIONS['collection-list']).toContain('touchListed')
    expect(LIST_FUNCTIONS['custom-blocks']).toEqual(expect.arrayContaining(['listCustomBlocks', 'saveBlock', 'recordSavers']))
    expect(listTakers()).toEqual({
      // When a document last changed, which the system notes and no user does.
      'agent.ts': ['touchListed'],
      // Who saved each custom block, which only the collection's room records, from who sent it.
      'custom-block-savers.ts': ['customBlocksTouched', 'recordSavers'],
    })
  })
})

// What carries out or reads the online kind of a collection's channel: each change's rule and the reads only made online.
const ONLINE_FUNCTIONS = {
  collections: ['createCollection', 'renameCollection', 'renaming', 'deleteCollection', 'roomsToDelete', 'moveDocument', 'moving', 'storageOfDocuments'],
  members: ['addPerson', 'inviting', 'cancelInvite', 'cancelling', 'setRole', 'settingRole', 'removeMember', 'removing', 'joinCollection', 'joining', 'declineInvite', 'declining', 'listMembers', 'listReceivedInvites'],
  retention: ['setCollectionRetention', 'keeping', 'readCollectionRetention'],
}

/** Each module of the Worker but those that hold the rules, with the online functions it takes. */
function onlineTakers(): Record<string, string[]> {
  const found: Record<string, string[]> = {}
  for (const { file, source } of modules) {
    for (const [, clause, from] of source.matchAll(/\bimport\s+(?!type\s)\{([^}]*)\}\s*from\s*'\.\/(collections|members|retention)'/g)) {
      const names = clause!
        .split(',')
        .map((name) => name.trim().split(/\s+as\s+/)[0]!)
        .filter((name) => ONLINE_FUNCTIONS[from as keyof typeof ONLINE_FUNCTIONS].includes(name))
      if (names.length > 0) found[file] = [...(found[file] ?? []), ...names].sort()
    }
  }
  return found
}

describe("the online kind of a collection's channel in the Worker", () => {
  it('is carried out and read in one module, whoever asks for it', () => {
    // Proof the scan finds the rules' functions, so an empty answer is not a pass.
    for (const [from, names] of Object.entries(ONLINE_FUNCTIONS)) {
      const source = readFileSync(new URL(`${from}.ts`, SRC), 'utf8')
      for (const name of names) expect(source).toMatch(new RegExp(`export async function ${name}\\(`))
    }
    expect(Object.keys(onlineTakers())).toEqual(['online.ts'])
  })
})
