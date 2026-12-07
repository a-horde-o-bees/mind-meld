import { useEffect, useState, type FormEvent } from 'react'
import { parseRetention, RETENTION_MOST_DAYS, type Retention } from '../lib/retention'

/**
 * The two history limits, to read or to change. `value` is what is stored, or
 * null where nothing is and the limits come from somewhere else; `resetLabel`
 * names going back to that.
 */
export function RetentionForm({
  value,
  editable,
  resetLabel,
  canReset,
  onSave,
  onReset,
}: {
  value: Retention | null
  editable: boolean
  resetLabel: string
  canReset: boolean
  onSave: (retention: Retention) => void
  onReset: () => void
}) {
  const [detail, setDetail] = useState('')
  const [snapshot, setSnapshot] = useState('')

  useEffect(() => {
    setDetail(value ? String(value.detailDays) : '')
    setSnapshot(value ? String(value.snapshotDays) : '')
  }, [value])

  const typed = parseRetention(detail, snapshot)
  const changed = typed !== null && (typed.detailDays !== value?.detailDays || typed.snapshotDays !== value?.snapshotDays)

  const save = (event: FormEvent) => {
    event.preventDefault()
    if (typed) onSave(typed)
  }

  const days = (label: string, typedValue: string, set: (next: string) => void) => (
    <input
      type="number"
      className="retention__days"
      min={0}
      max={RETENTION_MOST_DAYS}
      step={1}
      value={typedValue}
      disabled={!editable}
      aria-label={label}
      onChange={(event) => set(event.target.value)}
    />
  )

  return (
    <form className="retention" onSubmit={save}>
      <label className="retention__row">
        Keep every change for {days('Days every change is kept', detail, setDetail)} days,
      </label>
      <label className="retention__row">
        then one snapshot a day for {days('Days daily snapshots are kept', snapshot, setSnapshot)} more days.
      </label>
      {editable && (
        <div className="retention__actions">
          <button type="submit" className="button button--primary" disabled={!changed}>
            Save
          </button>
          <button type="button" className="button" disabled={!canReset} onClick={onReset}>
            {resetLabel}
          </button>
        </div>
      )}
    </form>
  )
}
