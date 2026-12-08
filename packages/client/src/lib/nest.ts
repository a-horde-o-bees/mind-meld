/**
 * Nesting is how a block draws records, never how they are stored: a block
 * names a reference field that points at the records' own table, and each
 * record is drawn under the one it points at through it.
 */

export interface Nestable {
  id: string
  values: Record<string, unknown>
}

export type Nested<T> = T & {
  /** The record this one is drawn under, or null at the top. */
  under: string | null
  /**
   * On the record a loop is drawn from: the record it points at, under which
   * a pointer back to it stands where the circle closes.
   */
  closes: string | null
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
  for (const record of records) {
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
  return records.map((record) => ({ ...record, under: lifted.has(record.id) ? null : above.get(record.id)!, closes: lifted.has(record.id) ? above.get(record.id)! : null }))
}
