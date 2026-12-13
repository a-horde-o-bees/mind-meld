import * as Y from 'yjs'
import { valueOfEntry } from './conflict-entries'

/**
 * Which records and fields a change touched. The app lights them as changes
 * arrive and the history groups a person's changes by them, so both read a
 * change the same way.
 */

export interface NamedWriter {
  id: string
  name: string
}

export interface Glow {
  /** The record changed, or null when the change is to a field itself. */
  record: string | null
  /** The field changed, or null when the change is to a record as a whole. */
  field: string | null
  /** Null when the change came from an editor nobody has been named for. */
  writer: NamedWriter | null
  /** The colour it shows in. */
  hue: number
  at: number
}

const RICH_PREFIX = 'rt|'

/** The spots a transaction changed, as [record, field] pairs. */
export function spotsOf(transaction: Y.Transaction): [string | null, string | null][] {
  const doc = transaction.doc
  const names = new Map<Y.AbstractType<any>, string>()
  for (const [name, type] of doc.share) names.set(type, name)

  const spots: [string | null, string | null][] = []
  for (const [type, keys] of transaction.changed as Map<Y.AbstractType<any>, Set<string | null>>) {
    // The entry a change sits in is the type directly under a top-level one.
    let entry: Y.AbstractType<any> | null = null
    let top: Y.AbstractType<any> = type
    while (top.parent) {
      entry = top
      top = top.parent as Y.AbstractType<any>
    }
    const name = names.get(top)
    if (name === undefined) continue
    const entryId = entry?._item?.parentSub ?? null
    // A top-level type this copy has not read yet is untyped until asked for by
    // name, which is why the maps below are fetched and not taken from `top`.

    if (name.startsWith(RICH_PREFIX)) {
      const [, field, record] = name.split('|')
      if (field && record) spots.push([record, field])
    } else if (name === 'records') {
      if (entryId !== null) {
        for (const key of keys) if (key !== null) spots.push([entryId, key.startsWith('$') ? null : key])
      } else {
        for (const key of keys) if (key !== null && doc.getMap(name).has(key)) spots.push([key, null])
      }
    } else if (name === 'fields') {
      if (entryId !== null) spots.push([null, entryId])
      else for (const key of keys) if (key !== null && doc.getMap(name).has(key)) spots.push([null, key])
    } else if (name === 'choices') {
      const choices = entryId !== null ? [entryId] : [...keys]
      for (const id of choices) {
        const choice = id === null ? undefined : doc.getMap(name).get(id)
        const field = choice instanceof Y.Map ? choice.get('field') : undefined
        if (typeof field === 'string') spots.push([null, field])
      }
    } else if (name === 'links' || name === 'outcomes' || name === 'counts') {
      // Each of these keys its entries by field, then record.
      const entries = entryId !== null ? [entryId] : [...keys]
      for (const key of entries) {
        const [field, record] = (key ?? '').split('|')
        if (field && record) spots.push([record, field])
      }
    } else if (name === 'conflicts') {
      // Only a record's own value in conflict is a spot: a name, configuration or place in conflict is not.
      for (const key of keys) {
        const at = key === null ? null : valueOfEntry(key)
        if (at) spots.push([at.record, at.field])
      }
    }
  }
  return spots
}
