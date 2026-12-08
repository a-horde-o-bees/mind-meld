/**
 * How a document made before pages showed a list field's items said they
 * were presented, kept on the list. It is read to work out the plain page
 * such a list is shown through until a page is stored for it.
 */

import { parseNumbering, type Numbering } from './numbering'

export const LEVEL_LAYOUTS = ['table', 'pages', 'checklist', 'groups'] as const
export type LevelLayout = (typeof LEVEL_LAYOUTS)[number]

export interface LevelSettings {
  /** A table of cells edited in place, rows that open as pages, names to tick off, or one row for each group of records, opening to that group's checklist. */
  layout: LevelLayout
  /** The field whose values gather the items. */
  group: string | null
  /** How the items are numbered where they are listed as a table, by depth. Left out, they carry no numbers. */
  numbering?: Numbering
}

export const DEFAULT_LEVEL: LevelSettings = { layout: 'table', group: null }

function read(text: unknown): Record<string, unknown> | null {
  let raw: unknown
  try {
    raw = typeof text === 'string' ? JSON.parse(text) : null
  } catch {
    raw = null
  }
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null
}

/** Settings read from storage. Anything unreadable falls back, piece by piece. */
export function parseLevel(text: unknown): LevelSettings {
  const raw = read(text)
  if (!raw) return DEFAULT_LEVEL
  const numbering = parseNumbering(raw.numbering)
  return {
    layout: LEVEL_LAYOUTS.includes(raw.layout as LevelLayout) ? (raw.layout as LevelLayout) : 'table',
    group: typeof raw.group === 'string' ? raw.group : null,
    ...(numbering ? { numbering } : {}),
  }
}

/** The naming field a document made before the name was kept on what it names holds among its level settings. */
export function storedTitle(text: unknown): string | null {
  const title = read(text)?.title
  return typeof title === 'string' ? title : null
}

export interface LevelField {
  id: string
  kind: string
  hidden?: boolean
}

/** Kinds short enough to sit on a row beside its name. */
const SUMMARY_KINDS = ['text', 'number', 'checkbox', 'date', 'choice', 'person', 'counter', 'calculated', 'list', 'reference']
const DEFAULT_SUMMARY = 3

/** The field that names a record: the chosen one while it exists, otherwise the first short text. */
export function titleField<T extends LevelField>(chosen: string | null, fields: T[]): T | undefined {
  return fields.find((field) => field.id === chosen && field.kind === 'text') ?? fields.find((field) => field.kind === 'text' && !field.hidden)
}

/** The fields a row of a list field's items shows beside its name: the first few short ones, in field order. */
export function summaryFields<T extends LevelField>(title: T | undefined, fields: T[]): T[] {
  return fields.filter((field) => field.id !== title?.id && SUMMARY_KINDS.includes(field.kind) && !field.hidden).slice(0, DEFAULT_SUMMARY)
}
