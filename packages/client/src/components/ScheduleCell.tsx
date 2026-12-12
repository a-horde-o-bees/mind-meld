import {
  UNITS,
  addDays,
  describeRepeat,
  formatSchedule,
  localToday,
  nextDue,
  occurrenceMoment,
  parseSchedule,
  todayFor,
  type Outcome,
  type Repeat,
  type Schedule,
  type Unit,
} from '@mind-meld/document/lib/schedule'
import { Menu } from './ui'

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const REPEAT_LABELS: Record<Repeat['kind'], string> = {
  none: 'Does not repeat',
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  yearly: 'Yearly',
  after: 'After completion',
}

function withKind(kind: Repeat['kind']): Repeat {
  if (kind === 'none') return { kind }
  if (kind === 'weekly') return { kind, every: 1, days: [] }
  if (kind === 'after') return { kind, every: 1, unit: 'week' }
  return { kind, every: 1 }
}

export function shortDate(date: string, today: string): string {
  if (date === today) return 'Today'
  if (date === addDays(today, 1)) return 'Tomorrow'
  if (date === addDays(today, -1)) return 'Yesterday'
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: date.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric',
  })
}

/**
 * How one occurrence reads on this device. A timed one is shown at the
 * reader's own date and hour, which can be a different date from the one the
 * schedule's zone puts it on.
 */
export function whenLabel(schedule: Schedule, date: string, now = new Date()): { text: string; overdue: boolean; at: number } {
  const moment = occurrenceMoment(schedule, date)
  if (moment === null) {
    const [year, month, day] = date.split('-').map(Number) as [number, number, number]
    return { text: shortDate(date, localToday(now)), overdue: date < localToday(now), at: new Date(year, month - 1, day).getTime() }
  }
  const local = new Date(moment)
  const time = local.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return { text: `${shortDate(localToday(local), localToday(now))}, ${time}`, overdue: moment < now.getTime(), at: moment }
}

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

/** "Chicago time" for `America/Chicago`. */
function zoneLabel(zone: string): string {
  return `${zone.split('/').pop()!.replace(/_/g, ' ')} time`
}

