import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CLOSED, fieldReducer, valueReplaced, valueToSave, type FieldState } from '../lib/editable-field'
import { parseRetention } from '../lib/retention'
import { FieldView } from './EditableField'

type Props = Record<string, unknown>

/** Every element in what a component without hooks returned that `match` accepts. */
function all(node: ReactNode, match: (element: ReactElement<Props>) => boolean): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap((child) => all(child, match))
  if (!isValidElement<Props>(node)) return []
  return [...(match(node) ? [node] : []), ...all(node.props.children as ReactNode, match)]
}

const open = (typed: string, refusal: string | null = null, from: number | null = 30): FieldState => ({ open: true, typed, busy: false, refusal, from })

const view = (state: FieldState, editable = true, handlers: { onSave?: (days: number) => void; onCancel?: () => void } = {}) =>
  FieldView({
    state,
    what: 'days',
    label: 'Days history is kept',
    value: 30,
    editable,
    parse: parseRetention,
    invalid: 'History is kept for a whole number of days, from 0 to 3650.',
    before: 'Keep history for',
    after: 'days.',
    onEdit: () => {},
    onType: () => {},
    onCancel: handlers.onCancel ?? (() => {}),
    onSave: handlers.onSave ?? (() => {}),
  })

const buttons = (node: ReactNode) =>
  all(node, (element) => element.type === 'button').map((button) => String(button.props['aria-label'] ?? button.props.children))
const check = (node: ReactNode) => all(node, (element) => element.props['aria-label'] === 'Save days')[0]!

describe('a setting at rest', () => {
  it('shows its value as text with Edit, to someone who may change it', () => {
    const markup = renderToStaticMarkup(view(CLOSED))
    expect(markup).toContain('Keep history for 30 days.')
    expect(markup).not.toContain('<input')
    expect(buttons(view(CLOSED))).toEqual(['Edit'])
  })

  it('shows its value and no Edit to someone who may not', () => {
    const markup = renderToStaticMarkup(view(CLOSED, false))
    expect(markup).toContain('Keep history for 30 days.')
    expect(markup).not.toContain('<button')
  })
})

describe('a setting being edited', () => {
  it('opens on what is stored, in an input with a check and a cancel', () => {
    expect(fieldReducer(CLOSED, { type: 'edit', stored: '30', from: 30 })).toEqual(open('30'))
    const markup = renderToStaticMarkup(view(open('30')))
    expect(markup).toMatch(/<input[^>]*aria-label="Days history is kept"/)
    expect(buttons(view(open('30')))).toEqual(['Save days', 'Cancel'])
  })

  it('offers its check only for a valid value that differs from what is stored', () => {
    expect(check(view(open('30'))).props.disabled).toBe(true)
    expect(check(view(open('abc'))).props.disabled).toBe(true)
    expect(check(view(open('3651'))).props.disabled).toBe(true)
    expect(check(view(open(' 60 '))).props.disabled).toBe(false)
    expect(valueToSave(' 60 ', 30, parseRetention)).toBe(60)
    expect(valueToSave('30', 30, parseRetention)).toBeNull()
  })

  it('says why an invalid value cannot be saved, under the field', () => {
    expect(renderToStaticMarkup(view(open('1.5')))).toContain('role="alert">History is kept for a whole number of days, from 0 to 3650.</p>')
    expect(renderToStaticMarkup(view(open('60')))).not.toContain('role="alert"')
  })

  it('sends the cleaned value when submitted, and nothing for an unchanged or invalid one', () => {
    const submit = (typed: string, onSave: (days: number) => void) => {
      const form = all(view(open(typed), true, { onSave }), (element) => element.type === 'form')[0]!
      ;(form.props.onSubmit as (event: { preventDefault: () => void }) => void)({ preventDefault: () => {} })
    }
    const onSave = vi.fn()
    submit(' 60 ', onSave)
    expect(onSave).toHaveBeenCalledExactlyOnceWith(60)
    onSave.mockClear()
    submit('30', onSave)
    submit('x', onSave)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('cancels with ✕ or Escape, sending nothing, and keeps Escape from the dialog around it', () => {
    const onSave = vi.fn()
    const onCancel = vi.fn()
    const node = view(open('60'), true, { onSave, onCancel })
    const cancel = all(node, (element) => element.props['aria-label'] === 'Cancel')[0]!
    ;(cancel.props.onClick as () => void)()
    const input = all(node, (element) => element.type === 'input')[0]!
    const escape = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() }
    ;(input.props.onKeyDown as (event: typeof escape) => void)(escape)
    expect(onCancel).toHaveBeenCalledTimes(2)
    expect(escape.stopPropagation).toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()
    expect(fieldReducer(open('60'), { type: 'cancel' })).toEqual(CLOSED)
  })

  it('closes once saved, and stays open with what was typed and the reason when refused', () => {
    const saving = fieldReducer(open('60'), { type: 'saving' })
    expect(saving).toEqual({ open: true, typed: '60', busy: true, refusal: null, from: 30 })
    expect(check(view(saving)).props.disabled).toBe(true)
    expect(fieldReducer(saving, { type: 'saved' })).toEqual(CLOSED)

    const refused = fieldReducer(saving, { type: 'refused', reason: 'Only an editor can change how long history is kept.' })
    expect(refused).toEqual(open('60', 'Only an editor can change how long history is kept.', null))
    const markup = renderToStaticMarkup(view(refused))
    expect(markup).toMatch(/<input[^>]*value="60"/)
    expect(markup).toContain('role="alert">Only an editor can change how long history is kept.</p>')
    expect(fieldReducer(refused, { type: 'type', typed: '61' })).toEqual(open('61', null, null))
  })

  it('saves in place of the value shown when editing began, and after a refusal in place of the value shown then', () => {
    const editing = fieldReducer(CLOSED, { type: 'edit', stored: '30', from: 30 })
    const typed = fieldReducer(editing, { type: 'type', typed: '60' })
    // Someone else changed it while the field was open: what this person began from is what the save says it replaces.
    expect(valueReplaced(typed, 90)).toBe(30)
    const refused = fieldReducer(fieldReducer(typed, { type: 'saving' }), { type: 'refused', reason: 'History is now kept for 90 days here. Change it from that.' })
    expect(refused).toMatchObject({ typed: '60', refusal: 'History is now kept for 90 days here. Change it from that.' })
    expect(valueReplaced(refused, 90)).toBe(90)
    expect(valueReplaced(fieldReducer(refused, { type: 'type', typed: '61' }), 90)).toBe(90)
    expect(valueReplaced(fieldReducer(CLOSED, { type: 'edit', stored: 'Travel', from: 'Travel' }), 'Trips')).toBe('Travel')
  })
})
