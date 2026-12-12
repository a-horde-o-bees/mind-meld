/** Where one setting edited on its own stands: shown as text, or open with what was typed and why its last save was refused. */
export type FieldState = { open: false } | { open: true; typed: string; busy: boolean; refusal: string | null }

export type FieldAction =
  | { type: 'edit'; stored: string }
  | { type: 'type'; typed: string }
  | { type: 'cancel' }
  | { type: 'saving' }
  | { type: 'saved' }
  | { type: 'refused'; reason: string }

export const CLOSED: FieldState = { open: false }

export function fieldReducer(state: FieldState, action: FieldAction): FieldState {
  switch (action.type) {
    case 'edit':
      return { open: true, typed: action.stored, busy: false, refusal: null }
    case 'cancel':
    case 'saved':
      return CLOSED
    default:
      if (!state.open) return state
      if (action.type === 'type') return { ...state, typed: action.typed, refusal: null }
      if (action.type === 'saving') return { ...state, busy: true, refusal: null }
      return { ...state, busy: false, refusal: action.reason }
  }
}

/** What a check would send from what was typed: null when it is invalid or the same as what is stored. */
export function valueToSave<T>(typed: string, stored: T, parse: (typed: string) => T | null): T | null {
  const next = parse(typed)
  return next === null || next === stored ? null : next
}
