import type * as Y from 'yjs'
import { getLevel, listFields, listTables, listViews, nameField } from './records'
import { listLenses, readScreens } from './screens'

/**
 * The parts of a document's shape that differ between two copies of it, other
 * than its fields: each table, view, page of a view, saved table view and level that is new or
 * reads differently. Read as the app reads them, so a change that only stores
 * what was worked out before is no change.
 *
 * A key is the part's kind and id, as `table/<id>`. A field id holds no slash,
 * so a key never reads as a field.
 */
export function shapeChanges(before: Y.Doc, after: Y.Doc): string[] {
  const keys: string[] = []
  const differs = (was: unknown, now: unknown) => JSON.stringify(was) !== JSON.stringify(now)

  const tablesWas = new Map(listTables(before).map((table) => [table.id, table]))
  for (const table of listTables(after)) {
    const was = tablesWas.get(table.id)
    if (!was || was.name !== table.name || was.shown !== table.shown) keys.push(tableKey(table.id))
  }

  const screensWas = readScreens(before)
  const screens = readScreens(after)
  // Views worked out from the fields follow every change to a field, which is the field's change and not theirs.
  for (const [id, screen] of screens.stored ? screens.byId : []) {
    const was = screensWas.byId.get(id)
    if (!was || differs(was, screen) || (screens.start === id) !== (screensWas.start === id)) keys.push(screenKey(id))
  }

  // The one view a document without any is shown through keeps its id when it is stored, so storing it is no change.
  const lensesWas = new Map(listLenses(before).map((lens) => [lens.id, lens]))
  for (const lens of listLenses(after)) {
    const was = lensesWas.get(lens.id)
    if (!was || was.name !== lens.name) keys.push(lensKey(lens.id))
  }

  const viewsWas = new Map(listViews(before).map((view) => [view.id, view]))
  for (const view of listViews(after)) {
    const was = viewsWas.get(view.id)
    if (!was || was.name !== view.name || differs(was.settings, view.settings)) keys.push(viewKey(view.id))
  }

  // What records are named by, and for a list field how its items are shown, is said of the document's own records, a table, or a list field.
  const levels: (string | null)[] = [null, ...listTables(after).map((table) => table.id)]
  for (let at = 0; at < levels.length; at += 1) {
    const level = levels[at]!
    for (const field of listFields(after, level, { includeHidden: true })) if (field.kind === 'list') levels.push(field.id)
    // A name that moved because its field came or went is that field's change. One chosen between fields that are both still there is this one.
    const named = nameField(before, level)
    const renamed = named !== undefined && nameField(after, level) !== undefined && named.id !== nameField(after, level)!.id && listFields(after, level, { includeHidden: true }).some((field) => field.id === named.id && field.kind === 'text')
    if (differs(getLevel(before, level), getLevel(after, level)) || renamed) keys.push(levelKey(level))
  }
  return keys
}

export const tableKey = (id: string) => `table/${id}`
export const screenKey = (id: string) => `screen/${id}`
export const lensKey = (id: string) => `lens/${id}`
export const viewKey = (id: string) => `view/${id}`
export const levelKey = (list: string | null) => `level/${list ?? ''}`
