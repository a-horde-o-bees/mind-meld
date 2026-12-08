import { createContext, useContext } from 'react'
import type * as Y from 'yjs'
import { byOrder } from '../lib/fractional'
import type { Author } from './highlights'
import { listLinks, listOutcomes, type Field, type RecordItem } from './records'

/**
 * The changeset a document is being shown at. What it changed is told apart by
 * holding the document as it stood just before it beside the one on screen.
 */
export interface Version {
  before: Y.Doc
  author: Author | null
  /** The colour the author's changes show in. */
  hue: number
  at: number
  /** What the changeset changed, each as `record|field` with either left empty: a field alone is a change to the shape, as is a key of `shape-diff.ts`. */
  changed: ReadonlySet<string>
  /** Open the restoring of one of the changeset's changes: a field of a record, with no field a record it deleted, or with no record a field it removed. Left out where nothing can be restored. */
  pick?: (record: string | null, field: string | null) => void
}

const Shown = createContext<Version | null>(null)

export const VersionProvider = Shown.Provider

/** The changeset on screen, or null when the document on screen is the live one. */
export function useVersion(): Version | null {
  return useContext(Shown)
}

/**
 * One list's records as a version shows them: those in it now, and among them,
 * where they stood, those the changeset deleted. `exists` says whether a record
 * is still anywhere in the document, since one moved to another list is not gone.
 */
export function withGone(now: RecordItem[], before: RecordItem[], exists: (id: string) => boolean): { records: RecordItem[]; gone: ReadonlySet<string> } {
  const gone = before.filter((record) => !exists(record.id))
  if (gone.length === 0) return { records: now, gone: NONE }
  return { records: [...now, ...gone].sort(byOrder), gone: new Set(gone.map((record) => record.id)) }
}

const NONE: ReadonlySet<string> = new Set()

/** Whether a record holds the same thing in a field in two copies of the document. */
export function sameValue(field: Field, record: string, was: { doc: Y.Doc; record: RecordItem }, now: { doc: Y.Doc; record: RecordItem }): boolean {
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  if (field.kind === 'relation') {
    const linked = (doc: Y.Doc) =>
      listLinks(doc, field.id)
        .filter((link) => link.from === record)
        .map((link) => link.to)
        .sort()
    return same(linked(was.doc), linked(now.doc))
  }
  if (field.kind === 'schedule' && !same(listOutcomes(was.doc, field.id, record), listOutcomes(now.doc, field.id, record))) return false
  return same(was.record.values[field.id], now.record.values[field.id])
}
