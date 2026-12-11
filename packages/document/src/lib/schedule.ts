/**
 * Schedules: a repeat pattern and what has happened to its occurrences.
 *
 * A pattern creates nothing. An occurrence exists only as a date the pattern
 * yields, until someone completes, skips or moves it; only then is something
 * stored about it. What is due next and what is coming up are computed here
 * from the pattern and those stored outcomes.
 *
 * Dates are all-day calendar dates, `YYYY-MM-DD`, with no time zone: the 5th
 * is the 5th wherever it is read. A schedule may also carry a time of day and
 * the zone it was set in. Its pattern still runs on calendar dates, read in
 * that zone, and each occurrence is then one moment for every reader: a
 * repeat keeps its hour in its own zone when the clocks there change.
 */

export type Repeat =
  | { kind: 'none' }
  | { kind: 'daily'; every: number }
  /** `days` are weekdays, 0 for Sunday to 6 for Saturday. */
  | { kind: 'weekly'; every: number; days: number[] }
  | { kind: 'monthly'; every: number }
  | { kind: 'yearly'; every: number }
  /** This long after the last one was completed. */
  | { kind: 'after'; every: number; unit: Unit }

export type Unit = 'day' | 'week' | 'month' | 'year'
export const UNITS: Unit[] = ['day', 'week', 'month', 'year']

export interface Schedule {
  start: string
  repeat: Repeat
  /** The last date the pattern may yield. */
  until?: string
  /** `HH:MM` on a 24-hour clock in `zone`. Set together with `zone`, or not at all. */
  time?: string
  /** The IANA time zone the dates and the time are read in, such as `America/Chicago`. */
  zone?: string
}

/** What is stored about one occurrence, keyed by the date the pattern gave it. */
export interface Outcome {
  scheduled: string
  state: 'done' | 'skipped' | 'open'
  /** The day it was completed or skipped. */
  on?: string
  /** A new date for this one occurrence; the pattern is unaffected. */
  movedTo?: string
}

export interface Upcoming {
  /** The date to show it on: where it was moved to, or where the pattern put it. */
  date: string
  scheduled: string
  overdue: boolean
  /** True for dates that assume earlier ones are completed on time. */
  projected: boolean
}

const DAY_MS = 86_400_000
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function toDays(date: string): number {
  const match = DATE.exec(date)
  if (!match) throw new RangeError(`not a date: ${date}`)
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS
}

function fromDays(days: number): string {
  return new Date(days * DAY_MS).toISOString().slice(0, 10)
}

export function addDays(date: string, days: number): string {
  return fromDays(toDays(date) + days)
}

/**
 * The same day of the month, `months` later. A day the target month lacks
 * falls on its last day, so a schedule begun on the 31st never skips a month.
 */
