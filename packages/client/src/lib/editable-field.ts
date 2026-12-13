/**
 * Where one setting edited on its own stands: shown as text, or open with
 * what was typed, why its last save was refused, and the value a save
 * replaces: the one shown when editing began, or none after a refusal, when
 * it is the one shown at the next save.
 */
export type FieldState = { open: false } | { open: true; typed: string; busy: boolean; refusal: string | null; from: string | number | null }

export type FieldAction =
  | { type: 'edit'; stored: string; from: string | number }
  | { type: 'type'; typed: string }
  | { type: 'cancel' }
  | { type: 'saving' }
  | { type: 'saved' }
  | { type: 'refused'; reason: string }

export const CLOSED: FieldState = { open: false }

export function fieldReducer(state: FieldState, action: FieldAction): FieldState {
  switch (action.type) {
    case 'edit':
      return { open: true, typed: action.stored, busy: false, refusal: null, from: action.from }
    case 'cancel':
    case 'saved':
      return CLOSED
    default:
      if (!state.open) return state
      if (action.type === 'type') return { ...state, typed: action.typed, refusal: null }
      if (action.type === 'saving') return { ...state, busy: true, refusal: null }
      return { ...state, busy: false, refusal: action.reason, from: null }
  }
}

/** What a check would send from what was typed: null when it is invalid or the same as what is stored. */
export function valueToSave<T>(typed: string, stored: T, parse: (typed: string) => T | null): T | null {
  const next = parse(typed)
  return next === null || next === stored ? null : next
}

/** The value a save replaces, sent as what it expects to be there: what the field began from, or what it shows now once a save was refused. */
export function valueReplaced<T extends string | number>(state: FieldState, shown: T): T {
  return state.open && state.from !== null ? (state.from as T) : shown
}
