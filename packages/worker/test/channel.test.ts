import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// What a module takes from the document package, by the names it imports.
const taken = (file: string): string[] => {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  return [...source.matchAll(/import\s*\{([^}]*)\}\s*from '@mind-meld\/core\/[^']+'/g)]
    .flatMap((found) => found[1]!.split(','))
    .map((name) => name.trim().replace(/^type\s+/, ''))
    .filter((name) => name !== '')
}

const writes = (names: string[]) => names.filter((name) => /^(add|set|change|delete|remove|move|rename|place|replace|save|clear|settle|apply|restore|adopt|touch|update)[A-Z]/.test(name))

// A collection's list changes through its own channel, but for the system's own note of when a document last changed.
const LIST_WRITES = ['touchListed']
// A new document's starting contents, written straight into it as it is made.
const FILLS = ['applyTemplate', 'applyTemplateStructure']

describe('the calls an agent makes of a room', () => {
  it('change a document only through the channel, but for filling a new one: they take nothing else from the typed layer that writes one', () => {
    const names = taken('../src/agent.ts')
    // Proof the import was found, so an empty answer is not a pass.
    expect(names).toContain('applyChanges')
    expect(writes(names).filter((name) => name !== 'applyChanges').sort()).toEqual([...FILLS, ...LIST_WRITES].sort())
  })
})

// What each of the Worker's modules takes from the module that fills a document, by name; a module taken whole counts as all of it.
const SRC = new URL('../src/', import.meta.url)
const fromFills = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts'))
  .flatMap((file) => {
    const source = readFileSync(new URL(file, SRC), 'utf8')
    const named = [...source.matchAll(/(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'@mind-meld\/core\/collab\/templates'/g)].flatMap((found) =>
      found[1]!.split(',').map((name) => name.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!),
    )
    const whole = /(?:import|export)\s+\*[^']*'@mind-meld\/core\/collab\/templates'/.test(source) ? ['*'] : []
    return [...named, ...whole].filter((name) => name !== '').map((name) => `${file.split('\\').join('/')}: ${name}`)
  })

describe('filling a document directly, which is done only as it is made', () => {
  it('is reached in the Worker only by the calls a room answers, which fill a new document with a system template, a structure or a copy and nothing else', () => {
    // Proof the scan finds what the Worker takes from templates, so an empty answer is not a pass.
    expect(fromFills).toContain('agent.ts: TEMPLATES')
    expect(fromFills.filter((taken) => ['*', 'applyTemplate', 'applyTemplateStructure', 'seedCopy'].includes(taken.split(': ')[1]!)).sort()).toEqual(['agent.ts: applyTemplate', 'agent.ts: applyTemplateStructure', 'agent.ts: seedCopy'])
  })
})
