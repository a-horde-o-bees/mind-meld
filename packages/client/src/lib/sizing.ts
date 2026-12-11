import type { Value } from '@mind-meld/document/collab/records'

/**
 * What a dropdown shows for the value it holds, which is the text its column is sized to: the choice now picked,
 * never the longest one on offer. A value no option carries reads as nothing picked.
 */
export function chosenLabel(options: { value: string; label: string }[], value: Value | undefined, none: string): string {
  return options.find((option) => option.value === value)?.label ?? none
}
