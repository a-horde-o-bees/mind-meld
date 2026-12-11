import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Every module the Worker's source and tests import, by the name each import gives it.
const imported = ['../src/', './']
  .map((dir) => new URL(dir, import.meta.url))
  .flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.[cm]?[jt]s$/.test(file))
      .map((file) => readFileSync(new URL(file, dir), 'utf8')),
  )
  .flatMap((source) => [...source.matchAll(/\b(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g)].map((found) => found[1]!))

describe('what the Worker is built from', () => {
  it('takes nothing from the client app: the document layer comes from its own package', () => {
    // Proof the scan finds imports, so an empty answer is not a pass.
    expect(imported).toContain('@mind-meld/document/collab/operations')
    expect(imported.filter((name) => name === '@mind-meld/client' || name.startsWith('@mind-meld/client/'))).toEqual([])
  })
})
