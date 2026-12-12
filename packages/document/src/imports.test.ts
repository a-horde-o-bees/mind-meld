import { readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { describe, expect, it } from 'vitest'

// Every import under src, as the file it is in and the name it gives the module, a relative one resolved against src.
const SRC = new URL('./', import.meta.url)
const imports = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split('\\').join('/'))
  .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
  .flatMap((file) =>
    [...readFileSync(new URL(file, SRC), 'utf8').matchAll(/\b(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g)].map((found) => ({
      file,
      name: found[1]!.startsWith('.') ? posix.join(posix.dirname(file), found[1]!) : found[1]!,
    })),
  )

const outside = ({ name }: { name: string }) =>
  name === '..' || name.startsWith('../') || /^(?:react|react-dom|@mind-meld\/client)(?:\/|$)/.test(name)

describe('the document layer', () => {
  it('takes nothing from React, the browser app or anywhere outside its package', () => {
    // Proof the scan finds imports, a relative one resolved, so an empty answer is not a pass.
    expect(imports).toContainEqual({ file: 'collab/operations.ts', name: 'yjs' })
    expect(imports).toContainEqual({ file: 'collab/operations.ts', name: 'lib/arrange' })
    expect(outside({ name: posix.join('collab', '../../../client/src/collab/hooks') })).toBe(true)
    expect(outside({ name: 'react/jsx-runtime' })).toBe(true)
    expect(imports.filter(outside)).toEqual([])
  })
})
