import { vi } from 'vitest'
import type * as Y from 'yjs'

// Every test of restoring, run again with each restore given only what was taken of its version (`take`), the
// whole version in parts of one entry each, as a room hands it over once the version is let go.
vi.mock('./restore', async (original) => {
  const real = await original<typeof import('./restore')>()
  const taken = (version: Y.Doc, wanted: Parameters<typeof real.take>[1][number]) => real.take(version, [wanted], 1)
  return {
    ...real,
    restoreInto: (live: Y.Doc, version: Y.Doc, mark: { id: string; of: number }) => real.restoreInto(live, taken(version, { kind: 'whole' }).whole!, mark),
    recordBlocked: (live: Y.Doc, version: Y.Doc, record: string) => real.recordBlocked(live, taken(version, { kind: 'record', record }).doc, record),
    restoreRecord: (live: Y.Doc, version: Y.Doc, record: string) => {
      const { doc, belongings } = taken(version, { kind: 'record', record })
      return real.restoreRecord(live, doc, record, belongings.get(record))
    },
    fieldBlocked: (live: Y.Doc, version: Y.Doc, record: string, field: string) => real.fieldBlocked(live, taken(version, { kind: 'field', record, field }).doc, record, field),
    restoreField: (live: Y.Doc, version: Y.Doc, record: string, field: string) => real.restoreField(live, taken(version, { kind: 'field', record, field }).doc, record, field),
    removedFieldBlocked: (live: Y.Doc, version: Y.Doc, field: string) => real.removedFieldBlocked(live, taken(version, { kind: 'removed', field }).doc, field),
    restoreRemovedField: (live: Y.Doc, version: Y.Doc, field: string) => real.restoreRemovedField(live, taken(version, { kind: 'removed', field }).doc, field),
  }
})

await import('./restore.test')