function addMonths(date: string, months: number): string {
  const [, year, month, day] = DATE.exec(date)!.map(Number) as [number, number, number, number]
  const first = new Date(Date.UTC(year, month - 1 + months, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  first.setUTCDate(Math.min(day, last))
  return first.toISOString().slice(0, 10)
}

function addInterval(date: string, count: number, unit: Unit): string {
  const every = interval(count)
  if (unit === 'day') return addDays(date, every)
  if (unit === 'week') return addDays(date, every * 7)
  return addMonths(date, unit === 'month' ? every : every * 12)
}

function interval(value: number): number {
  return Number.isInteger(value) && value >= 1 ? value : 1
}

/**
 * The dates a calendar pattern yields from `after` (exclusive) to `to`
 * (inclusive), in order. `after` null starts at the schedule's start.
 */
function* patternDates(schedule: Schedule, after: string | null, to: string): Generator<string> {
  const end = schedule.until !== undefined && schedule.until < to ? schedule.until : to
  const wanted = (date: string) => (after === null || date > after) && date <= end
  const { repeat, start } = schedule

  if (repeat.kind === 'none' || repeat.kind === 'after') {
    if (wanted(start)) yield start
    return
  }

  if (repeat.kind === 'weekly') {
    const days = [...new Set(repeat.days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))]
    if (days.length === 0) days.push(new Date(toDays(start) * DAY_MS).getUTCDay())
    const startDay = toDays(start)
    // Weeks are counted from the Sunday on or before the start.
    const firstWeek = startDay - new Date(startDay * DAY_MS).getUTCDay()
    const from = Math.max(startDay, after === null ? startDay : toDays(after) + 1)
    for (let day = from; day <= toDays(end); day += 1) {
      const week = Math.floor((day - firstWeek) / 7)
      if (week % interval(repeat.every) === 0 && days.includes(new Date(day * DAY_MS).getUTCDay())) yield fromDays(day)
    }
    return
  }

  const every = interval(repeat.every)
  if (repeat.kind === 'daily') {
    const startDay = toDays(start)
    const skipped = after === null ? 0 : Math.max(0, Math.floor((toDays(after) - startDay) / every) + 1)
    for (let day = startDay + skipped * every; day <= toDays(end); day += every) yield fromDays(day)
    return
  }

  const months = repeat.kind === 'monthly' ? every : every * 12
  for (let step = 0; ; step += 1) {
    const date = addMonths(start, step * months)
    if (date > end) return
    if (wanted(date)) yield date
  }
}

function resolved(outcome: Outcome): boolean {
  return outcome.state === 'done' || outcome.state === 'skipped'
}

/**
 * The next occurrence that is neither done nor skipped, or null when the
 * schedule has run out. Occurrences left untouched do not pile up: however
 * long a daily task is ignored, one occurrence is due, the oldest.
 */
export function nextDue(schedule: Schedule, outcomes: Outcome[]): string | null {
  const last = outcomes.filter(resolved).sort((a, b) => (a.scheduled < b.scheduled ? 1 : -1))[0]
  if (schedule.repeat.kind === 'after') {
    if (!last) return schedule.start
    const next = addInterval(last.on ?? last.scheduled, schedule.repeat.every, schedule.repeat.unit)
    return schedule.until !== undefined && next > schedule.until ? null : next
  }
  // Far enough ahead to hold the next date of any pattern this module accepts.
  const horizon = addDays(last?.scheduled ?? schedule.start, 366 * 100)
  for (const date of patternDates(schedule, last?.scheduled ?? null, horizon)) return date
  return null
}

/**
 * What is coming up to `to`: the occurrence due now, overdue or not, then the
 * dates the pattern yields after it. `today` decides what counts as overdue.
 */
export function upcoming(schedule: Schedule, outcomes: Outcome[], today: string, to: string): Upcoming[] {
  const next = nextDue(schedule, outcomes)
  if (next === null) return []
  const moved = new Map(outcomes.filter((outcome) => outcome.movedTo).map((outcome) => [outcome.scheduled, outcome.movedTo!]))
  const entry = (scheduled: string, projected: boolean): Upcoming => {
    const date = moved.get(scheduled) ?? scheduled
    return { date, scheduled, overdue: date < today, projected }
  }

  const list = [entry(next, false)]
  if (schedule.repeat.kind === 'after') {
    const { every, unit } = schedule.repeat
    // Later dates assume each one is completed on the day it falls due.
    let from = list[0]!.date < today ? today : list[0]!.date
    for (;;) {
      from = addInterval(from, every, unit)
      if (from > to || (schedule.until !== undefined && from > schedule.until)) break
      list.push(entry(from, true))
    }
  } else {
    // Dates between the one due and today are not listed: they are the same
    // neglected task, and it is already shown once as overdue.
    const yesterday = addDays(today, -1)
    for (const date of patternDates(schedule, next > yesterday ? next : yesterday, to)) list.push(entry(date, false))
  }
  return list.filter((item, index) => index === 0 || item.date <= to).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}

/** A real calendar date written `YYYY-MM-DD`; 30 February is not one. */
export function isCalendarDate(value: unknown): value is string {
  return typeof value === 'string' && DATE.test(value) && fromDays(toDays(value)) === value
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 999
}

/** A schedule read from storage, or null when it is not one this module accepts. */
export function parseSchedule(text: string): Schedule | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const { start, repeat, until, time, zone } = raw as { start?: unknown; repeat?: unknown; until?: unknown; time?: unknown; zone?: unknown }
  if (!isCalendarDate(start) || typeof repeat !== 'object' || repeat === null) return null
  if (until !== undefined && !isCalendarDate(until)) return null
  if ((time === undefined) !== (zone === undefined)) return null
  if (time !== undefined && (!isTimeOfDay(time) || !isZone(zone))) return null
  const { kind, every, days, unit } = repeat as { kind?: unknown; every?: unknown; days?: unknown; unit?: unknown }
  let parsed: Repeat
  if (kind === 'none') parsed = { kind }
  else if ((kind === 'daily' || kind === 'monthly' || kind === 'yearly') && isCount(every)) parsed = { kind, every }
  else if (kind === 'weekly' && isCount(every) && Array.isArray(days) && days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)) {
    parsed = { kind, every, days: [...new Set(days as number[])].sort() }
  } else if (kind === 'after' && isCount(every) && UNITS.includes(unit as Unit)) parsed = { kind, every, unit: unit as Unit }
  else return null
  return {
    start,
    repeat: parsed,
    ...(until === undefined ? {} : { until }),
    ...(time === undefined ? {} : { time: time as string, zone: zone as string }),
  }
}

export function formatSchedule(schedule: Schedule): string {
  return JSON.stringify(schedule)
}

