import type { CollectionChannel } from '@mind-meld/document/collab/collection-channel'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ACROSS_MIDNIGHT,
  axisOf,
  beforeOf,
  beginsFrom,
  canFree,
  chartPaths,
  chartScale,
  cutAt,
  cutFor,
  cutForTyped,
  cutLabel,
  cutOf,
  DAY,
  discardHistory,
  DISCARD_ROUNDS,
  DROP_ALL,
  fullness,
  hasUnmeasured,
  KEEP_ALL,
  measure,
  NO_CHOICES,
  positionOf,
  rejoined,
  rowFigure,
  totals,
  typedValue,
  withAll,
  withDeleted,
  without,
  withOwn,
  type HistorySizes,
  type Row,
} from './free-storage'

const D1 = Date.UTC(2026, 11, 1)
const D2 = D1 + DAY
const D3 = D2 + DAY
const NOW = D3 + 15 * 60 * 60 * 1000

/** A document whose history began on 1 December and runs to today, 3 December. */
const sizes = (over: Partial<HistorySizes> = {}): HistorySizes => ({
  stored: 1000,
  contents: 400,
  days: [
    { day: '2026-12-01', start: D1, frees: 0, bytes: 100 },
    { day: '2026-12-02', start: D2, frees: 100, bytes: 300 },
    { day: '2026-12-03', start: D3, frees: 400, bytes: 200 },
  ],
  complete: true,
  ...over,
})

const row = (room: string, measured: HistorySizes | null, bytes = 1000): Row => ({ room, bytes, measured: measured && measure(measured) })

describe('what a cut frees of a document', () => {
  it("is the server's figure for the day the cut falls before", () => {
    expect(rowFigure(row('a', sizes()), withAll(NO_CHOICES, D2))).toEqual({ of: 1000, frees: 100, pending: true, deleted: false })
    expect(rowFigure(row('a', sizes()), withAll(NO_CHOICES, D3)).frees).toBe(400)
  })

  it("is everything the history holds when it is all dropped, which ends at the last day's figures", () => {
    expect(rowFigure(row('a', sizes()), withAll(NO_CHOICES, DROP_ALL)).frees).toBe(600)
  })

  it('is nothing, and nothing to do, at or before the first day of its history', () => {
    expect(rowFigure(row('a', sizes()), NO_CHOICES)).toEqual({ of: 1000, frees: 0, pending: false, deleted: false })
    expect(rowFigure(row('a', sizes()), withAll(NO_CHOICES, D1)).pending).toBe(false)
    expect(rowFigure(row('a', sizes()), withAll(NO_CHOICES, D1 - 5 * DAY)).frees).toBe(0)
  })

  it('is everything it stores once it is to be deleted, whatever its date', () => {
    const choices = withDeleted(withAll(NO_CHOICES, D2), 'a', true)
    expect(rowFigure(row('a', sizes()), choices)).toEqual({ of: 1000, frees: 1000, pending: true, deleted: true })
    expect(rowFigure(row('a', null, 700), choices)).toEqual({ of: 700, frees: 700, pending: true, deleted: true })
    expect(rowFigure(row('a', sizes()), withDeleted(choices, 'a', false)).frees).toBe(100)
  })

  it('is unknown, not guessed, while its figures have not come or that day is not yet measured', () => {
    expect(rowFigure(row('a', null), withAll(NO_CHOICES, D2))).toEqual({ of: 1000, frees: null, pending: null, deleted: false })
    const partial = sizes({ complete: false, days: [sizes().days[0]!, { ...sizes().days[1]!, frees: null, bytes: null }, { ...sizes().days[2]!, bytes: null }] })
    expect(rowFigure(row('a', partial), withAll(NO_CHOICES, D2)).frees).toBeNull()
    expect(rowFigure(row('a', partial), withAll(NO_CHOICES, D3)).frees).toBe(400)
    expect(rowFigure(row('a', partial), withAll(NO_CHOICES, DROP_ALL)).frees).toBeNull()
  })

  it('reads what it stores from its own figures once they come', () => {
    expect(rowFigure(row('a', sizes(), 900), NO_CHOICES).of).toBe(1000)
  })

  it('is nothing for a document with no history', () => {
    expect(rowFigure(row('a', { stored: 50, contents: 50, days: [], complete: true }), withAll(NO_CHOICES, DROP_ALL))).toMatchObject({ frees: 0, pending: false })
  })
})

