import type { CollectionHistoryEntry, CollectionHistoryPage, CollectionHistoryPlace, CollectionHistoryThing, CollectionHistoryDifference, CollectionHistoryPart, ContentsThing } from '@mind-meld/core/collab/collection-history'
import { TOP_OF_COLLECTION } from '@mind-meld/core/collab/collection-history'
import type { OnlineChangeRecord, OnlineChangeRecordCollection, OnlineChangeRecordInvite, Role } from '@mind-meld/core/collab/online'
import { writerName } from '@mind-meld/core/lib/writers'

/**
 * A collection's history as its screen words it: each entry as who made it,
 * when, and each change it made as what was there before beside what
 * replaced it. Nothing here changes the collection.
 */

/** One change of an entry: what it was, and the before and after it shows, null for nothing. */
export interface HistoryRow {
  what: string
  before: string | null
  after: string | null
  /** Said in words where before and after do not say it: where a thing now stands among its neighbours. */
  note?: string
  /** A conflict's candidates, each with who set it; `kept` on the one that stands. */
  candidates?: { value: string; who: string; kept?: true }[]
}

export interface HistoryItem {
  key: string
  who: string
  at: number
  /** Where a day's changes were folded into one entry: when the day's changes began. */
  from?: number
  rows: HistoryRow[]
}

/** The history read so far, with what to call each account it names. */
export interface HistoryRead {
  entries: CollectionHistoryEntry[]
  names: Record<string, string>
  next?: string
}

export const NO_HISTORY_READ: HistoryRead = { entries: [], names: {} }

/** What the history read so far becomes with the next page. */
export function withPage(read: HistoryRead, page: CollectionHistoryPage): HistoryRead {
  return { entries: [...read.entries, ...page.entries], names: { ...read.names, ...page.names }, ...(page.next === undefined ? {} : { next: page.next }) }
}

const THINGS: Record<ContentsThing, string> = { document: 'document', folder: 'folder', template: 'custom template', block: 'custom block' }
const PARTS: Record<CollectionHistoryPart, string> = { name: 'name', icon: 'icon', place: 'place', order: 'place among the others', block: 'contents', structure: 'structure' }
const ROLES: Record<Role, string> = { editor: 'Editor', reader: 'Reader' }

const quoted = (text: string) => `“${text}”`
const placeOf = (place: CollectionHistoryPlace) => place.title ?? TOP_OF_COLLECTION
const wholeOf = (thing: CollectionHistoryThing) => [thing.icon ? `${thing.icon} ${thing.name}` : thing.name, ...(thing.place ? [`in ${placeOf(thing.place)}`] : [])].join(' · ')
const collectionOf = (collection: OnlineChangeRecordCollection) => (collection.name === undefined ? 'another collection' : quoted(collection.name))

function between([before, after]: [string | null, string | null]): string {
  if (before !== null && after !== null) return `Now between ${quoted(before)} and ${quoted(after)}`
  if (before !== null) return `Now last, after ${quoted(before)}`
  if (after !== null) return `Now first, before ${quoted(after)}`
  return 'Now the only one there'
}

function contentsRow(difference: CollectionHistoryDifference, name: (writer: string) => string): HistoryRow {
  const thing = `${THINGS[difference.thing]} ${quoted(difference.name)}`
  switch (difference.change) {
    case 'added':
      return { what: `Added ${thing}`, before: null, after: wholeOf(difference.after) }
    case 'deleted':
      return { what: `Deleted ${thing}`, before: wholeOf(difference.before), after: null }
    case 'renamed':
      return { what: `Renamed ${THINGS[difference.thing]}`, before: difference.before, after: difference.after }
    case 'icon':
      return { what: `Changed the icon of ${thing}`, before: difference.before, after: difference.after }
    case 'moved':
      return { what: `Moved ${thing}`, before: placeOf(difference.before), after: placeOf(difference.after) }
    case 'reordered':
      return { what: `Moved ${thing} within ${placeOf(difference.place)}`, before: null, after: null, note: between(difference.between) }
    case 'saved_over':
      return { what: `Saved over ${thing}`, before: `${difference.before}, as saved before`, after: `${difference.after}, as saved now` }
    case 'left':
      return { what: `Moved ${thing} to ${collectionOf(difference.to)}`, before: wholeOf(difference.before), after: `In ${collectionOf(difference.to)}` }
    case 'arrived':
      return { what: `Moved ${thing} here from ${collectionOf(difference.from)}`, before: `In ${collectionOf(difference.from)}`, after: wholeOf(difference.after) }
    case 'conflict_kept':
      return { what: `Kept a conflict over the ${PARTS[difference.part]} of ${thing}`, before: null, after: null, candidates: difference.candidates.map((each) => ({ value: each.value, who: name(each.by) })) }
    case 'conflict_settled':
      return {
        what: `Settled the conflict over the ${PARTS[difference.part]} of ${thing}`,
        before: null,
        after: difference.kept.value,
        note: `Kept ${name(difference.kept.by)}’s`,
        candidates: difference.candidates.map((each) => ({ value: each.value, who: name(each.by), ...(each.value === difference.kept.value && each.by === difference.kept.by ? { kept: true as const } : {}) })),
      }
  }
}

