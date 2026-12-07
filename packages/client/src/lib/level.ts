/**
 * How one level of a document is presented: the document's own records, or the
 * items of one list field. A level has a row (what stands for a record where
 * it is listed) and a page (the record opened on its own). The page needs no
 * settings of its own: it shows the record's fields in order, each list as a
 * section presented by that list's level.
 */

import { parseNumbering, type Numbering } from './numbering'

export const LEVEL_LAYOUTS = ['table', 'pages', 'checklist', 'groups'] as const
export type LevelLayout = (typeof LEVEL_LAYOUTS)[number]

export interface LevelSettings {
  /** A table of cells edited in place, rows that open as pages, names to tick off, or one row for each group of records, opening to that group's checklist. */
  layout: LevelLayout
  /** The field a row is named by, or null for the first short text field. */
  title: string | null
  /** The fields a row shows beside its name, or null for the first few short ones. */
  summary: string[] | null
  /** The field whose values gather the records wherever this level is listed without a saved view. */
  group: string | null
  /** How the records are numbered where they are listed as a table, by depth. Left out, they carry no numbers. */
  numbering?: Numbering
}

export const DEFAULT_LEVEL: LevelSettings = { layout: 'table', title: null, summary: null, group: null }

/** Settings read from storage. Anything unreadable falls back, piece by piece. */
export function parseLevel(text: unknown): LevelSettings {
  let raw: unknown
  try {
    raw = typeof text === 'string' ? JSON.parse(text) : null
  } catch {
    raw = null
  }
  if (typeof raw !== 'object' || raw === null) return DEFAULT_LEVEL
  const { layout, title, summary, group } = raw as { layout?: unknown; title?: unknown; summary?: unknown; group?: unknown }
  const numbering = parseNumbering((raw as { numbering?: unknown }).numbering)
  return {
    layout: LEVEL_LAYOUTS.includes(layout as LevelLayout) ? (layout as LevelLayout) : 'table',
    title: typeof title === 'string' ? title : null,
    summary: Array.isArray(summary) ? [...new Set(summary.filter((id): id is string => typeof id === 'string'))] : null,
    group: typeof group === 'string' ? group : null,
    ...(numbering ? { numbering } : {}),
  }
}

export interface LevelField {
  id: string
  kind: string
  hidden?: boolean
}

/** Kinds short enough to sit on a row beside its name. */
const SUMMARY_KINDS = ['text', 'number', 'checkbox', 'date', 'choice', 'person', 'counter', 'calculated', 'list', 'reference']
const DEFAULT_SUMMARY = 3

/** The field that names a record of this level: the chosen one while it exists, otherwise the first short text. */
export function titleField<T extends LevelField>(settings: LevelSettings, fields: T[]): T | undefined {
  return fields.find((field) => field.id === settings.title && field.kind === 'text') ?? fields.find((field) => field.kind === 'text' && !field.hidden)
}

/** The fields a row shows beside its name, in the level's field order. A field that is gone is left out. */
export function summaryFields<T extends LevelField>(settings: LevelSettings, fields: T[]): T[] {
  const title = titleField(settings, fields)
  const candidates = fields.filter((field) => field.id !== title?.id && SUMMARY_KINDS.includes(field.kind))
  if (settings.summary === null) return candidates.filter((field) => !field.hidden).slice(0, DEFAULT_SUMMARY)
  return candidates.filter((field) => settings.summary!.includes(field.id))
}

/** Whether a field can sit on a row. */
export function canSummarise(field: LevelField): boolean {
  return SUMMARY_KINDS.includes(field.kind)
}