describe('a document with days that will never be measured', () => {
  /** The room finished measuring, and 2 December's figure is not measured: the document is too large to measure it. */
  const unmeasured = sizes({ days: [sizes().days[0]!, { ...sizes().days[1]!, frees: null, bytes: null }, { ...sizes().days[2]!, bytes: null }] })
  const D4 = D3 + DAY
  const longer = sizes({
    stored: 1200,
    contents: 400,
    days: [...sizes().days.slice(0, 2), { ...sizes().days[2]!, frees: null, bytes: null }, { day: '2026-12-04', start: D4, frees: 500, bytes: 300 }],
  })

  it('is not cut before such a day: it is cut at the nearest earlier day measured, or not at all', () => {
    expect(cutFor(measure(unmeasured), D2)).toBe(KEEP_ALL)
    expect(cutFor(measure(longer), D3)).toBe(D2)
    expect(cutFor(measure(longer), D4)).toBe(D4)
    expect(cutFor(measure(longer), DROP_ALL)).toBe(DROP_ALL)
    expect(rowFigure(row('a', unmeasured), withAll(NO_CHOICES, D2))).toEqual({ of: 1000, frees: 0, pending: false, deleted: false })
    expect(rowFigure(row('a', longer), withAll(NO_CHOICES, D3))).toMatchObject({ frees: 100, pending: true })
  })

  it('still offers the days measured and dropping everything, whose figure is what the room says is left', () => {
    expect(rowFigure(row('a', unmeasured), withAll(NO_CHOICES, D3)).frees).toBe(400)
    expect(rowFigure(row('a', unmeasured), withAll(NO_CHOICES, DROP_ALL)).frees).toBe(600)
  })

  it('leaves nothing unknown, so the total can be freed', () => {
    const figures = totals([row('a', unmeasured), row('b', longer)], withAll(NO_CHOICES, D3))
    expect(figures).toMatchObject({ frees: 400 + 100, unknown: 0 })
    expect(canFree(figures)).toBe(true)
  })

  it('is told apart from one still being measured', () => {
    expect(hasUnmeasured(measure(unmeasured))).toBe(true)
    expect(hasUnmeasured(measure({ ...unmeasured, complete: false }))).toBe(false)
    expect(hasUnmeasured(measure(sizes()))).toBe(false)
    expect(cutFor(measure({ ...unmeasured, complete: false }), D2)).toBe(D2)
  })
})

describe('what freeing says of a change across midnight', () => {
  it('says changes still being made at midnight go with the day they began in, so a cut can take what was changed just after it', () => {
    expect(ACROSS_MIDNIGHT).toContain('Changes still being made at that moment are kept with the day they began in')
    expect(ACROSS_MIDNIGHT).toContain('can also discard what was changed shortly after its midnight')
  })
})

describe('a document’s own date', () => {
  it('stands while the cut for all moves, until its Reset rejoins it', () => {
    let choices = withOwn(withAll(NO_CHOICES, D2), 'a', D3)
    choices = withAll(choices, D1)
    expect(cutOf(choices, 'a')).toBe(D3)
    expect(cutOf(choices, 'b')).toBe(D1)
    choices = rejoined(choices, 'a')
    expect(cutOf(choices, 'a')).toBe(D1)
  })

  it('is today once its history is dropped', () => {
    expect(cutOf(withOwn(NO_CHOICES, 'a', DROP_ALL), 'a')).toBe(DROP_ALL)
  })

  it('is gone with its deletion once the document is done, leaving the rest pending', () => {
    let choices = withDeleted(withOwn(withOwn(NO_CHOICES, 'a', D2), 'b', D3), 'c', true)
    choices = without(choices, ['a', 'c'])
    expect(choices.own).toEqual(new Map([['b', D3]]))
    expect(choices.deleted.size).toBe(0)
  })
})

describe('the total', () => {
  const rows = [row('a', sizes()), row('b', sizes({ stored: 500, days: [{ day: '2026-12-02', start: D2, frees: 0, bytes: 50 }, { day: '2026-12-03', start: D3, frees: 50, bytes: 20 }] }), 480), row('c', null, 300)]

  it('adds up what each document frees and what the collection would store after', () => {
    const choices = withDeleted(withOwn(withAll(NO_CHOICES, D3), 'c', KEEP_ALL), 'c', true)
    expect(totals(rows, choices)).toEqual({ stored: 1800, frees: 400 + 50 + 300, after: 1050, pending: 3, unknown: 0 })
  })

  it('is unknown while any part of it is, and cannot be freed then', () => {
    const figures = totals(rows, withAll(NO_CHOICES, D3))
    expect(figures).toMatchObject({ frees: null, after: null, unknown: 1 })
    expect(canFree(figures)).toBe(false)
  })

  it('is known while nothing is cut, and has nothing to free', () => {
    const figures = totals(rows, NO_CHOICES)
    expect(figures).toEqual({ stored: 1800, frees: 0, after: 1800, pending: 0, unknown: 0 })
    expect(canFree(figures)).toBe(false)
  })

  it('can be freed once something is chosen and all of it is known', () => {
    expect(canFree(totals(rows, withDeleted(NO_CHOICES, 'c', true)))).toBe(true)
  })

  it('is coloured past 90% of the limit and again past it', () => {
    expect(fullness(90, 100)).toBe('fine')
    expect(fullness(91, 100)).toBe('warn')
    expect(fullness(100, 100)).toBe('warn')
    expect(fullness(101, 100)).toBe('danger')
  })
})

