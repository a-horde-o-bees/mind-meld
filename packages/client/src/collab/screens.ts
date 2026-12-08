import type * as Y from 'yjs'
import { summaryFields, titleField } from '../lib/level'
import { fieldsUsedBy, parseScreen, screensUsedBy, THIS_RECORD, type Screen, type ShowItem } from '../lib/screen'
import { getField, getLevel, listFields, listRecords, listTables, referringFields, SchemaError } from './records'
import { tickField } from './rows'

/**
 * A document's screens: everything it shows, each stored whole under its id.
 *
 * A document that has stored none is shown through screens worked out from
 * how its levels were set up before screens existed, so it looks as it always
 * did. The first change to any of them stores them all, and from then on only
 * what is stored is shown.
 */

// The start screen's id sits beside the screens under a key no screen id can be.
const START = '$start'
const screensMap = (doc: Y.Doc) => doc.getMap<unknown>('screens')

export interface Screens {
  /** The screen the document opens on. */
  start: string | null
  byId: Map<string, Screen>
  /** Whether these are stored, or worked out from the levels. */
  stored: boolean
}

/** Whether the document's own records are in use, or it holds nothing but tables. */
export function hasOwnRecords(doc: Y.Doc): boolean {
  return listTables(doc).length === 0 || listFields(doc, null, { includeHidden: true }).length > 0 || listRecords(doc).length > 0
}

/** Whether the document holds anything a shape editor could show: a table or a field. */
export function hasShape(doc: Y.Doc): boolean {
  return listTables(doc).length > 0 || listFields(doc, null, { includeHidden: true }).length > 0
}

const keyOf = (level: string | null) => level ?? 'own'
/** The ids of the screens worked out for a level: its records, one record, and one group of them. */
export const derivedId = (level: string | null) => ({ many: `v-${keyOf(level)}`, record: `v-${keyOf(level)}-record`, group: `v-${keyOf(level)}-group` })

function levelName(doc: Y.Doc, level: string | null): string {
  if (level === null) return 'Records'
  return listTables(doc).find((table) => table.id === level)?.name || getField(doc, level)?.name || 'Untitled'
}

function deriveLevel(doc: Y.Doc, level: string | null, into: Map<string, Screen>): void {
  const settings = getLevel(doc, level)
  const every = listFields(doc, level, { includeHidden: true })
  const fields = every.filter((field) => !field.hidden)
  const title = titleField(settings, every)
  const tick = tickField(doc, level)
  const group = every.find((field) => field.id === settings.group)
  const ids = derivedId(level)
  const name = levelName(doc, level)
  const named = title ? [{ field: title.id }] : []

  const show: ShowItem[] = fields.map((field) => ({ field: field.id }))
  for (const field of referringFields(doc, level)) show.push({ view: derivedId(field.parent).many, where: { [field.id]: THIS_RECORD } })
  into.set(ids.record, { kind: 'record', name: `One of ${name}`, of: level, show })

  const checklist = (screenName: string): Screen => ({ kind: 'checklist', name: screenName, of: level, add: true, ...(tick ? { tick: tick.id } : {}), row: named })
  if (settings.layout === 'pages') {
    into.set(ids.many, { kind: 'list', name, of: level, add: true, row: [...named, ...summaryFields(settings, every).map((field) => ({ field: field.id }))], open: ids.record })
  } else if (settings.layout === 'checklist' || (settings.layout === 'groups' && !group)) {
    into.set(ids.many, checklist(name))
  } else if (settings.layout === 'groups' && group) {
    const collected = title && tick ? [{ collect: title.id, where: { [tick.id]: true } }] : []
    into.set(ids.many, { kind: 'list', name, of: level, add: true, groupBy: group.id, row: [{ field: group.id }, ...collected], open: ids.group })
    into.set(ids.group, checklist(`${name} of one ${(group.name || 'group').toLowerCase()}`))
  } else {
    const { numbering } = settings
    into.set(ids.many, { kind: 'table', name, of: level, add: true, columns: fields.map((field) => field.id), ...(group ? { groupBy: group.id } : {}), ...(numbering ? { numbering } : {}) })
  }
}

/** The screens a document's levels amount to: what it showed before it had screens of its own. */
export function deriveScreens(doc: Y.Doc): Screens {
  const byId = new Map<string, Screen>()
  const tables = listTables(doc)
  const own = hasOwnRecords(doc)
  if (own) deriveLevel(doc, null, byId)
  for (const table of tables) deriveLevel(doc, table.id, byId)
  // With no table given a tab the first is shown, so the document is never blank.
  const shown = tables.some((table) => table.shown) || own ? tables.filter((table) => table.shown) : tables.slice(0, 1)
  const tabs = [...(own ? [derivedId(null).many] : []), ...shown.map((table) => derivedId(table.id).many)]
  if (tabs.length > 1) byId.set('v-tabs', { kind: 'tabs', name: 'Tabs', views: tabs })
  return { start: tabs.length > 1 ? 'v-tabs' : (tabs[0] ?? null), byId, stored: false }
}

// A list field's items have no entry among the document's screens: the list is placed on a record's
// screen like any other field, and how its items are shown is a setting of the list.
function listScreen(doc: Y.Doc, id: string): Screen | null {
  const level = id.replace(/^v-/, '').replace(/-(record|group)$/, '')
  if (getField(doc, level)?.kind !== 'list') return null
  const byId = new Map<string, Screen>()
  deriveLevel(doc, level, byId)
  return byId.get(id) ?? null
}

