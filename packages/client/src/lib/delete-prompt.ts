/** What a removal takes that someone put there, counted at every depth. */
export interface Loss {
  /** The records that are deleted and hold something, without the record that was named. */
  records: number
  /** How many of those were not named by the removal: they belong to a record that was. */
  belonging: number
  /** The values emptied in records that stay: one for each record and field that held something. */
  values: number
  /** The calculated fields that stay and read from a field that goes, by name. */
  stopped: string[]
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

// What goes besides the thing named, one sentence for each kind of loss.
function consequences(loss: Loss, deleted: (records: string) => string): string[] {
  const said: string[] = []
  if (loss.records > 0) said.push(deleted(count(loss.records, 'filled-in record')))
  if (loss.values > 0) said.push(`${count(loss.values, 'value')} in other records ${loss.values === 1 ? 'points' : 'point'} at what is deleted and ${loss.values === 1 ? 'is' : 'are'} emptied.`)
  return [...said, ...stopped(loss)]
}

function stopped(loss: Loss): string[] {
  if (loss.stopped.length === 0) return []
  const names = loss.stopped.map((name) => `“${name || 'Untitled'}”`).join(', ')
  return [loss.stopped.length === 1 ? `The calculated field ${names} reads from it and stops working.` : `The calculated fields ${names} read from it and stop working.`]
}

/**
 * What to ask before a record is deleted, or null when nothing else that
 * anyone filled in goes with it.
 */
export function deletePrompt(title: string, loss: Loss): string | null {
  const said = consequences(loss, (records) => `${records} that ${loss.records === 1 ? 'belongs' : 'belong'} to it, counted at every depth, ${loss.records === 1 ? 'is' : 'are'} deleted too.`)
  return said.length === 0 ? null : [`Delete “${title}”?`, ...said].join(' ')
}

/** What to ask before a table is deleted. */
export function tablePrompt(name: string, loss: Loss): string {
  const said = consequences(loss, (records) => {
    const elsewhere = loss.belonging === 0 ? '' : `, ${loss.belonging} of them in other tables, belonging to its records`
    return `${records} ${loss.records === 1 ? 'is' : 'are'} deleted${elsewhere}.`
  })
  return [`Delete the table “${name}” and its fields?`, ...(said.length === 0 ? ['Nothing anyone filled in is lost.'] : said)].join(' ')
}

/** What to ask before a field is deleted. */
export function fieldPrompt(name: string, loss: Loss): string {
  const held = loss.values === 0 ? 'No record has anything in it.' : `It is filled in on ${count(loss.values, 'record')}.`
  return [`Delete the field “${name}”?`, held, ...stopped(loss)].join(' ')
}

/** What to ask before a choice is deleted, or null when no record holds it. */
export function choicePrompt(name: string, loss: Loss): string | null {
  if (loss.values === 0) return null
  return `Delete the choice “${name}”? ${count(loss.values, 'record holds', 'records hold')} it and ${loss.values === 1 ? 'is' : 'are'} left without one.`
}

/** What to ask before a reference field goes back to holding one record, or null when no record loses a link by it. */
export function trimPrompt(name: string, loss: Loss): string | null {
  if (loss.values === 0) return null
  return `${count(loss.values, 'record points', 'records point')} at more than one through “${name}”. Each keeps the first and loses the rest. Make it hold one record?`
}

/** What a removal would lose in one line for an agent, or null when it loses nothing anyone filled in. */
export function lossSummary(loss: Loss): string | null {
  const parts = [
    ...(loss.records > 0 ? [`${count(loss.records, 'filled-in record')} deleted`] : []),
    ...(loss.values > 0 ? [`${count(loss.values, 'value')} emptied in records that stay`] : []),
    ...(loss.stopped.length > 0 ? [`calculated fields that stop working: ${loss.stopped.map((name) => name || 'Untitled').join(', ')}`] : []),
  ]
  return parts.length === 0 ? null : parts.join('; ')
}
