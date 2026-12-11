import { describe, expect, it } from 'vitest'
import {
  dateInZone,
  describeRepeat,
  forecast,
  formatSchedule,
  momentOf,
  nextDue,
  occurrenceMoment,
  parseSchedule,
  todayFor,
  type Outcome,
  type Schedule,
  upcoming,
  withTaken,
} from './schedule'

const dates = (schedule: Schedule, outcomes: Outcome[], today: string, to: string) =>
  upcoming(schedule, outcomes, today, to).map((item) => item.date)

describe('patterns', () => {
  it('yields a single date when nothing repeats', () => {
    const once: Schedule = { start: '2026-03-10', repeat: { kind: 'none' } }
    expect(dates(once, [], '2026-03-01', '2026-12-31')).toEqual(['2026-03-10'])
    expect(nextDue(once, [{ scheduled: '2026-03-10', state: 'done' }])).toBeNull()
  })

  it('repeats every nth day', () => {
    const schedule: Schedule = { start: '2026-01-01', repeat: { kind: 'daily', every: 3 } }
    expect(dates(schedule, [], '2026-01-01', '2026-01-10')).toEqual(['2026-01-01', '2026-01-04', '2026-01-07', '2026-01-10'])
  })

  it('repeats weekly on chosen days, every other week', () => {
    // 2026-01-05 is a Monday.
    const schedule: Schedule = { start: '2026-01-05', repeat: { kind: 'weekly', every: 2, days: [1, 4] } }
    expect(dates(schedule, [], '2026-01-05', '2026-01-23')).toEqual(['2026-01-05', '2026-01-08', '2026-01-19', '2026-01-22'])
  })

  it('repeats weekly on the start day when no day is chosen', () => {
    const schedule: Schedule = { start: '2026-01-07', repeat: { kind: 'weekly', every: 1, days: [] } }
    expect(dates(schedule, [], '2026-01-07', '2026-01-21')).toEqual(['2026-01-07', '2026-01-14', '2026-01-21'])
  })

  it('falls on the last day of a month too short for the start day', () => {
    const schedule: Schedule = { start: '2026-01-31', repeat: { kind: 'monthly', every: 1 } }
    expect(dates(schedule, [], '2026-01-01', '2026-04-30')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'])
  })

  it('repeats yearly, with 29 February falling on the 28th outside leap years', () => {
    const schedule: Schedule = { start: '2028-02-29', repeat: { kind: 'yearly', every: 1 } }
    expect(dates(schedule, [], '2028-01-01', '2030-12-31')).toEqual(['2028-02-29', '2029-02-28', '2030-02-28'])
  })

  it('stops at its end date', () => {
    const schedule: Schedule = { start: '2026-01-01', repeat: { kind: 'daily', every: 1 }, until: '2026-01-03' }
    expect(dates(schedule, [], '2026-01-01', '2026-02-01')).toEqual(['2026-01-01', '2026-01-02', '2026-01-03'])
    expect(nextDue(schedule, [{ scheduled: '2026-01-03', state: 'done' }])).toBeNull()
  })
})

describe('outcomes', () => {
  const daily: Schedule = { start: '2026-01-01', repeat: { kind: 'daily', every: 1 } }

  it('moves on once an occurrence is done or skipped', () => {
    expect(nextDue(daily, [])).toBe('2026-01-01')
    expect(nextDue(daily, [{ scheduled: '2026-01-01', state: 'done' }])).toBe('2026-01-02')
    expect(
      nextDue(daily, [
        { scheduled: '2026-01-01', state: 'done' },
        { scheduled: '2026-01-02', state: 'skipped' },
      ]),
    ).toBe('2026-01-03')
  })

  it('keeps one overdue occurrence however long a task is ignored', () => {
    const list = upcoming(daily, [{ scheduled: '2026-01-01', state: 'done' }], '2026-03-01', '2026-03-03')
    expect(list.filter((item) => item.overdue).map((item) => item.scheduled)).toEqual(['2026-01-02'])
  })

  it('shows a moved occurrence on its new date and leaves the pattern alone', () => {
    const weekly: Schedule = { start: '2026-01-05', repeat: { kind: 'weekly', every: 1, days: [1] } }
    const list = upcoming(weekly, [{ scheduled: '2026-01-05', state: 'open', movedTo: '2026-01-07' }], '2026-01-01', '2026-01-19')
    expect(list.map((item) => [item.scheduled, item.date])).toEqual([
      ['2026-01-05', '2026-01-07'],
      ['2026-01-12', '2026-01-12'],
      ['2026-01-19', '2026-01-19'],
    ])
  })

  it('counts "days after completion" from the day it was completed', () => {
    const after: Schedule = { start: '2026-01-01', repeat: { kind: 'after', every: 10, unit: 'day' } }
    expect(nextDue(after, [])).toBe('2026-01-01')
    expect(nextDue(after, [{ scheduled: '2026-01-01', state: 'done', on: '2026-01-04' }])).toBe('2026-01-14')
  })

  it('counts weeks, months and years after completion too', () => {
    const done: Outcome[] = [{ scheduled: '2026-01-01', state: 'done', on: '2026-01-31' }]
    const after = (every: number, unit: 'week' | 'month' | 'year'): Schedule => ({
      start: '2026-01-01',
      repeat: { kind: 'after', every, unit },
    })
    expect(nextDue(after(2, 'week'), done)).toBe('2026-02-14')
    expect(nextDue(after(1, 'month'), done)).toBe('2026-02-28')
    expect(nextDue(after(3, 'year'), done)).toBe('2029-01-31')
    expect(describeRepeat(after(2, 'week').repeat)).toBe('2 weeks after completion')
  })

  it('projects later "after completion" dates and marks them as such', () => {
    const after: Schedule = { start: '2026-01-01', repeat: { kind: 'after', every: 10, unit: 'day' } }
    const list = upcoming(after, [{ scheduled: '2026-01-01', state: 'done', on: '2026-01-04' }], '2026-01-05', '2026-02-05')
    expect(list.map((item) => [item.date, item.projected])).toEqual([
      ['2026-01-14', false],
      ['2026-01-24', true],
      ['2026-02-03', true],
    ])
  })

  it('changes only the future when the pattern changes', () => {
    const done: Outcome[] = [{ scheduled: '2026-01-01', state: 'done' }, { scheduled: '2026-01-02', state: 'done' }]
    const changed: Schedule = { start: '2026-01-01', repeat: { kind: 'daily', every: 7 } }
    expect(nextDue(changed, done)).toBe('2026-01-08')
  })
})

describe('stored schedules', () => {
  it('reads back what it wrote', () => {
    const schedule: Schedule = { start: '2026-01-05', repeat: { kind: 'weekly', every: 2, days: [1, 4] }, until: '2026-06-01' }
    expect(parseSchedule(formatSchedule(schedule))).toEqual(schedule)
  })

  it('refuses anything that is not a schedule', () => {
    for (const text of [
      'nonsense',
      '{}',
      '{"start":"2026-02-30","repeat":{"kind":"none"}}',
      '{"start":"2026-01-01","repeat":{"kind":"daily","every":0}}',
      '{"start":"2026-01-01","repeat":{"kind":"weekly","every":1,"days":[7]}}',
      '{"start":"2026-01-01","repeat":{"kind":"hourly","every":1}}',
      '{"start":"2026-01-01","repeat":{"kind":"after","every":2,"unit":"fortnight"}}',
      '{"start":"2026-01-01","repeat":{"kind":"none"},"until":"soon"}',
    ]) {
      expect(parseSchedule(text)).toBeNull()
    }
  })

  it('describes a pattern in words', () => {
    expect(describeRepeat({ kind: 'weekly', every: 2, days: [1, 4] })).toBe('Every 2 weeks on Mon, Thu')
    expect(describeRepeat({ kind: 'daily', every: 1 })).toBe('Every day')
    expect(describeRepeat({ kind: 'after', every: 10, unit: 'day' })).toBe('10 days after completion')
  })
})

describe('a schedule with a time', () => {
  const iso = (instant: number) => new Date(instant).toISOString()

  it('names one moment for every reader', () => {
    expect(iso(momentOf('2026-01-15', '15:00', 'America/Chicago'))).toBe('2026-01-15T21:00:00.000Z')
    expect(iso(momentOf('2026-07-15', '15:00', 'America/Chicago'))).toBe('2026-07-15T20:00:00.000Z')
    expect(iso(momentOf('2026-07-15', '09:30', 'Asia/Kolkata'))).toBe('2026-07-15T04:00:00.000Z')
  })

  it('keeps its hour in its own zone when the clocks change there', () => {
    const schedule = parseSchedule(
      formatSchedule({ start: '2026-03-01', repeat: { kind: 'weekly', every: 1, days: [] }, time: '09:00', zone: 'America/Chicago' }),
    )!
    const dates = upcoming(schedule, [], '2026-03-01', '2026-03-15').map((item) => item.scheduled)
    expect(dates).toEqual(['2026-03-01', '2026-03-08', '2026-03-15'])
    expect(dates.map((date) => iso(occurrenceMoment(schedule, date)!))).toEqual([
      '2026-03-01T15:00:00.000Z',
      '2026-03-08T14:00:00.000Z',
      '2026-03-15T14:00:00.000Z',
    ])
  })

  it('moves a time the clocks skip an hour later, and takes the first of a repeated one', () => {
    expect(iso(momentOf('2026-03-08', '02:30', 'America/Chicago'))).toBe('2026-03-08T08:30:00.000Z')
    expect(iso(momentOf('2026-11-01', '01:30', 'America/Chicago'))).toBe('2026-11-01T06:30:00.000Z')
  })

  it('dates its occurrences in its own zone, whatever the reader\'s date is', () => {
    const schedule = { start: '2026-05-05', repeat: { kind: 'daily', every: 1 } as const, time: '23:00', zone: 'America/Chicago' }
    // 03:30 UTC on the 6th is still the evening of the 5th in Chicago.
    const now = new Date('2026-05-06T03:30:00Z')
    expect(dateInZone(now.getTime(), 'America/Chicago')).toBe('2026-05-05')
    expect(todayFor(schedule, now)).toBe('2026-05-05')
    expect(nextDue(schedule, [{ scheduled: '2026-05-05', state: 'done', on: todayFor(schedule, now) }])).toBe('2026-05-06')
  })

  it('has no moment without a time', () => {
    expect(occurrenceMoment({ start: '2026-05-05', repeat: { kind: 'none' } }, '2026-05-05')).toBeNull()
  })

  it('is read only with both a real time and a real zone', () => {
    const base = { start: '2026-05-05', repeat: { kind: 'none' } }
    expect(parseSchedule(JSON.stringify({ ...base, time: '15:00', zone: 'Europe/Paris' }))).toEqual({ ...base, time: '15:00', zone: 'Europe/Paris' })
    expect(parseSchedule(JSON.stringify({ ...base, time: '15:00' }))).toBeNull()
    expect(parseSchedule(JSON.stringify({ ...base, zone: 'Europe/Paris' }))).toBeNull()
    expect(parseSchedule(JSON.stringify({ ...base, time: '25:00', zone: 'Europe/Paris' }))).toBeNull()
    expect(parseSchedule(JSON.stringify({ ...base, time: '15:00', zone: 'Mars/Olympus' }))).toBeNull()
  })
})

describe('what is coming for several records', () => {
  const now = new Date(2026, 2, 1, 12)
  const weekly: Schedule = { start: '2026-03-02', repeat: { kind: 'weekly', every: 1, days: [1] } }
  const once: Schedule = { start: '2026-03-05', repeat: { kind: 'none' } }

  it('lists every occurrence in the days ahead, soonest first, whichever record it is of', () => {
    const lines = forecast(
      [
        { of: 'bins', schedule: weekly, outcomes: [] },
        { of: 'dentist', schedule: once, outcomes: [] },
      ],
      10,
      now,
    )
    expect(lines.map((line) => `${line.of} ${line.date}`)).toEqual(['bins 2026-03-02', 'dentist 2026-03-05', 'bins 2026-03-09'])
  })

  it('marks only the occurrence due now for each record, since the later ones follow from it', () => {
    const lines = forecast([{ of: 'bins', schedule: weekly, outcomes: [{ scheduled: '2026-03-02', state: 'done' }] }], 20, now)
    expect(lines.map((line) => [line.scheduled, line.due])).toEqual([
      ['2026-03-09', true],
      ['2026-03-16', false],
    ])
  })

  it('keeps an overdue occurrence, however far back, ahead of everything else', () => {
    const lines = forecast(
      [
        { of: 'dentist', schedule: once, outcomes: [] },
        { of: 'passport', schedule: { start: '2025-11-01', repeat: { kind: 'none' } }, outcomes: [] },
      ],
      10,
      now,
    )
    expect(lines.map((line) => [line.of, line.overdue])).toEqual([
      ['passport', true],
      ['dentist', false],
    ])
  })

  it('lists nothing for a record whose schedule is finished', () => {
    expect(forecast([{ of: 'dentist', schedule: once, outcomes: [{ scheduled: '2026-03-05', state: 'done' }] }], 60, now)).toEqual([])
  })

  it('shows a version the lines its change took off, where they stood among what is still coming', () => {
    const coming = (done: Outcome[], dentist: Outcome[]) =>
      forecast(
        [
          { of: 'bins', schedule: weekly, outcomes: done },
          { of: 'dentist', schedule: once, outcomes: dentist },
        ],
        10,
        now,
      )
    const key = (line: { of: string; scheduled: string }) => `${line.of}:${line.scheduled}`
    const shown = withTaken(coming([{ scheduled: '2026-03-02', state: 'done' }], [{ scheduled: '2026-03-05', state: 'done' }]), coming([], []), key)
    expect(shown.map(({ line, taken }) => `${line.of} ${line.scheduled}${taken ? ' taken' : ''}`)).toEqual(['bins 2026-03-02 taken', 'dentist 2026-03-05 taken', 'bins 2026-03-09'])
  })

  it('never shows an estimate as taken off, since every estimate moves when the one before it is done', () => {
    const after: Schedule = { start: '2026-03-02', repeat: { kind: 'after', every: 3, unit: 'day' } }
    const coming = (outcomes: Outcome[]) => forecast([{ of: 'filter', schedule: after, outcomes }], 10, now)
    const before = coming([])
    expect(before.some((line) => line.projected)).toBe(true)
    const shown = withTaken(coming([{ scheduled: '2026-03-02', state: 'done', on: '2026-03-03' }]), before, (line) => `${line.of}:${line.scheduled}`)
    expect(shown.filter(({ taken }) => taken).map(({ line }) => line.scheduled)).toEqual(['2026-03-02'])
  })
})
