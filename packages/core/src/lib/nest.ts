/**
 * Nesting is how a block draws records, never how they are stored: a block
 * names a reference field that points at the records' own table, and each
 * record is drawn under the one it points at through it.
 */

import { unsettledIn } from './unsettled'

export interface Nestable {
  id: string
  values: Record<string, unknown>
  conflicts?: Record<string, { value: unknown }[]>
  unsettled?: string[]
}

export type Nested<T> = T & {
  /** The record this one is drawn under, or null at the top. */
  under: string | null
  /**
   * On the record a loop is drawn from: the record it points at, under which
   * a pointer back to it stands where the circle closes.
   */
  closes: string | null
  /** On a record whose value in the field it nests by is unsettled: placed neither under a record nor at the top, with what is under it staying there. */
  unplaced?: true
}

/**
 * Records placed under the ones they point at through `field`, in the order
 * given. A record that points at one not among them stands at the top, since
 * a block may hold only some of a table. Records that point at each other in
 * a circle have no top, so the circle is drawn from its first record.
 */
export function nest<T extends Nestable>(records: T[], field: string | null | undefined): Nested<T>[] {
  const known = new Set(records.map((record) => record.id))
  const above = new Map<string, string | null>()
  const unplaced = new Set<string>()
  for (const record of records) {
    if (field && unsettledIn(record, field)) unplaced.add(record.id)
    const value = field ? record.values[field] : null
    above.set(record.id, typeof value === 'string' && known.has(value) ? value : null)
  }
  const below = new Map<string, string[]>()
  for (const record of records) {
    const parent = above.get(record.id)!
    if (parent !== null) below.set(parent, [...(below.get(parent) ?? []), record.id])
  }
  const placed = new Set<string>()
  const place = (from: string) => {
    const queue = [from]
    while (queue.length > 0) {
      const id = queue.pop()!
      if (placed.has(id)) continue
      placed.add(id)
      queue.push(...(below.get(id) ?? []))
    }
  }
  for (const record of records) if (above.get(record.id) === null) place(record.id)

  // What is left hangs from a circle. Each is walked up to its circle, which is drawn from its first record as given.
  const at = new Map(records.map((record, index) => [record.id, index]))
  const lifted = new Set<string>()
  for (const record of records) {
    if (placed.has(record.id)) continue
    const trail: string[] = []
    let current = record.id
    while (!trail.includes(current)) {
      trail.push(current)
      current = above.get(current)!
    }
    const first = trail.slice(trail.indexOf(current)).reduce((earliest, id) => (at.get(id)! < at.get(earliest)! ? id : earliest))
    lifted.add(first)
    place(first)
  }
  return records.map((record) => ({
    ...record,
    under: lifted.has(record.id) ? null : above.get(record.id)!,
    closes: lifted.has(record.id) ? above.get(record.id)! : null,
    ...(unplaced.has(record.id) ? { unplaced: true as const } : {}),
  }))
}

/** One nested record as a line, with where it stands. */
export interface OutlineRow<T> {
  record: Nested<T>
  depth: number
  /** Position among the records under the same one. */
  index: number
  /** Its place among its siblings at each depth, counted from 1 and ending with its own: what it is numbered by. */
  path: number[]
  siblings: Nested<T>[]
  /** The records already above this one that point at it: where a circle closes, each is named and not drawn again. */
  closing: Nested<T>[]
}

/**
 * Nested records flattened top to bottom, each straight before what stands
 * under it. A record whose parent is not among them starts a branch at the
 * top, since what is shown may be only some of a table. `compare` orders the
 * records under one parent among themselves.
 */
export function outline<T extends { id: string }>(records: Nested<T>[], compare?: (a: T, b: T) => number): OutlineRow<T>[] {
  const under = new Map<string | null, Nested<T>[]>()
  const closing = new Map<string, Nested<T>[]>()
  const known = new Set(records.map((record) => record.id))
  for (const record of records) {
    const key = record.under !== null && known.has(record.under) ? record.under : null
    under.set(key, [...(under.get(key) ?? []), record])
    if (record.closes !== null) closing.set(record.closes, [...(closing.get(record.closes) ?? []), record])
  }
  if (compare) for (const siblings of under.values()) siblings.sort(compare)
  const rows: OutlineRow<T>[] = []
  const walk = (parent: string | null, above: number[]) => {
    const siblings = under.get(parent) ?? []
    siblings.forEach((record, index) => {
      const path = [...above, index + 1]
      rows.push({ record, depth: above.length, index, path, siblings, closing: closing.get(record.id) ?? [] })
      walk(record.id, path)
    })
  }
  walk(null, [])
  return rows
}

export interface Level<T> {
  /** The record whose records are on show, or null at the top. */
  at: Nested<T> | null
  /** The records stepped through to reach it, from the top down, ending with `at`. */
  trail: Nested<T>[]
  /** The records that stand straight under it. */
  rows: Nested<T>[]
  /** The records on the trail that point at it: where a circle closes, each leads back up and is not shown again. */
  back: Nested<T>[]
}

/**
 * One level of nested records: those straight under the record `at`, or those
 * at the top. A record that is not among them, such as one deleted while its
 * level was on show, leaves the top on show.
 */
export function level<T extends { id: string }>(records: Nested<T>[], at: string | null): Level<T> {
  const byId = new Map(records.map((record) => [record.id, record]))
  const found = at === null ? null : (byId.get(at) ?? null)
  const trail: Nested<T>[] = []
  for (let each = found; each; each = each.under === null ? null : (byId.get(each.under) ?? null)) trail.unshift(each)
  return {
    at: found,
    trail,
    rows: records.filter((record) => record.under === (found?.id ?? null)),
    back: found ? records.filter((record) => record.closes === found.id) : [],
  }
}

/** Every record drawn anywhere under each record, by that record's id. */
export function below<T extends { id: string }>(records: Nested<T>[]): Map<string, Nested<T>[]> {
  const byId = new Map(records.map((record) => [record.id, record]))
  const all = new Map<string, Nested<T>[]>()
  for (const record of records) {
    for (let above = record.under === null ? undefined : byId.get(record.under); above; above = above.under === null ? undefined : byId.get(above.under)) {
      all.set(above.id, [...(all.get(above.id) ?? []), record])
    }
  }
  return all
}
