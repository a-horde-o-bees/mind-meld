import { request } from './collections'

/**
 * The arithmetic of the screen that frees a collection's storage: where each
 * document's history is cut, what that frees by the server's own figures, and
 * the dates the cuts are shown and typed as. Nothing here estimates: every
 * figure is one the document's room measured, looked up by day.
 */

export const DAY = 24 * 60 * 60 * 1000

export const dayStart = (time: number): number => Math.floor(time / DAY) * DAY

/** What a document's room answers for its history, as `GET /api/rooms/<room>/history/sizes` gives it. */
export interface HistorySizes {
  stored: number
  contents: number
  /** Each UTC day, oldest first: what a discard before `start` frees, and what the day's history adds. Null until measured. */
  days: { day: string; start: number; frees: number | null; bytes: number | null }[]
  complete: boolean
}

/** What each document of a collection stores, as `GET /api/collections/<id>/storage` gives it. */
export interface CollectionStorage {
  used: number
  limit: number
  documents: { room: string; bytes: number }[]
}

export async function readHistorySizes(room: string): Promise<HistorySizes> {
  return (await request(`/api/rooms/${encodeURIComponent(room)}/history/sizes`, 'GET')) as HistorySizes
}

export async function readCollectionStorage(collectionId: string): Promise<CollectionStorage> {
  return (await request(`/api/collections/${encodeURIComponent(collectionId)}/storage`, 'GET')) as CollectionStorage
}

export async function discardHistory(room: string, before: number): Promise<{ storedBefore: number; storedAfter: number }> {
  return (await request(`/api/rooms/${encodeURIComponent(room)}/history/discard`, 'POST', { before })) as {
    storedBefore: number
    storedAfter: number
  }
}

/**
 * Where a document's history is cut: before the start of a UTC day, or one
 * of these two. A cut at or before a document's first day discards nothing.
 */
export const KEEP_ALL = Number.NEGATIVE_INFINITY
export const DROP_ALL = Number.POSITIVE_INFINITY
export type Cut = number

/**
 * The instant a cut asks the server to discard before. Dropping everything
 * asks for a day ahead of now, which the server reads as every change, so a
 * clock behind the server's still drops the last moments too.
 */
export function beforeOf(cut: Cut, now: number): number {
  return cut === DROP_ALL ? now + DAY : cut
}

/** One document's figures arranged for looking up a cut. */
export interface Measured {
  stored: number
  /** The start of its first UTC day; null for a document with no history. */
  first: number | null
  /** What a cut before each day frees, and last what dropping all of it frees. */
  frees: (number | null)[]
  /** What each day added, for its chart. */
  added: (number | null)[]
  complete: boolean
}

export function measure(sizes: HistorySizes): Measured {
  const last = sizes.days[sizes.days.length - 1]
  // A day's bytes is what the cut after it frees beyond its own, so the last day's ends at dropping everything.
  const dropAll = !last ? 0 : last.frees === null || last.bytes === null ? null : last.frees + last.bytes
  return {
    stored: sizes.stored,
    first: sizes.days[0]?.start ?? null,
    frees: [...sizes.days.map((day) => day.frees), dropAll],
    added: sizes.days.map((day) => day.bytes),
    complete: sizes.complete,
  }
}

/** Whether a cut discards anything of this document's history. */
export function cutsInto(measured: Measured, cut: Cut): boolean {
  return measured.first !== null && cut > measured.first
}

/** What a cut frees of a document, or null while that day is not yet measured. */
export function freesAt(measured: Measured, cut: Cut): number | null {
  if (!cutsInto(measured, cut)) return 0
  if (cut === DROP_ALL) return measured.frees[measured.frees.length - 1]!
  const index = Math.min(Math.round((cut - measured.first!) / DAY), measured.frees.length - 1)
  return measured.frees[index]!
}

/** What one document is set to: its own date, if it has one, and whether it is to be deleted. */
export interface Choices {
  /** The cut every document without one of its own follows. */
  all: Cut
  own: ReadonlyMap<string, Cut>
  deleted: ReadonlySet<string>
}

