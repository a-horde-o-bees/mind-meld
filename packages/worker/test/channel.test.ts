import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// What a module takes from the typed layer, by the names it imports.
const taken = (file: string): string[] => {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const found = /import\s*\{([^}]*)\}\s*from '\.\/typed-layer'/.exec(source)
  return (found?.[1] ?? '').split(',').map((name) => name.trim().replace(/^type\s+/, '')).filter((name) => name !== '')
}

const writes = (names: string[]) => names.filter((name) => /^(add|set|change|delete|remove|move|rename|place|replace|keep|clear|settle|flag|apply|restore|adopt|touch|update)[A-Z]/.test(name))

// A collection's index lists its documents and keeps its saved blocks. It is not a document and has no channel.
const INDEX_WRITES = ['adoptItem', 'deleteKept', 'keepBlock', 'keepOver', 'touchItem', 'updateItem']

describe('the calls an agent makes of a room', () => {
  it('change a document only through the channel: they take nothing else from the typed layer that writes one', () => {
    const names = taken('../src/agent.ts')
    // Proof the import was found, so an empty answer is not a pass.
    expect(names).toContain('applyChanges')
    expect(writes(names).filter((name) => name !== 'applyChanges').sort()).toEqual(INDEX_WRITES)
  })
})
