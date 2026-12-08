/**
 * What to ask before a record is deleted, or null when nothing else goes with
 * it. The count is of the records that belong to it directly: what those hold
 * in turn is said, not counted.
 */
export function deletePrompt(title: string, belonging: { direct: number; deeper: boolean }): string | null {
  if (belonging.direct === 0) return null
  const records = belonging.direct === 1 ? 'the 1 record that belongs to it' : `the ${belonging.direct} records that belong to it`
  return `Delete “${title}” and ${records}${belonging.deeper ? ', and everything under them' : ''}?`
}

/** What to ask before a reference field goes back to holding one record, or null when no record loses a link by it. */
export function trimPrompt(name: string, losing: number): string | null {
  if (losing === 0) return null
  const records = losing === 1 ? '1 record points' : `${losing} records point`
  return `${records} at more than one through “${name}”. Each keeps the first and loses the rest. Make it hold one record?`
}