export const NO_CHOICES: Choices = { all: KEEP_ALL, own: new Map(), deleted: new Set() }

export const cutOf = (choices: Choices, room: string): Cut => choices.own.get(room) ?? choices.all

export const hasOwnCut = (choices: Choices, room: string): boolean => choices.own.has(room)

export function withAll(choices: Choices, cut: Cut): Choices {
  return { ...choices, all: cut }
}

/** Give one document a date of its own, which moving the cut for all leaves alone. */
export function withOwn(choices: Choices, room: string, cut: Cut): Choices {
  return { ...choices, own: new Map(choices.own).set(room, cut) }
}

/** Have one document follow the cut for all again. */
export function rejoined(choices: Choices, room: string): Choices {
  const own = new Map(choices.own)
  own.delete(room)
  return { ...choices, own }
}

export function withDeleted(choices: Choices, room: string, deleted: boolean): Choices {
  const next = new Set(choices.deleted)
  if (deleted) next.add(room)
  else next.delete(room)
  return { ...choices, deleted: next }
}

/** What remains to do once some documents are done: they no longer have a date or a deletion of their own. */
export function without(choices: Choices, rooms: Iterable<string>): Choices {
  const own = new Map(choices.own)
  const deleted = new Set(choices.deleted)
  for (const room of rooms) {
    own.delete(room)
    deleted.delete(room)
  }
  return { ...choices, own, deleted }
}

/** A document as the screen lists it. */
export interface Row {
  room: string
  /** What the server last counted it as storing, before its own figures arrive. */
  bytes: number
  measured: Measured | null
}

export interface RowFigure {
  /** What it stores now. */
  of: number
  /** What the choices free of it; null while that is not yet known. */
  frees: number | null
  /** Whether the choices change it; null while that is not yet known. */
  pending: boolean | null
  deleted: boolean
}

export function rowFigure(row: Row, choices: Choices): RowFigure {
  const of = row.measured?.stored ?? row.bytes
  if (choices.deleted.has(row.room)) return { of, frees: of, pending: true, deleted: true }
  const cut = cutOf(choices, row.room)
  if (cut === KEEP_ALL) return { of, frees: 0, pending: false, deleted: false }
  if (!row.measured) return { of, frees: null, pending: null, deleted: false }
  if (!cutsInto(row.measured, cut)) return { of, frees: 0, pending: false, deleted: false }
  return { of, frees: freesAt(row.measured, cut), pending: true, deleted: false }
}

export interface Totals {
  /** What the collection stores now. */
  stored: number
  /** What the choices free, or null while any part of it is not yet known. */
  frees: number | null
  /** What the collection would store afterwards, or null alongside `frees`. */
  after: number | null
  /** Documents the choices change. */
  pending: number
  /** Documents whose part is not yet known. */
  unknown: number
}

export function totals(rows: readonly Row[], choices: Choices): Totals {
  let stored = 0
  let frees = 0
  let pending = 0
  let unknown = 0
  for (const row of rows) {
    const figure = rowFigure(row, choices)
    stored += figure.of
    if (figure.frees === null) unknown += 1
    else frees += figure.frees
    if (figure.pending) pending += 1
  }
  return unknown > 0 ? { stored, frees: null, after: null, pending, unknown } : { stored, frees, after: stored - frees, pending, unknown }
}

/** Whether the choices can be carried out: something is chosen, and everything it frees is known. */
export const canFree = (figures: Totals): boolean => figures.frees !== null && figures.pending > 0

/** Documents whose figures the choices need and that are not yet measured, in the order given. */
export function needed(rows: readonly Row[], choices: Choices): string[] {
  return rows.filter((row) => rowFigure(row, choices).frees === null).map((row) => row.room)
}

/** How full a collection would be: past 90% a warning, past its limit a danger. */
export function fullness(bytes: number, limit: number): 'fine' | 'warn' | 'danger' {
  if (bytes > limit) return 'danger'
  if (bytes > limit * 0.9) return 'warn'
  return 'fine'
}

/**
 * The days a cut can fall on: `first` is the start of the earliest UTC day
 * of any document's history, and `days` counts the days from it through
 * today. Position 0 keeps everything, position `days` drops everything, and
 * each one between cuts before the start of that day.
 */
