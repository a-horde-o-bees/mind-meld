import { vi } from 'vitest'
import type * as Y from 'yjs'
import type { ChangeContext } from './operations'

// Every test of changes, run again with each version a list restores from given only as what was taken of it for
// that list (`takenFrom`), the whole version in parts of one entry each, as a room hands it over once the version is let go.
vi.mock('./operations', async (original) => {
  const real = await original<typeof import('./operations')>()
  const taking = (changes: unknown, context: ChangeContext = {}): ChangeContext => {
    const { past } = context
    if (!past) return context
    return {
      ...context,
      past: (version) => {
        const found = past(version)
        return found && real.takenFrom(found, version, changes, 1)
      },
    }
  }
  return {
    ...real,
    applyChanges: (doc: Y.Doc, changes: unknown, context?: ChangeContext, accepting?: Parameters<typeof real.applyChanges>[3]) => real.applyChanges(doc, changes, taking(changes, context), accepting),
    whatIf: (doc: Y.Doc, changes: unknown, context?: ChangeContext) => real.whatIf(doc, changes, taking(changes, context)),
  }
})

await import('./operations.test')
