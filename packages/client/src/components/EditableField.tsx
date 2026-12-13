import { useReducer, type FormEvent, type InputHTMLAttributes, type KeyboardEvent } from 'react'
import { CLOSED, fieldReducer, valueReplaced, valueToSave, type FieldState } from '../lib/editable-field'
import { parseRetention, RETENTION_MOST_DAYS, RETENTION_REFUSED } from '../lib/retention'

type Value = string | number

interface Shown<T extends Value> {
  /** What the field holds, for the check's accessible name: "name" makes "Save name". */
  what: string
  /** The input's accessible name. */
  label: string
  value: T
  /** Whether this person may change it; otherwise the value shows with no Edit. */
  editable: boolean
  /** What a typed value saves as, or null when it is invalid. */
  parse: (typed: string) => T | null
  /** Why an invalid value cannot be saved. */
  invalid: string
  /** Words around the value, on its line, as in "Keep history for 30 days." */
  before?: string
  after?: string
  input?: InputHTMLAttributes<HTMLInputElement>
}

/** One field as it stands, without hooks: the value and Edit, or an input with a check and a cancel. */
export function FieldView<T extends Value>({
  state,
  what,
  label,
  value,
  editable,
  parse,
  invalid,
  before,
  after,
  input,
  onEdit,
  onType,
  onCancel,
  onSave,
}: Shown<T> & {
  state: FieldState
  onEdit: () => void
  onType: (typed: string) => void
  onCancel: () => void
  onSave: (next: T) => void
}) {
  if (!state.open) {
    return (
      <div className="field">
        <div className="field__row">
          <span className="field__value">{[before, String(value), after].filter((part) => part !== undefined).join(' ')}</span>
          {editable && (
            <span className="field__actions">
              <button type="button" className="button" onClick={onEdit}>
                Edit
              </button>
            </span>
          )}
        </div>
      </div>
    )
  }

  const next = valueToSave(state.typed, value, parse)
  const problem = parse(state.typed) === null ? invalid : null

  const submit = (event: Pick<FormEvent, 'preventDefault'>) => {
    event.preventDefault()
    if (next !== null && !state.busy) onSave(next)
  }

  // The field takes Escape, so a dialog around it stays open.
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onCancel()
  }

  return (
    <form className="field" onSubmit={submit}>
      <div className="field__row">
        <label className="field__value field__value--open">
          {before}
          <input
            autoFocus
            {...input}
            value={state.typed}
            aria-label={label}
            aria-invalid={problem !== null}
            onChange={(event) => onType(event.target.value)}
            onKeyDown={keyDown}
          />
          {after}
        </label>
        <span className="field__actions">
          <button
            type="submit"
            className="button button--primary field__icon"
            aria-label={`Save ${what}`}
            title={`Save ${what}`}
            disabled={next === null || state.busy}
          >
            ✓
          </button>
          <button type="button" className="button field__icon" aria-label="Cancel" title="Cancel" onClick={onCancel}>
            ✕
          </button>
        </span>
      </div>
      {problem !== null && (
        <p className="members__error" role="alert">
          {problem}
        </p>
      )}
      {state.refusal !== null && (
        <p className="members__error" role="alert">
          {state.refusal}
        </p>
      )}
    </form>
  )
}

/**
 * A setting edited and saved on its own. Nothing is sent while typing; the
 * check sends the one value with the value shown when editing began, and a
 * refusal keeps the field open with its reason, what was typed and, for the
 * next save, the value as it is shown then.
 */
export function EditableField<T extends Value>({
  confirm,
  onSave,
  ...shown
}: Shown<T> & {
  /** Asked before saving; false leaves the field open with what was typed. */
  confirm?: (next: T) => boolean
  /** Saves the value in place of `was`; a refusal throws with its reason, once the value shown is the one that stands. */
  onSave: (next: T, was: T) => Promise<void>
}) {
  const [state, dispatch] = useReducer(fieldReducer, CLOSED)

  const save = async (next: T) => {
    if (confirm && !confirm(next)) return
    dispatch({ type: 'saving' })
    try {
      await onSave(next, valueReplaced(state, shown.value))
      dispatch({ type: 'saved' })
    } catch (err) {
      dispatch({ type: 'refused', reason: err instanceof Error ? err.message : 'That did not work.' })
    }
  }

  return (
    <FieldView
      {...shown}
      state={state}
      onEdit={() => dispatch({ type: 'edit', stored: String(shown.value), from: shown.value })}
      onType={(typed) => dispatch({ type: 'type', typed })}
      onCancel={() => dispatch({ type: 'cancel' })}
      onSave={(next) => void save(next)}
    />
  )
}

/** How many days history is kept, as "Keep history for N days.", for a collection or an account's default. */
export function HistoryDaysField({
  value,
  editable,
  confirm,
  onSave,
}: {
  value: number
  editable: boolean
  confirm?: (next: number) => boolean
  onSave: (days: number, was: number) => Promise<void>
}) {
  return (
    <EditableField
      what="days"
      label="Days history is kept"
      value={value}
      editable={editable}
      parse={parseRetention}
      invalid={RETENTION_REFUSED}
      before="Keep history for"
      after="days."
      input={{ type: 'number', min: 0, max: RETENTION_MOST_DAYS, step: 1, className: 'field__days' }}
      confirm={confirm}
      onSave={onSave}
    />
  )
}