/** The device's own calendar date, which is what "today" means for an all-day schedule. */
export function localToday(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${String(now.getDate()).padStart(2, '0')}`
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/

export function isTimeOfDay(value: unknown): value is string {
  return typeof value === 'string' && TIME.test(value)
}

/** A time zone this device knows by its IANA name. */
export function isZone(value: unknown): value is string {
  if (typeof value !== 'string' || value === '') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

function wallClock(instant: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(instant)
  const part = (type: string) => Number(parts.find((each) => each.type === type)!.value)
  return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'))
}

/**
 * The moment a calendar date and time of day name in a zone, in milliseconds.
 * A time the clocks skip in spring lands an hour later, and one they repeat in
 * autumn is its first occurrence.
 */
export function momentOf(date: string, time: string, zone: string): number {
  const [, hours, minutes] = TIME.exec(time)!.map(Number) as [number, number, number]
  const wall = toDays(date) * DAY_MS + hours * 3_600_000 + minutes * 60_000
  const offsetAt = (instant: number) => wallClock(instant, zone) - instant
  const first = wall - offsetAt(wall)
  const second = wall - offsetAt(first)
  return wallClock(second, zone) === wall ? second : first
}

/** The calendar date a moment falls on in a zone. */
export function dateInZone(instant: number, zone: string): string {
  return new Date(wallClock(instant, zone)).toISOString().slice(0, 10)
}

/** The moment of the occurrence a timed schedule puts on `date`, or null for an all-day schedule. */
export function occurrenceMoment(schedule: Schedule, date: string): number | null {
  return schedule.time !== undefined && schedule.zone !== undefined ? momentOf(date, schedule.time, schedule.zone) : null
}

/**
 * The date that is "today" for a schedule: the device's own for an all-day
 * one, and the date in the schedule's zone for a timed one, whose pattern and
 * outcomes are all dated there.
 */
export function todayFor(schedule: Schedule, now = new Date()): string {
  return schedule.zone !== undefined ? dateInZone(now.getTime(), schedule.zone) : localToday(now)
}

/** One line of what is coming for several scheduled things: an occurrence and the thing it is of. */
export interface Coming<T> extends Upcoming {
  of: T
  /** The date that was today for its schedule, which is the day it is done on when it is ticked off now. */
  today: string
  /** Whether it is the occurrence due now, the only one that can be ticked off: the later ones follow from it. */
  due: boolean
  /** The moment it falls at, for telling which of two comes first. */
  at: number
}

/**
 * What is coming over the next `days` for several scheduled things, soonest
 * first. Each is forecast from its own today, since a timed schedule is dated
 * in its own zone.
 */
export function forecast<T>(scheduled: { of: T; schedule: Schedule; outcomes: Outcome[] }[], days: number, now = new Date()): Coming<T>[] {
  const lines = scheduled.flatMap(({ of, schedule, outcomes }) => {
    const today = todayFor(schedule, now)
    const next = nextDue(schedule, outcomes)
    return upcoming(schedule, outcomes, today, addDays(today, days)).map((item): Coming<T> => {
      const [year, month, day] = item.date.split('-').map(Number) as [number, number, number]
      return { ...item, of, today, due: item.scheduled === next, at: occurrenceMoment(schedule, item.date) ?? new Date(year, month - 1, day).getTime() }
    })
  })
  return lines.sort((a, b) => a.at - b.at)
}

/**
 * What a version shows of a forecast: what is coming now and, where each
 * stood, the lines the change took off it. A line that was only estimated is
 * never one taken off, since every estimate moves when the one before it is
 * done.
 */
export function withTaken<T>(now: Coming<T>[], before: Coming<T>[], key: (line: Coming<T>) => string): { line: Coming<T>; taken: boolean }[] {
  const kept = new Set(now.map(key))
  const taken = before.filter((line) => !line.projected && !kept.has(key(line)))
  return [...taken.map((line) => ({ line, taken: true })), ...now.map((line) => ({ line, taken: false }))].sort((a, b) => a.line.at - b.line.at)
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** The pattern in words, such as "Every 2 weeks on Mon, Thu". */
export function describeRepeat(repeat: Repeat): string {
  const every = (unit: string, count: number) => (count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`)
  switch (repeat.kind) {
    case 'none':
      return 'Once'
    case 'daily':
      return every('day', repeat.every)
    case 'weekly':
      return repeat.days.length === 0
        ? every('week', repeat.every)
        : `${every('week', repeat.every)} on ${repeat.days.map((day) => WEEKDAYS[day]).join(', ')}`
    case 'monthly':
      return every('month', repeat.every)
    case 'yearly':
      return every('year', repeat.every)
    case 'after':
      return `${repeat.every} ${repeat.unit}${repeat.every === 1 ? '' : 's'} after completion`
  }
}
