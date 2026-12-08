import * as Y from 'yjs'
import { FIRST_KEY, byOrder, keyBetween, orderForIndex } from '../lib/fractional'
import { makeId } from '../lib/id'
import { summaryFields } from '../lib/level'
import { fieldsUsedBy, parseScreen, screensUsedBy, THIS_RECORD, type Screen, type ShowItem } from '../lib/screen'
import { deleteView, getField, legacyLevel, listFields, listRecords, listTables, listViews, nameField, referringFields, SchemaError } from './records'
import { tickField } from './rows'

/**
 * A document's screens: everything it shows, each stored whole under its id.
 *
 * A document that has stored none is shown through plain ones worked out
 * from what it holds: a table page and a record page for each table. Taking
 * a starting shape stores them, and so does the first change to any of them,
 * and from then on only what is stored is shown.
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
  const settings = legacyLevel(doc, level)
  const every = listFields(doc, level, { includeHidden: true })
  const fields = every.filter((field) => !field.hidden)
  const title = nameField(doc, level)
  const tick = tickField(doc, level)
  const group = every.find((field) => field.id === settings.group)
  const ids = derivedId(level)
  const name = levelName(doc, level)
  const named = title ? [{ field: title.id }] : []

  const show: ShowItem[] = fields.map((field) => ({ field: field.id }))
  for (const field of referringFields(doc, level)) show.push({ view: derivedId(field.parent).many, where: { [field.id]: THIS_RECORD } })
  into.set(ids.record, { kind: 'record', name: `One of ${name}`, of: level, show })

  const checklist = (screenName: string): Screen => ({ kind: 'checklist', name: screenName, of: level, ...(tick ? { tick: tick.id } : {}), row: named })
  if (settings.layout === 'pages') {
    into.set(ids.many, { kind: 'list', name, of: level, row: [...named, ...summaryFields(title, every).map((field) => ({ field: field.id }))], open: ids.record })
  } else if (settings.layout === 'checklist' || (settings.layout === 'groups' && !group)) {
    into.set(ids.many, checklist(name))
  } else if (settings.layout === 'groups' && group) {
    // Every item is named, ticked or not: a filter to the ticked ones would leave out a group with none, and with it the way to tick one.
    into.set(ids.many, { kind: 'list', name, of: level, groupBy: [group.id], row: [{ field: group.id }, ...named], open: ids.group })
    into.set(ids.group, checklist(`${name} of one ${(group.name || 'group').toLowerCase()}`))
  } else {
    const { numbering } = settings
    into.set(ids.many, { kind: 'table', name, of: level, columns: fields.map((field) => field.id), ...(group ? { groupBy: [group.id] } : {}), open: ids.record, ...(numbering ? { numbering } : {}) })
  }
}

/** The plain screens for what a document holds: what it shows until it stores screens of its own. */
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

// Until a page is stored for a list field's items, they are shown by a plain one worked out for the list.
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
  const first = storedLenses(doc)[0]
  return { start: first ? startOf(doc, first, byId) : ownStart(doc, byId), byId, stored: true }
}

// The start of a document that stores no lenses: the one kept beside its screens.
function ownStart(doc: Y.Doc, byId: Map<string, Screen>): string | null {
  const start = screensMap(doc).get(START)
  return typeof start === 'string' && byId.has(start) ? start : ([...byId.keys()][0] ?? null)
}

/** One screen by id: one of the document's, or one that shows a list field's items. */
export function getScreen(doc: Y.Doc, id: string): Screen | null {
  return readScreens(doc).byId.get(id) ?? listScreen(doc, id)
}

/**
 * The page that shows a list field's items where the list is placed on a
 * record's page: the first stored one of that list, of the lens on show if it
 * has one, and until there is one a plain table worked out for it. How a
 * list is laid out, gathered and numbered is that page's to say.
 */
export function listPageOf(doc: Y.Doc, list: string, lens?: string): string {
  const fitting = [...readScreens(doc).byId].filter(([, screen]) => (screen.kind === 'table' || screen.kind === 'list' || screen.kind === 'checklist') && screen.of === list).map(([id]) => id)
  return fitting.find((id) => lens !== undefined && lensOf(doc, id) === lens) ?? fitting[0] ?? derivedId(list).many
}

