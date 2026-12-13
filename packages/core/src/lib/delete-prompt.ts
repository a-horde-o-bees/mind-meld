import type { Consequence } from '../collab/consequences'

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

/** The last editor leaving a collection deletes it: what they are told, and asked to accept. */
export const LAST_EDITOR_LEAVING =
  'You are the last editor. Leaving deletes this collection and its documents for all its members. Make another member an editor first, or leave and delete it.'

const days = (n: number) => count(n, 'day')

/** What an online change does beyond what it names, or null for any other change. */
function onlineSaid(said: Consequence): string | null {
  const name = `“${said.of.name || 'Untitled'}”`
  switch (said.op) {
    case 'delete_collection':
      return `deleting the collection ${name}: ${count(said.documents ?? 0, 'document')} deleted with it for all its members, for good`
    case 'remove_member':
      return LAST_EDITOR_LEAVING
    case 'discard_history':
      return `discarding the history of ${name} made before ${new Date(said.before ?? 0).toISOString()}: it cannot be brought back`
    case 'keep_history':
      return `keeping history for ${days(said.keeps?.days ?? 0)} instead of ${days(said.keeps?.was ?? 0)}: what is older is discarded for good, for ${name} and every document in it`
    default:
      return null
  }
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

const quoted = (names: string[]) => names.map((name) => `“${name || 'Untitled'}”`).join(', ')
const be = (n: number) => (n === 1 ? 'is' : 'are')

const lossIn = (said: Consequence): Loss => ({ records: said.records ?? 0, belonging: said.belonging ?? 0, values: said.emptied ?? 0, stopped: said.stopped ?? [] })

function lackingSaid(said: Consequence): string[] {
  const left = said.lacking ?? []
  if (left.length === 0) return []
  return [left.length === 1 ? `The block ${quoted(left)} uses it and is left lacking it.` : `The blocks ${quoted(left)} use it and are left lacking it.`]
}

// What a change to a field does to the values already in it, one sentence for each.
function fieldSaid(said: Consequence): string[] {
  const n = (count: number | undefined) => count ?? 0
  const unfit = n(said.unfit)
  const trimmed = n(said.trimmed)
  const unpointed = n(said.unpointed)
  const { required = 0, unique = 0, limits = 0 } = said.flagged ?? {}
  return [
    ...(unfit > 0 ? [`${count(unfit, 'value does', 'values do')} not fit its new type. ${unfit === 1 ? 'It is' : 'They are'} kept, and flagged in the table until a user enters a value that fits or discards ${unfit === 1 ? 'it' : 'them'}.`] : []),
    ...(trimmed > 0 ? [`${count(trimmed, 'record points', 'records point')} at more than one through it. Each keeps the first and loses the rest.`] : []),
    ...(unpointed > 0 ? [`${count(unpointed, 'record points', 'records point')} at a record of the table it pointed at before, and ${be(unpointed)} left empty.`] : []),
    ...(required > 0 ? [`${count(required, 'record has', 'records have')} nothing in it and ${be(required)} flagged.`] : []),
    ...(unique > 0 ? [`${count(unique, 'record shares', 'records share')} a value with another and ${be(unique)} flagged.`] : []),
    ...(limits > 0 ? [`${count(limits, 'value breaks', 'values break')} its limits and ${be(limits)} flagged.`] : []),
    ...stopped(lossIn(said)),
    ...lackingSaid(said),
  ]
}

/** What to ask a person before one change is made, in words that say everything it does beyond itself. */
export function consequenceQuestion(said: Consequence): string {
  const name = said.of.name || 'Untitled'
  switch (said.op) {
    case 'delete_record':
      return deletePrompt(name, lossIn(said)) ?? `Delete “${name}”?`
    case 'delete_table':
      return [tablePrompt(name, lossIn(said)), ...lackingSaid(said)].join(' ')
    case 'delete_field':
      return [fieldPrompt(name, lossIn(said)), ...lackingSaid(said)].join(' ')
    case 'delete_choice':
      return [choicePrompt(name, lossIn(said)) ?? `Delete the choice “${name}”? No record holds it.`, ...lackingSaid(said)].join(' ')
    case 'delete_block': {
      const inside = said.inside ?? 0
      const more = inside === 0 ? '' : inside === 1 ? ' and the block inside it' : ` and the ${inside} blocks inside it`
      const openers = said.openedBy ?? []
      const opened = openers.length === 0 ? [] : [`The rows of ${quoted(openers)} open it, and open nothing once it is deleted.`]
      return [`Delete the block “${name}”${more}? The records stay.`, ...opened].join(' ')
    }
    case 'change_field': {
      const only = Object.keys(said).filter((key) => !['change', 'op', 'of'].includes(key))
      if (only.length === 1 && only[0] === 'trimmed') return trimPrompt(name, lossIn({ ...said, emptied: said.trimmed })) ?? ''
      return [`Change the field “${name}”?`, ...fieldSaid(said)].join(' ')
    }
    case 'place_block':
      return said.replaced === 'again'
        ? 'Place this copy again, wired? What was changed in it since it was placed is lost. The records stay.'
        : 'Replace this block with the newer version? What was changed in this copy since it was placed is lost. The records stay.'
    default:
      return `Make this change to “${name}”?`
  }
}

/** What to ask a person before an action is made, with everything every change of it does beyond itself. */
export function question(consequences: Consequence[]): string {
  return consequences.map(consequenceQuestion).join(' ')
}

/** What one change does beyond itself, in a line for an agent. */
export function consequenceSaid(said: Consequence): string {
  const online = onlineSaid(said)
  if (online !== null) return online
  const name = `“${said.of.name || 'Untitled'}”`
  const lead =
    said.op === 'place_block'
      ? said.replaced === 'again'
        ? `placing the copy ${name} again`
        : `replacing the copy ${name} with the newer version of its custom block`
      : said.op === 'change_field'
        ? `changing the field ${name}`
        : `deleting the ${said.of.kind} ${name}`
  const { required = 0, unique = 0, limits = 0 } = said.flagged ?? {}
  const parts = [
    ...(said.records ? [`${count(said.records, 'filled-in record')} deleted${said.op === 'delete_table' && said.belonging ? `, ${said.belonging} of them in other tables` : ''}`] : []),
    ...(said.emptied ? [`${count(said.emptied, 'value')} emptied in records that stay`] : []),
    ...(said.unfit ? [`${count(said.unfit, 'value')} no longer fitting its kind, kept and flagged`] : []),
    ...(said.trimmed ? [`${count(said.trimmed, 'record')} keeping only the first record ${said.trimmed === 1 ? 'it points' : 'they point'} at`] : []),
    ...(said.unpointed ? [`${count(said.unpointed, 'value')} pointing into the table it pointed at before, left empty`] : []),
    ...(required > 0 ? [`${count(required, 'record')} flagged for having nothing in it`] : []),
    ...(unique > 0 ? [`${count(unique, 'record')} flagged for sharing a value with another`] : []),
    ...(limits > 0 ? [`${count(limits, 'value')} flagged for breaking its limits`] : []),
    ...(said.stopped?.length ? [`calculated fields that stop working: ${said.stopped.map((name) => name || 'Untitled').join(', ')}`] : []),
    ...(said.lacking?.length ? [`blocks left lacking it: ${said.lacking.join(', ')}`] : []),
    ...(said.inside ? [`${count(said.inside, 'block')} inside it deleted too`] : []),
    ...(said.openedBy?.length ? [`rows of ${said.openedBy.join(', ')}, which open it, left opening nothing`] : []),
    ...(said.replaced ? ['what was changed in the copy since it was placed is lost'] : []),
    ...(said.op === 'delete_document' ? ['everything in it is deleted with it, for good'] : []),
    ...(said.op === 'delete_custom_template' ? ['documents made from it stay'] : []),
    ...(said.op === 'delete_custom_block' ? ['copies already placed stay'] : []),
  ]
  return `${lead}: ${parts.length > 0 ? parts.join('; ') : 'nothing anyone filled in is lost'}`
}
