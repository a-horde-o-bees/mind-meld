import type { Reading } from '@mind-meld/document/collab/reading'
import type { Field, FieldKind } from '@mind-meld/document/collab/records'
import type { Filter, FilterTest } from '@mind-meld/document/lib/arrange'

/** Kinds whose values a block can test, order and gather by. */
export const FILTERABLE: FieldKind[] = ['text', 'number', 'counter', 'calculated', 'checkbox', 'date', 'choice', 'link', 'person']
export const NUMERIC: FieldKind[] = ['number', 'counter', 'calculated']
export const GROUPABLE: FieldKind[] = ['choice', 'checkbox', 'date', 'text', 'person', 'reference']

export type Test = FilterTest['test']

const NUMBER_TESTS: [Test, string][] = [['above', 'is more than'], ['below', 'is less than'], ['filled', 'is filled'], ['empty', 'is empty']]

export const TESTS: Record<string, [Test, string][]> = {
  text: [['contains', 'contains'], ['filled', 'is filled'], ['empty', 'is empty']],
  link: [['contains', 'contains'], ['filled', 'is filled'], ['empty', 'is empty']],
  number: NUMBER_TESTS,
  counter: NUMBER_TESTS,
  calculated: NUMBER_TESTS,
  date: [['below', 'is before'], ['above', 'is after'], ['filled', 'is filled'], ['empty', 'is empty']],
  choice: [['is', 'is'], ['isNot', 'is not'], ['filled', 'is filled'], ['empty', 'is empty']],
  checkbox: [['filled', 'is ticked'], ['empty', 'is not ticked']],
  person: [['filled', 'is filled'], ['empty', 'is empty']],
}

/** A filter on a field with a test, holding the plainest value that test takes. */
export function blank(field: Field, test: Test, shown: Reading): Filter {
  if (test === 'empty' || test === 'filled') return { field: field.id, test }
  if (test === 'contains') return { field: field.id, test, value: '' }
  if (test === 'is' || test === 'isNot') return { field: field.id, test, value: shown.choices(field.id)[0]?.id ?? '' }
  return { field: field.id, test, value: NUMERIC.includes(field.kind) ? 0 : '' }
}

/** The value a filter tests against, edited as its field's kind calls for. */
export function FilterValue({
  shown,
  field,
  filter,
  readOnly,
  onChange,
}: {
  shown: Reading
  field: Field
  filter: Extract<Filter, { value: unknown }>
  readOnly: boolean
  onChange: (filter: Filter) => void
}) {
  if (filter.test === 'is' || filter.test === 'isNot') {
    return (
      <select aria-label="Value" disabled={readOnly} value={String(filter.value)} onChange={(event) => onChange({ ...filter, value: event.target.value })}>
        {shown.choices(field.id).map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.name || 'Untitled'}
          </option>
        ))}
      </select>
    )
  }
  if (filter.test === 'contains') {
    return <input aria-label="Value" disabled={readOnly} value={filter.value} placeholder="text" onChange={(event) => onChange({ ...filter, value: event.target.value })} />
  }
  return field && NUMERIC.includes(field.kind) ? (
    <input
      type="number"
      aria-label="Value"
      disabled={readOnly}
      value={typeof filter.value === 'number' ? filter.value : 0}
      onChange={(event) => onChange({ ...filter, value: Number(event.target.value) || 0 })}
    />
  ) : (
    <input type="date" aria-label="Value" disabled={readOnly} value={String(filter.value)} onChange={(event) => onChange({ ...filter, value: event.target.value })} />
  )
}