/** The screen a record opens on where nothing names one: the first record screen of its level, of the lens on show if it has one. */
export function recordScreenOf(doc: Y.Doc, level: string | null, lens?: string): string {
  const fitting = [...readScreens(doc).byId].filter(([, screen]) => screen.kind === 'record' && screen.of === level).map(([id]) => id)
  return fitting.find((id) => lens !== undefined && lensOf(doc, id) === lens) ?? fitting[0] ?? derivedId(level).record
}

// Stores what the levels amount to, so a first change to one screen leaves the others as they were shown.
function keep(doc: Y.Doc): void {
  if (storedScreens(doc).size > 0) return
  const derived = deriveScreens(doc)
  for (const [id, screen] of derived.byId) screensMap(doc).set(id, JSON.stringify(screen))
  if (derived.start) screensMap(doc).set(START, derived.start)
}

function check(doc: Y.Doc, screen: Screen): void {
  // What a page says for the pages inside it names their fields, which may be of several tables.
  if (screen.kind === 'tabs' || screen.kind === 'record') {
    for (const id of [...(screen.filters ?? []).map((each) => each.field), ...(screen.sort ?? []).map((each) => each.field), ...(screen.groupBy ?? [])]) if (!getField(doc, id)) throw new SchemaError(`no field ${id}`)
  }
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
  if (screen.lens !== undefined && !listLenses(doc).some((lens) => lens.id === screen.lens)) throw new SchemaError(`no lens ${screen.lens}`)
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

/** Open the screen's lens on it. The document opens on the start of its first lens. */
export function setStart(doc: Y.Doc, id: string): void {
  doc.transact(() => {
    keep(doc)
    if (!storedScreens(doc).has(id)) throw new SchemaError(`no screen ${id}`)
    const entry = lensesMap(doc).get(lensOf(doc, id))
    if (entry) entry.set('start', id)
    else screensMap(doc).set(START, id)
  })
}

/** The screens that name one that is not there, as "screen → missing". */
export function missingScreens(doc: Y.Doc): string[] {
  const { byId } = readScreens(doc)
  return [...byId].flatMap(([id, screen]) => screensUsedBy(screen).filter((used) => getScreen(doc, used) === null).map((used) => `${id} → ${used}`))
}

/** The screens, or those of one lens, in the order they are reached from the start, then the rest by name. */
export function listScreens(doc: Y.Doc, lens?: string): { id: string; screen: Screen }[] {
  const all = readScreens(doc)
  const within = lens === undefined ? null : listLenses(doc).find((each) => each.id === lens)
  const byId = within ? new Map([...all.byId].filter(([id]) => lensOf(doc, id) === within.id)) : all.byId
  const start = within ? within.start : all.start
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

/**
 * A document's lenses: what people call its views. Each is a named set of
 * screens with one it opens on, and the document opens on the first. A
 * document that has stored none has one, holding every screen.
 */
export interface Lens {
  id: string
  name: string
  order: string
  /** The screen the lens opens on. */
  start: string | null
  /** Whether it is stored, or stands for a document that has no lenses of its own. */
  stored: boolean
}

export const MAIN_LENS = 'main'
export const MAIN_LENS_NAME = 'Main view'

const lensesMap = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('lenses')

function storedLenses(doc: Y.Doc): { id: string; name: string; order: string; start: unknown }[] {
  const lenses = []
  for (const [id, entry] of lensesMap(doc)) {
    const order = entry.get('order')
    if (typeof order !== 'string') continue
    const name = entry.get('name')
    lenses.push({ id, order, name: typeof name === 'string' ? name : '', start: entry.get('start') })
  }
  return lenses.sort(byOrder)
}

// Where a screen that names no lens belongs: the lens the document started with, so a reorder moves no screen, and once that is gone the first.
function homeLens(doc: Y.Doc): string {
  return lensesMap(doc).has(MAIN_LENS) ? MAIN_LENS : (storedLenses(doc)[0]?.id ?? MAIN_LENS)
}

// A lens opens on the screen it names while that is one of its own, and failing that on the first it holds.
function startOf(doc: Y.Doc, lens: { id: string; start: unknown }, byId: Map<string, Screen>): string | null {
  const home = homeLens(doc)
  const own = [...byId].filter(([, screen]) => (screen.lens !== undefined && lensesMap(doc).has(screen.lens) ? screen.lens : home) === lens.id).map(([id]) => id)
  return typeof lens.start === 'string' && own.includes(lens.start) ? lens.start : (own[0] ?? null)
}

export function listLenses(doc: Y.Doc): Lens[] {
  const stored = storedLenses(doc)
  if (stored.length === 0) return [{ id: MAIN_LENS, name: MAIN_LENS_NAME, order: FIRST_KEY, start: readScreens(doc).start, stored: false }]
  const byId = storedScreens(doc)
  return stored.map((lens) => ({ id: lens.id, name: lens.name, order: lens.order, start: startOf(doc, lens, byId), stored: true }))
}

/** The lens a screen belongs to: the one it names, or where it names none there is, the one the document started with. */
export function lensOf(doc: Y.Doc, screen: string): string {
  const named = readScreens(doc).byId.get(screen)?.lens
  return named !== undefined && lensesMap(doc).has(named) ? named : homeLens(doc)
}

/** The lens to show where one was chosen: that one while the document still has it, and failing that the first. */
export function lensOn(doc: Y.Doc, chosen: string | null): Lens {
  const lenses = listLenses(doc)
  return lenses.find((lens) => lens.id === chosen) ?? lenses[0]!
}

/** Stores the pages a document without any is shown through, and the one view that holds them, as a document is given when it takes its starting shape. */
export function keepLenses(doc: Y.Doc): void {
  keep(doc)
  if (storedLenses(doc).length > 0) return
  const entry = new Y.Map<unknown>()
  entry.set('name', MAIN_LENS_NAME)
  entry.set('order', FIRST_KEY)
  const start = readScreens(doc).start
  if (start) entry.set('start', start)
  lensesMap(doc).set(MAIN_LENS, entry)
}

function requireLens(doc: Y.Doc, id: string): Y.Map<unknown> {
  const entry = lensesMap(doc).get(id)
  if (!entry) throw new SchemaError(`no lens ${id}`)
  return entry
}

const screenId = () => `view-${makeId().slice(0, 6).toLowerCase()}`

// Writes copies of screens into a lens. What a copy opens or holds is the copy of it where that came along, and the original where it did not.
function copyInto(doc: Y.Doc, ids: string[], lens: string, idFor: (from: string) => string = screenId): Map<string, string> {
  const { byId } = readScreens(doc)
  const fresh = new Map(ids.filter((id) => byId.has(id)).map((id) => [id, idFor(id)]))
  const to = (id: string) => fresh.get(id) ?? id
  for (const [from, id] of fresh) {
    const screen = byId.get(from)!
    const copy: Screen =
      screen.kind === 'tabs'
        ? { ...screen, views: screen.views.map(to) }
        : screen.kind === 'record'
          ? { ...screen, show: screen.show.map((item) => ('view' in item ? { ...item, view: to(item.view) } : item)) }
          : screen.kind === 'list' && screen.open
            ? { ...screen, open: to(screen.open) }
            : screen
    screensMap(doc).set(id, JSON.stringify({ ...copy, lens }))
  }
  return fresh
}

/** Add a lens after the others: empty, or holding a copy of every screen of another. */
export function addLens(doc: Y.Doc, name: string, copyOf?: string): string {
  const id = makeId()
  doc.transact(() => {
    keepLenses(doc)
    const from = copyOf === undefined ? null : listLenses(doc).find((lens) => lens.id === copyOf)
    if (copyOf !== undefined && !from) throw new SchemaError(`no lens ${copyOf}`)
    const entry = new Y.Map<unknown>()
    entry.set('name', name)
    entry.set('order', keyBetween(storedLenses(doc).at(-1)?.order ?? null, null))
    lensesMap(doc).set(id, entry)
    if (from) {
      const fresh = copyInto(doc, listScreens(doc, from.id).map((each) => each.id), id)
      const start = from.start ? fresh.get(from.start) : undefined
      if (start) entry.set('start', start)
    }
  })
  return id
}

export function renameLens(doc: Y.Doc, id: string, name: string): void {
  doc.transact(() => {
    keepLenses(doc)
    requireLens(doc, id).set('name', name)
  })
}

/** Put a lens at a place among the others. The document opens on whichever is first. */
export function moveLens(doc: Y.Doc, id: string, index: number): void {
  doc.transact(() => {
    keepLenses(doc)
    const entry = requireLens(doc, id)
    const others = storedLenses(doc).filter((lens) => lens.id !== id)
    entry.set('order', orderForIndex(others.map((lens) => lens.order), Math.max(0, Math.min(index, others.length))))
  })
}

/** Remove a lens and the screens it holds. A document keeps at least one. */
export function deleteLens(doc: Y.Doc, id: string): void {
  doc.transact(() => {
    keepLenses(doc)
    requireLens(doc, id)
    if (storedLenses(doc).length === 1) throw new SchemaError('a document keeps at least one view')
    for (const each of listScreens(doc, id)) screensMap(doc).delete(each.id)
    lensesMap(doc).delete(id)
  })
}

/** Move a screen to another lens. Whatever opens or holds it goes on naming it. */
export function moveScreen(doc: Y.Doc, id: string, lens: string): void {
  doc.transact(() => {
    keepLenses(doc)
    requireLens(doc, lens)
    const screen = storedScreens(doc).get(id)
    if (!screen) throw new SchemaError(`no screen ${id}`)
    screensMap(doc).set(id, JSON.stringify({ ...screen, lens }))
  })
}

/**
 * Copy a screen into a lens, its own or another, and return the copy's id.
 * Every screen it opens or holds, and those in turn, is copied with it, so the
 * copy leads nowhere outside the lens it lands in.
 */
export function copyScreen(doc: Y.Doc, id: string, lens: string): string {
  let copy = ''
  doc.transact(() => {
    keepLenses(doc)
    requireLens(doc, lens)
    const byId = storedScreens(doc)
    if (!byId.has(id)) throw new SchemaError(`no screen ${id}`)
    const reached = new Set<string>()
    const visit = (each: string) => {
      const screen = byId.get(each)
      if (!screen || reached.has(each)) return
      reached.add(each)
      screensUsedBy(screen).forEach(visit)
    }
    visit(id)
    copy = copyInto(doc, [...reached], lens).get(id)!
  })
  return copy
}

/**
 * Turn each saved set of filters over the document's own records into a lens
 * of its own: a copy of the lens the document started with, whose screens of
 * those records are narrowed, ordered, gathered and totalled as the filters
 * said. The saved set is then removed.
 *
 * Every id written comes from the saved set's own, so two devices that do
 * this before hearing of each other write the same thing.
 */
export function foldSavedViews(doc: Y.Doc): void {
  const saved = listViews(doc)
  if (saved.length === 0) return
  doc.transact(() => {
    keepLenses(doc)
    const home = homeLens(doc)
    const from = listLenses(doc).find((lens) => lens.id === home)!
    const pages = listScreens(doc, home).map((each) => each.id)
    for (const view of saved) {
      const id = `saved-${view.id}`
      const entry = new Y.Map<unknown>()
      entry.set('name', view.name)
      entry.set('order', keyBetween(storedLenses(doc).at(-1)?.order ?? null, null))
      lensesMap(doc).set(id, entry)
      const fresh = copyInto(doc, pages, id, (page) => `${page}-${view.id}`)
      const start = from.start ? fresh.get(from.start) : undefined
      if (start) entry.set('start', start)
      const { filters, sorts, group, hide, totals } = view.settings
      for (const copy of fresh.values()) {
        const screen = storedScreens(doc).get(copy)
        if (!screen || (screen.kind !== 'table' && screen.kind !== 'list' && screen.kind !== 'checklist') || screen.of !== null) continue
        const arranged = { ...screen, ...(filters.length > 0 ? { filters } : {}), ...(sorts.length > 0 ? { sort: sorts } : {}) }
        const next: Screen = arranged.kind === 'table' ? { ...arranged, columns: arranged.columns.filter((field) => !hide.includes(field)), ...(group ? { groupBy: [group] } : {}), ...(totals.length > 0 ? { aggregates: totals.map((field) => ({ field, kind: 'sum' as const })) } : {}) } : arranged
        screensMap(doc).set(copy, JSON.stringify(next))
      }
      deleteView(doc, view.id)
    }
  })
}