function invitedOf(invited: OnlineChangeRecordInvite, name: (writer: string) => string): string {
  if ('member' in invited) return name(invited.member)
  return invited.email ?? 'Someone invited'
}

/** Whether an invite is named by who it was for: the member who joined by it, or its address for its sender. */
const known = (invited: OnlineChangeRecordInvite) => 'member' in invited || invited.email !== undefined

function moved(count: number, kind: string): string | null {
  return count === 0 ? null : `${count} ${kind}${count === 1 ? '' : 's'}`
}

function onlineRow(change: OnlineChangeRecord & { titles?: Record<string, string> }, name: (writer: string) => string): HistoryRow {
  switch (change.op) {
    case 'make_collection':
      return { what: 'Made the collection', before: null, after: null }
    case 'rename_collection':
      return { what: 'Renamed the collection', before: change.was, after: change.name }
    case 'keep_history':
      return { what: 'Changed how long history is kept', before: `${change.was} days`, after: `${change.days} days` }
    case 'invite': {
      const who = invitedOf(change.invited, name)
      const whom = known(change.invited) ? who : 'someone'
      return { what: change.again ? `Invited ${whom} again` : `Invited ${whom}`, before: null, after: `${who} · ${ROLES[change.role]}` }
    }
    case 'change_invite_role':
      return { what: known(change.invited) ? `Changed the role offered to ${invitedOf(change.invited, name)}` : 'Changed the role an invite offers', before: ROLES[change.was], after: ROLES[change.role] }
    case 'cancel_invite': {
      const who = invitedOf(change.invited, name)
      return { what: known(change.invited) ? `Withdrew the invite to ${who}` : 'Withdrew an invite', before: `${who} · ${ROLES[change.role]}`, after: null }
    }
    case 'join': {
      const who = invitedOf(change.invited, name)
      return { what: `${who} joined`, before: null, after: `${who} · ${ROLES[change.role]}` }
    }
    case 'decline':
      return { what: `${invitedOf(change.invited, name)} declined the invite`, before: null, after: null }
    case 'change_role':
      return { what: `Changed the role of ${name(change.member)}`, before: ROLES[change.was], after: ROLES[change.role] }
    case 'remove_member': {
      const who = name(change.member)
      return { what: change.member === change.writer ? `${who} left` : `Removed ${who}`, before: `${who} · ${ROLES[change.role]}`, after: null }
    }
    case 'move_document_to':
    case 'move_folder_to': {
      const counted = [moved(change.folders.length, 'folder'), moved(change.documents.length, 'document')].filter((each) => each !== null).join(' and ')
      const titles = [...change.folders, ...change.documents].map((id) => change.titles?.[id]).filter((title): title is string => title !== undefined)
      const what = titles.length > 0 ? titles.map(quoted).join(', ') : counted
      if ('to' in change) return { what: `Moved ${counted} to ${collectionOf(change.to)}`, before: what, after: `In ${collectionOf(change.to)}` }
      return { what: `Moved ${counted} here from ${collectionOf(change.from)}`, before: `In ${collectionOf(change.from)}`, after: what }
    }
  }
}

/** An entry as the screen words it, naming each writer and account from `names` as they are called today. */
export function itemOf(entry: CollectionHistoryEntry, names: Record<string, string>): HistoryItem {
  const name = (writer: string) => writerName(writer, names)
  if (entry.kind === 'online') return { key: `o${entry.id}`, who: name(entry.writer), at: entry.at, rows: [onlineRow(entry, name)] }
  return {
    key: `c${entry.version}`,
    who: [...new Set(entry.writers.map(name))].join(', '),
    at: entry.at,
    ...(entry.writers.length > 1 || entry.at - entry.from > 60 * 60 * 1000 ? { from: entry.from } : {}),
    rows: entry.differences.map((difference) => contentsRow(difference, name)),
  }
}