function storedScreens(doc: Y.Doc): Map<string, Screen> {
  const byId = new Map<string, Screen>()
  for (const [id, stored] of screensMap(doc)) {
    if (id === START) continue
    const screen = parseScreen(stored)
    if (screen) byId.set(id, screen)
  }
  return byId
}

/** What the document shows: its stored screens, or without any, those its levels amount to. */
export function readScreens(doc: Y.Doc): Screens {
  const byId = storedScreens(doc)
  if (byId.size === 0) return deriveScreens(doc)
  const start = screensMap(doc).get(START)
  return { start: typeof start === 'string' && byId.has(start) ? start : ([...byId.keys()][0] ?? null), byId, stored: true }
}

/** One screen by id: one of the document's, or one that shows a list field's items. */
export function getScreen(doc: Y.Doc, id: string): Screen | null {
  return readScreens(doc).byId.get(id) ?? listScreen(doc, id)
}

/** The screen a record opens on where nothing names one: the first record screen of its level. */
export function recordScreenOf(doc: Y.Doc, level: string | null): string {
  for (const [id, screen] of readScreens(doc).byId) if (screen.kind === 'record' && screen.of === level) return id
  return derivedId(level).record
}

// Stores what the levels amount to, so a first change to one screen leaves the others as they were shown.
function keep(doc: Y.Doc): void {
  if (storedScreens(doc).size > 0) return
  const derived = deriveScreens(doc)
  for (const [id, screen] of derived.byId) screensMap(doc).set(id, JSON.stringify(screen))
  if (derived.start) screensMap(doc).set(START, derived.start)
}

function check(doc: Y.Doc, screen: Screen): void {
  if (screen.kind === 'tabs') return
  if (screen.kind === 'text') {
    const field = getField(doc, screen.field)
    if (field?.kind !== 'richtext' || field.parent !== null) throw new SchemaError(`field ${screen.field} is not a formatted text field of the document's own records`)
    return
  }
  if (screen.of !== null && !listTables(doc).some((table) => table.id === screen.of) && getField(doc, screen.of)?.kind !== 'list') {
    throw new SchemaError(`${screen.of} is neither a table nor a list field`)
  }
  const within = new Set(listFields(doc, screen.of, { includeHidden: true }).map((field) => field.id))
  // What a record's screen narrows another screen by are that screen's fields, checked where it is stored.
  const named = screen.kind === 'record' ? screen.show.flatMap((item) => ('field' in item ? [item.field] : [])) : fieldsUsedBy(screen)
  for (const id of named) if (!within.has(id)) throw new SchemaError(`field ${id} is not a field of ${screen.of ?? "the document's own records"}`)
}

/** Store a screen under an id, new or not. One value, so two people changing a screen at once keep one person's whole. */
export function setScreen(doc: Y.Doc, id: string, screen: Screen): void {
  if (id === '' || id.startsWith('$')) throw new SchemaError('a screen id is a name of your own, not starting with $')
  check(doc, screen)
  doc.transact(() => {
    keep(doc)
    screensMap(doc).set(id, JSON.stringify(screen))
    if (typeof screensMap(doc).get(START) !== 'string') screensMap(doc).set(START, id)
  })
}

/** Give a document that has no screens yet a whole set of them, as a starting shape does. */
export function putScreens(doc: Y.Doc, start: string, screens: Record<string, Screen>): void {
  doc.transact(() => {
    for (const [id, screen] of Object.entries(screens)) {
      check(doc, screen)
      screensMap(doc).set(id, JSON.stringify(screen))
    }
    screensMap(doc).set(START, start)
  })
}

/** Remove a screen. Whatever opened or held it shows nothing in its place. */
export function deleteScreen(doc: Y.Doc, id: string): void {
  doc.transact(() => {
    keep(doc)
    if (!screensMap(doc).has(id) || id === START) throw new SchemaError(`no screen ${id}`)
    screensMap(doc).delete(id)
  })
}

export function setStart(doc: Y.Doc, id: string): void {
  doc.transact(() => {
    keep(doc)
    if (!storedScreens(doc).has(id)) throw new SchemaError(`no screen ${id}`)
    screensMap(doc).set(START, id)
  })
}

/** The screens that name one that is not there, as "screen → missing". */
export function missingScreens(doc: Y.Doc): string[] {
  const { byId } = readScreens(doc)
  return [...byId].flatMap(([id, screen]) => screensUsedBy(screen).filter((used) => getScreen(doc, used) === null).map((used) => `${id} → ${used}`))
}

/** The screens in the order they are reached from the start, then the rest by name. */
export function listScreens(doc: Y.Doc): { id: string; screen: Screen }[] {
  const { start, byId } = readScreens(doc)
  const seen = new Set<string>()
  const visit = (id: string) => {
    const screen = byId.get(id)
    if (!screen || seen.has(id)) return
    seen.add(id)
    screensUsedBy(screen).forEach(visit)
  }
  if (start) visit(start)
  const rest = [...byId.keys()].filter((id) => !seen.has(id)).sort((a, b) => (byId.get(a)!.name || a).localeCompare(byId.get(b)!.name || b))
  return [...seen, ...rest].map((id) => ({ id, screen: byId.get(id)! }))
}