export function ScheduleCell({
  value,
  outcomes,
  readOnly,
  onChange,
  onOutcome,
}: {
  value: string | null
  outcomes: Outcome[]
  readOnly: boolean
  onChange: (value: string | null) => void
  onOutcome: (outcome: Outcome) => void
}) {
  const schedule = value === null ? null : parseSchedule(value)
  // Outcomes of a timed schedule are dated in its zone, like its pattern.
  const today = schedule ? todayFor(schedule) : localToday()
  const due = schedule ? nextDue(schedule, outcomes) : null
  const shown = due === null ? null : outcomes.find((outcome) => outcome.scheduled === due)?.movedTo ?? due
  const write = (next: Schedule) => onChange(formatSchedule(next))

  const when = schedule && shown !== null ? whenLabel(schedule, shown) : null
  const label = !schedule ? (
    <span className="schedule__none">Set a schedule</span>
  ) : shown === null ? (
    <span className="schedule__none">Finished</span>
  ) : (
    <span className={when!.overdue ? 'schedule__overdue' : undefined}>
      {when!.text}
      {schedule.repeat.kind !== 'none' && <span className="schedule__repeat"> ↻</span>}
    </span>
  )

  return (
    <span className="schedule">
      {schedule && due !== null && !readOnly && (
        <button
          type="button"
          className="schedule__done"
          title="Mark this occurrence done"
          aria-label="Mark this occurrence done"
          onClick={() => onOutcome({ scheduled: due, state: 'done', on: today })}
        >
          ✓
        </button>
      )}
      {readOnly ? (
        label
      ) : (
        <Menu label={label} title={schedule ? describeRepeat(schedule.repeat) : 'Set a schedule'} className="schedule__trigger">
          {() => (
            <div className="schedule__editor">
              <label>
                Starts
                <input
                  type="date"
                  value={schedule?.start ?? ''}
                  onChange={(event) => {
                    if (event.target.value === '') onChange(null)
                    else write({ ...(schedule ?? { repeat: { kind: 'none' } }), start: event.target.value })
                  }}
                />
              </label>
              {schedule && (
                <>
                  <label>
                    Time
                    <input
                      type="time"
                      value={schedule.time ?? ''}
                      onChange={(event) => {
                        const { time: _time, zone: _zone, ...rest } = schedule
                        write(event.target.value === '' ? rest : { ...rest, time: event.target.value, zone: schedule.zone ?? deviceZone() })
                      }}
                    />
                  </label>
                  {schedule.zone !== undefined && (
                    <p className="schedule__history" title="Every user sees this at the same moment, in their own time">
                      {zoneLabel(schedule.zone)}
                    </p>
                  )}
                  <label>
                    Repeats
                    <select
                      value={schedule.repeat.kind}
                      onChange={(event) => write({ ...schedule, repeat: withKind(event.target.value as Repeat['kind']) })}
                    >
                      {Object.entries(REPEAT_LABELS).map(([kind, text]) => (
                        <option key={kind} value={kind}>
                          {text}
                        </option>
                      ))}
                    </select>
                  </label>
                  {schedule.repeat.kind !== 'none' && (
                    <label>
                      {schedule.repeat.kind === 'after' ? 'After' : 'Every'}
                      <input
                        type="number"
                        min={1}
                        max={999}
                        value={schedule.repeat.every}
                        onChange={(event) => {
                          const count = Math.max(1, Math.min(999, Math.floor(Number(event.target.value)) || 1))
                          const repeat = schedule.repeat
                          if (repeat.kind !== 'none') write({ ...schedule, repeat: { ...repeat, every: count } })
                        }}
                      />
                      {schedule.repeat.kind === 'after' && (
                        <select
                          aria-label="Unit"
                          value={schedule.repeat.unit}
                          onChange={(event) => {
                            const repeat = schedule.repeat
                            if (repeat.kind === 'after') write({ ...schedule, repeat: { ...repeat, unit: event.target.value as Unit } })
                          }}
                        >
                          {UNITS.map((unit) => (
                            <option key={unit} value={unit}>
                              {unit}s
                            </option>
                          ))}
                        </select>
                      )}
                    </label>
                  )}
                  {schedule.repeat.kind === 'weekly' && (
                    <div className="schedule__days" role="group" aria-label="On these days">
                      {WEEKDAYS.map((letter, day) => {
                        const repeat = schedule.repeat as Extract<Repeat, { kind: 'weekly' }>
                        const on = repeat.days.includes(day)
                        return (
                          <button
                            key={day}
                            type="button"
                            className={on ? 'is-on' : ''}
                            aria-pressed={on}
                            title={WEEKDAY_NAMES[day]}
                            onClick={() =>
                              write({
                                ...schedule,
                                repeat: {
                                  ...repeat,
                                  days: on ? repeat.days.filter((other) => other !== day) : [...repeat.days, day].sort(),
                                },
                              })
                            }
                          >
                            {letter}
                          </button>
                        )
                      })}
                    </div>
                  )}
                  {schedule.repeat.kind !== 'none' && (
                    <label>
                      Ends
                      <input
                        type="date"
                        value={schedule.until ?? ''}
                        onChange={(event) => {
                          const { until: _until, ...rest } = schedule
                          write(event.target.value === '' ? rest : { ...rest, until: event.target.value })
                        }}
                      />
                    </label>
                  )}
                  {due !== null && (
                    <div className="schedule__actions">
                      <button type="button" onClick={() => onOutcome({ scheduled: due, state: 'skipped', on: today })}>
                        Skip this one
                      </button>
                      <label>
                        Move this one to
                        <input
                          type="date"
                          value={shown ?? ''}
                          onChange={(event) => {
                            if (event.target.value !== '') onOutcome({ scheduled: due, state: 'open', movedTo: event.target.value })
                          }}
                        />
                      </label>
                    </div>
                  )}
                  <p className="schedule__history">
                    {outcomes.filter((outcome) => outcome.state === 'done').length} done,{' '}
                    {outcomes.filter((outcome) => outcome.state === 'skipped').length} skipped
                  </p>
                </>
              )}
            </div>
          )}
        </Menu>
      )}
    </span>
  )
}
