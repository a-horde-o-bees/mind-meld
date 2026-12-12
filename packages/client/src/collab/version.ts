import { createContext, useContext } from 'react'
import type * as Y from 'yjs'
import type { Outcome } from '@mind-meld/document/lib/schedule'
import type { NamedWriter } from './highlights'
import { placeKey } from '@mind-meld/document/collab/reading'
import type { Field, RecordItem } from '@mind-meld/document/collab/records'

/**
 * The changeset a document is being shown at. What it changed is told apart by
 * holding the document as it stood just before it beside the one on screen.
 */
export interface Version {
  before: Y.Doc
  writer: NamedWriter | null
  /** The colour the writer's changes show in. */
  hue: number
  at: number
  /** What the changeset changed, each as `record|field` with either left empty: a field alone is a change to the structure, as is a key of `structure-diff.ts`. */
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
 * each after the record it stood after, those the changeset deleted. `exists`
 * says whether a record is still anywhere in the document, since one moved to
 * another list is not gone.
 */
export function withGone(now: RecordItem[], before: RecordItem[], exists: (id: string) => boolean): { records: RecordItem[]; gone: ReadonlySet<string> } {
  const gone = new Set(before.filter((record) => !exists(record.id)).map((record) => record.id))
  if (gone.size === 0) return { records: now, gone: NONE }
  const here = new Set(now.map((record) => record.id))
  // What was deleted, by the record still here that it stood after: null for those that stood before them all.
  const after = new Map<string | null, RecordItem[]>()
  let last: string | null = null
  for (const record of before) {
    if (gone.has(record.id)) after.set(last, [...(after.get(last) ?? []), record])
    else if (here.has(record.id)) last = record.id
  }
  const merged = [...(after.get(null) ?? []), ...now.flatMap((record) => [record, ...(after.get(record.id) ?? [])])]
  // The two copies key their records apart, so each is keyed again by where it now stands.
  return { records: merged.map((record, index) => ({ ...record, order: placeKey(index) })), gone }
}

const NONE: ReadonlySet<string> = new Set()

/** A record as one copy of the document holds it, with what that copy has recorded about its schedules by field id. */
export interface Side {
  record: RecordItem
  outcomes: (field: string) => Outcome[]
}

/** Whether a record holds the same thing in a field in two copies of the document. */
export function sameValue(field: Field, was: Side, now: Side): boolean {
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  if (field.several) {
    const linked = (side: Side) => [...(side.record.links?.[field.id] ?? [])].sort()
    return same(linked(was), linked(now))
  }
  if (field.kind === 'schedule' && !same(was.outcomes(field.id), now.outcomes(field.id))) return false
  return same(was.record.values[field.id], now.record.values[field.id])
}

/**
 * Whether a record stands somewhere else among those of its list that both
 * copies hold: next to a different one, above or below.
 */
export function movedAmong(id: string, before: RecordItem[], now: RecordItem[]): boolean {
  const kept = new Set(now.map((record) => record.id))
  const was = before.filter((record) => kept.has(record.id)).map((record) => record.id)
  const held = new Set(was)
  const is = now.filter((record) => held.has(record.id)).map((record) => record.id)
  const beside = (among: string[]) => {
    const at = among.indexOf(id)
    return at < 0 ? null : [among[at - 1] ?? null, among[at + 1] ?? null]
  }
  const [then, here] = [beside(was), beside(is)]
  return then !== null && here !== null && (then[0] !== here[0] || then[1] !== here[1])
}
