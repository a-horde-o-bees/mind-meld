import { shownTitle } from '@mind-meld/core/collab/contents'
import type { ContentsConflict } from '@mind-meld/core/collab/collection-channel'
import { UNSETTLED_WORDS } from '@mind-meld/core/lib/unsettled'
import { CONTENTS_CONFLICT_NOTE } from './ContentsConflicts'

export { shownTitle }

/** The candidates of a part of the contents in conflict, as `map|id|key`, each as words. */
export function candidatesAt(conflicts: readonly ContentsConflict[], map: string, id: string, key: string): string[] {
  const conflict = conflicts.find((each) => each.map === map && each.id === id && each.key === key)
  return conflict ? conflict.candidates.map((each) => (typeof each.value === 'string' && each.value !== '' ? each.value : 'Untitled')) : []
}

/** A thing's icon, or the unsettled mark in its place while its icon is in conflict. */
export function ShownIcon({ thing }: { thing: { icon?: string } }) {
  if (thing.icon !== undefined) return <span aria-hidden="true">{thing.icon}</span>
  return (
    <span className="records__unsettled" title={CONTENTS_CONFLICT_NOTE} aria-label={`Icon: ${UNSETTLED_WORDS}`}>
      ⚠
    </span>
  )
}

/** Every candidate of a title in conflict, one per line, where there is room for them all. */
export function StackedTitles({ candidates }: { candidates: string[] }) {
  return (
    <span className="unsettled-titles" aria-label={`${UNSETTLED_WORDS}: ${candidates.join(' or ')}`}>
      {candidates.map((each, at) => (
        <span key={at} className="unsettled-titles__one" aria-hidden="true">
          {each}
        </span>
      ))}
    </span>
  )
}
