import { useEffect, useState, type FormEvent } from 'react'
import { parseRetention, RETENTION_MOST_DAYS } from '../lib/retention'

/**
 * How many days history is kept, to read or to change. `value` is what is
 * stored, or null where nothing is and the number comes from somewhere else;
 * `resetLabel` names going back to that.
 */
export function RetentionForm({
  value,
  editable,
  resetLabel,
  canReset,
  onSave,
  onReset,
}: {
  value: number | null
  editable: boolean
  resetLabel: string
  canReset: boolean
  onSave: (days: number) => void
  onReset: () => void
}) {
  const [typed, setTyped] = useState('')

  useEffect(() => {
    setTyped(value === null ? '' : String(value))
  }, [value])

  const days = parseRetention(typed)
  const refused = editable && typed.trim() !== '' && days === null

  const save = (event: FormEvent) => {
    event.preventDefault()
    if (days !== null) onSave(days)
  }

  return (
    <form className="retention" onSubmit={save}>
      <label className="retention__row">
        Keep history for
        <input
          type="number"
          className="retention__days"
          min={0}
          max={RETENTION_MOST_DAYS}
          step={1}
          value={typed}
          disabled={!editable}
          aria-label="Days history is kept"
          aria-invalid={refused}
          onChange={(event) => setTyped(event.target.value)}
        />
        days.
      </label>
      {refused && (
        <p className="members__error" role="alert">
          History is kept for a whole number of days, from 0 to {RETENTION_MOST_DAYS}.
        </p>
      )}
      {editable && (
        <div className="retention__actions">
          <button type="submit" className="button button--primary" disabled={days === null || days === value}>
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
