/**
 * A value in conflict is no value until a user settles it. Whatever reads one
 * answers that it is unsettled, worked out on each read from the candidates
 * stored, and whatever reads that answer passes it on rather than picking a
 * candidate or reading it as empty. It spreads no wider than what reads it.
 */

export const UNSETTLED: unique symbol = Symbol('unsettled')
export type Unsettled = typeof UNSETTLED

export const isUnsettled = (value: unknown): value is Unsettled => value === UNSETTLED

/** What stands for something unsettled where only words can be given, as in a record's name. */
export const UNSETTLED_WORDS = 'Unsettled'

/** Whether something holds: yes, no, or unsettled while what it reads is. */
export type Verdict = boolean | Unsettled

/** The records a read could place, and apart from them those it could not, because a value it reads to place them is unsettled. */
export interface Placing<T> {
  placed: T[]
  unplaced: T[]
}

/** What a read needs of a record to tell whether one of its values is unsettled. */
export interface Settling {
  values: Record<string, unknown>
  /** By field id: the values a field in conflict could settle to, a clearing among them as null. */
  conflicts?: Record<string, { value: unknown }[]>
  /** The fields whose value is unsettled: in conflict, or worked out from a value that is. */
  unsettled?: string[]
}

export function unsettledIn(record: Settling, field: string): boolean {
  return record.conflicts?.[field] !== undefined || record.unsettled?.includes(field) === true
}

/**
 * The values a field of a record could hold once settled: its own value
 * alone, the candidates of a conflict, or null when it is unsettled and no
 * candidates are known, as for a value worked out from one in conflict.
 */
export function possibleValues(record: Settling, field: string): unknown[] | null {
  const candidates = record.conflicts?.[field]
  if (candidates) return candidates.map((each) => each.value)
  return record.unsettled?.includes(field) ? null : [record.values[field]]
}

/** A test read over every value a field could hold: true or false when they agree, unsettled when they do not or none are known. */
export function overPossible(record: Settling, field: string, test: (value: unknown) => boolean): Verdict {
  const values = possibleValues(record, field)
  if (values === null) return UNSETTLED
  const results = values.map(test)
  return results.every(Boolean) ? true : results.some(Boolean) ? UNSETTLED : false
}