export interface Axis {
  first: number
  days: number
}

export function axisOf(starts: Iterable<number>, now: number): Axis {
  const today = dayStart(now)
  let first = today
  for (const start of starts) first = Math.min(first, dayStart(start))
  return { first, days: Math.round((today - first) / DAY) + 1 }
}

export function positionOf(cut: Cut, axis: Axis): number {
  if (cut === DROP_ALL) return axis.days
  return Math.max(0, Math.min(axis.days, Math.round((cut - axis.first) / DAY)))
}

export function cutAt(position: number, axis: Axis): Cut {
  if (position <= 0) return KEEP_ALL
  if (position >= axis.days) return DROP_ALL
  return axis.first + Math.round(position) * DAY
}

/** The calendar date an instant falls on where the person is, as `YYYY-MM-DD`. */
export function localDate(time: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(time)
  const part = (type: string) => parts.find((each) => each.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

/**
 * The cut a typed local date picks: the UTC day whose midnight falls on that
 * date where the person is, held to the axis. Null for something that is not
 * a date, or a date no UTC midnight falls on.
 */
export function cutForTyped(typed: string, axis: Axis, timeZone?: string): Cut | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typed)
  if (!match) return null
  const named = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  if (Number.isNaN(named)) return null
  const start = [named - DAY, named, named + DAY].find((candidate) => localDate(candidate, timeZone) === typed)
  if (start === undefined) return null
  if (start <= axis.first) return KEEP_ALL
  if (start >= axis.first + axis.days * DAY) return DROP_ALL
  return start
}

/** What the floating label over a cut reads: the local date of the midnight it falls at, or Today. */
export function cutLabel(cut: Cut, axis: Axis, locale?: string, timeZone?: string): string {
  if (cut === DROP_ALL) return 'Today'
  const at = cut === KEEP_ALL ? axis.first : cut
  return new Intl.DateTimeFormat(locale, { timeZone, dateStyle: 'medium' }).format(at)
}

/** The value a date field shows for a cut. */
export function typedValue(cut: Cut, axis: Axis, now: number, timeZone?: string): string {
  if (cut === DROP_ALL) return localDate(now, timeZone)
  return localDate(cut === KEEP_ALL ? axis.first : cut, timeZone)
}

/** When a document's history will begin once cut, as the last step names it. */
export function beginsFrom(cut: Cut, locale?: string, timeZone?: string): string {
  if (cut === DROP_ALL) return 'now'
  return new Intl.DateTimeFormat(locale, { timeZone, dateStyle: 'full', timeStyle: 'short' }).format(cut)
}

/**
 * The least a chart's full height stands for, as a share of what its
 * document stores: a day that frees a negligible share of the document then
 * draws as a near-flat line, where on the document's own scale alone a few
 * bytes would fill the chart.
 */
export const CHART_FLOOR_SHARE = 0.02

/**
 * A document's chart over the axis, in a box `days` wide and 100 high: what
 * each day's history frees, at the middle of its day, as a line and as the
 * area under it, on the document's own scale: the larger of the day that
 * frees most and `CHART_FLOOR_SHARE` of what it stores. Days not yet
 * measured, and a day that frees nothing, sit on the baseline.
 */
export function chartPaths(measured: Measured, axis: Axis): { line: string; area: string } {
  if (measured.first === null || measured.added.length === 0) return { line: '', area: '' }
  const offset = Math.round((measured.first - axis.first) / DAY)
  const heights = measured.added.map((bytes) => Math.max(0, bytes ?? 0))
  const scale = Math.max(...heights, measured.stored * CHART_FLOOR_SHARE)
  const points = heights.map((bytes, index) => `${offset + index + 0.5},${(100 - (scale > 0 ? (bytes / scale) * 96 : 0)).toFixed(2)}`)
  const line = `M${points.join(' L')}`
  const right = offset + heights.length
  return { line, area: `M${offset},100 L${offset},${points[0]!.split(',')[1]} L${points.join(' L')} L${right},${points[points.length - 1]!.split(',')[1]} L${right},100 Z` }
}