describe('the days a cut falls on', () => {
  const axis = axisOf([D2 + 3600_000, D1 + 7200_000], NOW)

  it('run from the earliest day of any document to today', () => {
    expect(axis).toEqual({ first: D1, days: 3 })
    expect(axisOf([], NOW)).toEqual({ first: D3, days: 1 })
  })

  it('keep everything at the start, drop everything at the end, and cut before each day between', () => {
    expect(cutAt(0, axis)).toBe(KEEP_ALL)
    expect(cutAt(1, axis)).toBe(D2)
    expect(cutAt(2, axis)).toBe(D3)
    expect(cutAt(3, axis)).toBe(DROP_ALL)
    for (const position of [0, 1, 2, 3]) expect(positionOf(cutAt(position, axis), axis)).toBe(position)
  })

  it('send midnight UTC of the chosen day, and for dropping all a time past now', () => {
    expect(beforeOf(D2, NOW)).toBe(D2)
    expect(beforeOf(DROP_ALL, NOW)).toBeGreaterThan(NOW)
  })
})

describe('the date of a cut', () => {
  const axis = { first: D1, days: 3 }

  it('reads as the local date of the midnight UTC it falls at', () => {
    expect(cutLabel(D2, axis, 'en-GB', 'Asia/Tokyo')).toBe('2 Dec 2026')
    expect(cutLabel(D2, axis, 'en-GB', 'America/New_York')).toBe('1 Dec 2026')
    expect(cutLabel(DROP_ALL, axis, 'en-GB', 'America/New_York')).toBe('Today')
    expect(cutLabel(KEEP_ALL, axis, 'en-GB', 'UTC')).toBe('1 Dec 2026')
  })

  it('is named to the minute in the last step, in local time', () => {
    const named = beginsFrom(D2, 'en-GB', 'America/New_York')
    expect(named).toContain('1 December 2026')
    expect(named).toContain('19:00')
    expect(beginsFrom(DROP_ALL)).toMatch(/^now/)
  })

  it('picks, when typed, the UTC day whose midnight falls on that local date', () => {
    expect(cutForTyped('2026-12-02', axis, 'Asia/Tokyo')).toBe(D2)
    expect(cutForTyped('2026-12-01', axis, 'America/New_York')).toBe(D2)
    expect(cutForTyped('2026-12-02', axis, 'UTC')).toBe(D2)
  })

  it('is held to the days there are when typed', () => {
    expect(cutForTyped('2026-11-20', axis, 'UTC')).toBe(KEEP_ALL)
    expect(cutForTyped('2026-12-01', axis, 'UTC')).toBe(KEEP_ALL)
    expect(cutForTyped('2026-12-03', axis, 'UTC')).toBe(D3)
    expect(cutForTyped('2026-12-04', axis, 'UTC')).toBe(DROP_ALL)
    expect(cutForTyped('2026-12-03', axis, 'America/New_York')).toBe(DROP_ALL)
    expect(cutForTyped('', axis)).toBeNull()
    expect(cutForTyped('2026-13-40', axis, 'UTC')).toBeNull()
  })

  it('shows in a date field as the same local date, and today for dropping all', () => {
    expect(typedValue(D2, axis, NOW, 'America/New_York')).toBe('2026-12-01')
    expect(typedValue(DROP_ALL, axis, NOW, 'Asia/Tokyo')).toBe('2026-12-04')
    expect(cutForTyped(typedValue(D2, axis, NOW, 'America/New_York'), axis, 'America/New_York')).toBe(D2)
  })
})

