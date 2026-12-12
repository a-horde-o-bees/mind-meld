import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// What a module takes from the document package, by the names it imports.
const taken = (file: string): string[] => {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  return [...source.matchAll(/import\s*\{([^}]*)\}\s*from '@mind-meld\/document\/[^']+'/g)]
    .flatMap((found) => found[1]!.split(','))
    .map((name) => name.trim().replace(/^type\s+/, ''))
    .filter((name) => name !== '')
}

const writes = (names: string[]) => names.filter((name) => /^(add|set|change|delete|remove|move|rename|place|replace|save|clear|settle|apply|restore|adopt|touch|update)[A-Z]/.test(name))

// A collection's list names its documents and keeps its saved blocks. It is not a document and has no channel.
const LIST_WRITES = ['adoptListed', 'deleteSaved', 'saveBlock', 'saveOver', 'touchListed', 'updateListed']

describe('the calls an agent makes of a room', () => {
  it('change a document only through the channel: they take nothing else from the typed layer that writes one', () => {
    const names = taken('../src/agent.ts')
    // Proof the import was found, so an empty answer is not a pass.
    expect(names).toContain('applyChanges')
    expect(writes(names).filter((name) => name !== 'applyChanges').sort()).toEqual(LIST_WRITES)
  })
})

// What the Worker's modules take from the module that fills a document, by name; a module taken whole counts as all of it.
const SRC = new URL('../src/', import.meta.url)
const fromFills = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts'))
  .flatMap((file) => {
    const source = readFileSync(new URL(file, SRC), 'utf8')
    const named = [...source.matchAll(/(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'@mind-meld\/document\/collab\/templates'/g)].flatMap((found) =>
      found[1]!.split(',').map((name) => name.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!),
    )
    const whole = /(?:import|export)\s+\*[^']*'@mind-meld\/document\/collab\/templates'/.test(source) ? ['*'] : []
    return [...named, ...whole].filter((name) => name !== '')
  })

describe('filling a document directly, which is done only as it is made', () => {
  it('is not reached from the Worker: it takes nothing that fills a document', () => {
    // Proof the scan finds what the Worker takes from templates, so an empty answer is not a pass.
    expect(fromFills).toContain('TEMPLATES')
    expect(fromFills.filter((name) => ['*', 'applyTemplate', 'applyTemplateStructure', 'seedCopy'].includes(name))).toEqual([])
  })
})