describe('a document’s chart', () => {
  const axis = { first: D1, days: 3 }
  const heightsOf = (line: string) => line.split(' L').map((point) => Math.round((100 - Number(point.replace(/^M/, '').split(',')[1])) * 100) / 100)
  const daily = (bytes: (number | null)[]) =>
    measure(sizes({ days: bytes.map((each, index) => ({ day: '', start: D1 + index * DAY, frees: 0, bytes: each })) }))

  it('places each day at the middle of its day on the axis, from where its history starts', () => {
    const measured = measure(sizes({ days: [{ day: '2026-12-02', start: D2, frees: 0, bytes: 50 }, { day: '2026-12-03', start: D3, frees: 50, bytes: 100 }] }))
    const { line, area } = chartPaths(measured, axis, 100)
    expect(line).toBe('M1.5,52.00 L2.5,4.00')
    expect(area).toBe('M1,100 L1,52.00 L1.5,52.00 L2.5,4.00 L3,4.00 L3,100 Z')
  })

  it('shares one scale across documents, the largest day of any, so heights compare between them', () => {
    const heavy = daily([1000, 3000, 2000])
    const light = daily([100, 300, 200])
    const scale = chartScale([heavy, light])
    expect(scale).toBe(3000)
    expect(heightsOf(chartPaths(heavy, axis, scale).line)).toEqual([32, 96, 64])
    expect(heightsOf(chartPaths(light, axis, scale).line)).toEqual([3.2, 9.6, 6.4])
  })

  it('takes its scale only from days measured', () => {
    expect(chartScale([daily([null, 40, null]), daily([10, null])])).toBe(40)
    expect(chartScale([daily([null, null])])).toBe(0)
  })

  it('draws flat when every day of every document is zero', () => {
    const empty = [daily([0, 0, 0]), daily([0, null])]
    const scale = chartScale(empty)
    expect(scale).toBe(0)
    for (const measured of empty) expect(chartPaths(measured, axis, scale).line).not.toContain('NaN')
    expect(heightsOf(chartPaths(empty[0]!, axis, scale).line)).toEqual([0, 0, 0])
  })

  it('leaves out a day that will never be measured, drawing no size for it', () => {
    const measured = measure(sizes({ stored: 100, contents: 40, days: [{ day: '2026-12-01', start: D1, frees: 0, bytes: null }, { day: '2026-12-02', start: D2, frees: null, bytes: 10 }, { day: '2026-12-03', start: D3, frees: 50, bytes: 5 }] }))
    const { line, area } = chartPaths(measured, axis, 10)
    expect(line).toBe('M1.5,4.00 L2.5,52.00')
    expect(area).toBe('M1,100 L1,4.00 L1.5,4.00 L2.5,52.00 L3,52.00 L3,100 Z')
    const broken = measure(sizes({ days: [{ day: '', start: D1, frees: 0, bytes: 10 }, { day: '', start: D2, frees: null, bytes: null }, { day: '', start: D3, frees: null, bytes: 10 }] }))
    expect(chartPaths(broken, axis, 10).line).toBe('M0.5,4.00 M2.5,4.00')
  })

  it('draws a day not yet measured on the baseline', () => {
    const measured = measure(sizes({ stored: 100, complete: false, days: [{ day: '2026-12-01', start: D1, frees: 0, bytes: null }, { day: '2026-12-02', start: D2, frees: null, bytes: 10 }] }))
    expect(chartPaths(measured, axis, 10).line).toBe('M0.5,100.00 L1.5,4.00')
  })
})

describe('discarding a document’s history', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** A collection's channel whose room answers each discard in turn with `answers`, the last again once they run out. `asked` holds the instant each asked for, and `sent` each list as it was sent. */
  function room(answers: { storedBefore: number; storedAfter: number; underway?: boolean }[]) {
    const asked: unknown[] = []
    const sent: unknown[] = []
    const channel = {
      change: async (changes: { before: number }[], accepting: { confirm?: boolean }) => {
        sent.push({ changes, ...accepting })
        asked.push({ before: changes[0]!.before })
        return [{ change: 0, op: 'discard_history', ...answers[Math.min(asked.length, answers.length) - 1] }]
      },
    } as unknown as CollectionChannel
    return { asked, sent, channel }
  }

  it('asks again with the same instant while the room says part of it is still to be carried out, and answers from the first stored to the last', async () => {
    const { asked, sent, channel } = room([{ storedBefore: 900, storedAfter: 700, underway: true }, { storedBefore: 700, storedAfter: 500, underway: true }, { storedBefore: 500, storedAfter: 400 }])
    expect(await discardHistory(channel, 'a', D2)).toEqual({ storedBefore: 900, storedAfter: 400, underway: false })
    expect(asked).toEqual([{ before: D2 }, { before: D2 }, { before: D2 }])
    // The screen asked already, so each is sent accepted.
    expect(sent[0]).toEqual({ changes: [{ op: 'discard_history', document: 'a', before: D2 }], confirm: true })
  })

  it('stops asking after a bounded number of times, saying part is still to go', async () => {
    const { asked, channel } = room([{ storedBefore: 900, storedAfter: 800, underway: true }])
    expect(await discardHistory(channel, 'a', D2)).toEqual({ storedBefore: 900, storedAfter: 800, underway: true })
    expect(asked).toHaveLength(DISCARD_ROUNDS)
  })
})
