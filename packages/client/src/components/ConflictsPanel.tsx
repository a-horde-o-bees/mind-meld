import { createContext, useEffect, useRef, type Ref } from 'react'
import type { Channel } from '@mind-meld/core/collab/channel'
import type { PlaceConflict } from '@mind-meld/core/collab/place-conflicts'
import type { Reading } from '@mind-meld/core/collab/reading'
import type { Candidate, Field, FieldKind } from '@mind-meld/core/collab/records'
import { KIND_LABELS } from './RecordsView'
import { useWriterName } from '../lib/writer-names'
import { UNKNOWN_NAME } from '@mind-meld/core/lib/writers'

const quoted = (name: string | undefined) => `“${name || 'Untitled'}”`

const ASPECTS: Record<string, string> = {
  hidden: 'whether it is hidden',
  required: 'whether it is required',
  unique: 'whether it is unique',
  limits: 'limits',
  default: 'default value',
  description: 'description',
  unlisted: 'whether it is listed where it points',
  owned: 'whether it is deleted with what it points at',
  over: 'what it reads',
  sum: 'what it adds up',
  nameBy: 'which field names its records',
}

/** What a place in conflict is, in words: the thing it belongs to and which part of it. */
function placeOf(shown: Reading, { map, id, key }: PlaceConflict): { what: string; aspect: string } {
  const aspect = key === 'name' ? 'name' : key === 'kind' ? 'type' : key === 'order' || key === '$order' ? 'position' : (ASPECTS[key] ?? 'configuration')
  if (map === 'fields') return { what: `Field ${quoted(shown.field(id)?.name)}`, aspect }
  if (map === 'tables') return { what: `Table ${quoted(shown.tables().find((table) => table.id === id)?.name)}`, aspect }
  if (map === 'records') {
    const record = shown.record(id)
    return { what: `Row ${quoted(record ? shown.title(record) : undefined)}`, aspect }
  }
  return { what: 'Choice', aspect }
}

// Parts of a configuration that are on or off, where nothing stored is off.
const FLAGS = ['hidden', 'required', 'unique', 'owned']

// Limits as stored, in words.
function limitsIn(stored: string): string {
  let limits: Record<string, unknown>
  try {
    limits = JSON.parse(stored) as Record<string, unknown>
  } catch {
    return stored
  }
  const said = [
    limits.min !== undefined ? `at least ${String(limits.min)}` : null,
    limits.max !== undefined ? `at most ${String(limits.max)}` : null,
    limits.minLength !== undefined ? `at least ${String(limits.minLength)} characters` : null,
    limits.maxLength !== undefined ? `at most ${String(limits.maxLength)} characters` : null,
    limits.pattern !== undefined ? `matching ${String(limits.pattern)}` : null,
  ].filter((each) => each !== null)
  return said.length > 0 ? said.join(', ').replace(/^./, (first) => first.toUpperCase()) : 'None'
}

/**
 * A candidate in words. A position is a sort key that says nothing to a
 * reader, so it goes by whose it is, or, where nobody was recorded, by
 * whether it is where the thing is now.
 */
function valueOf(shown: Reading, conflict: PlaceConflict, value: unknown, by: string, standing: boolean): string {
  if (conflict.key === 'order' || conflict.key === '$order') return by !== UNKNOWN_NAME ? `Where ${by} put it` : standing ? 'Where it is now' : 'Somewhere else'
  if ((conflict.key === 'over' || conflict.key === 'sum' || conflict.key === 'nameBy') && typeof value === 'string') return shown.field(value)?.name || 'A field that is gone'
  if (conflict.key === 'over' && value === null) return 'Nothing'
  if (conflict.key === 'sum' && value === null) return 'Count them'
  if (conflict.key === 'kind' && typeof value === 'string' && value in KIND_LABELS) return KIND_LABELS[value as FieldKind]
  if (conflict.key === 'unlisted') return value === true ? 'Not listed' : 'Listed'
  if (conflict.map === 'fields' && FLAGS.includes(conflict.key)) return value === true ? 'Yes' : 'No'
  if (conflict.key === 'limits' && typeof value === 'string') return limitsIn(value)
  if (conflict.key === 'default' && typeof value === 'string' && shown.field(conflict.id)?.kind === 'choice') return shown.choices(conflict.id).find((choice) => choice.id === value)?.name || 'A choice that is gone'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (value === null || value === '') return 'Empty'
  return typeof value === 'string' || typeof value === 'number' ? String(value) : JSON.stringify(value)
}

function cellValue(shown: Reading, field: Field, value: Candidate['value']): string {
  if (value === null) return 'Empty'
  if (field.kind === 'checkbox') return value ? 'Ticked' : 'Not ticked'
  if (field.kind === 'choice') return shown.choices(field.id).find((choice) => choice.id === value)?.name || 'Untitled'
  if (field.kind === 'reference') {
    const target = shown.record(String(value))
    return target ? shown.title(target) : 'None'
  }
  return String(value)
}

/** The list of conflicts opened, pointing at those of these records, or of these names, configuration and places as `map|id|key`, where it was opened from something that depends on them. */
export interface ConflictsOpen {
  records: string[]
  places?: string[]
}

/** Opens the list of conflicts, pointing at those of the records or places given. Null where no list is on screen to open. */
export const OpenConflicts = createContext<((records?: string[], places?: string[]) => void) | null>(null)

const placeKey = ({ map, id, key }: PlaceConflict) => `${map}|${id}|${key}`

/**
 * Everything in the document that two people set without seeing each other's
 * change: a count beside the document's status that opens the list, where each
 * is settled by keeping one of its values. Draws nothing when there is none.
 */
export function ConflictsBadge({ data, shown, readOnly, open, onOpen }: { data: Channel; shown: Reading; readOnly: boolean; open: ConflictsOpen | null; onOpen: (open: ConflictsOpen | null) => void }) {
  const nameOf = useWriterName()
  const cells = shown.conflicts()
  const places = shown.placeConflicts()
  const count = cells.length + places.length
  const pointed = useRef<HTMLElement>(null)
  useEffect(() => {
    if (open) pointed.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [open])
  if (count === 0) return null
  const first = cells.find(({ record }) => open?.records.includes(record.id))
  const firstPlace = first ? undefined : places.find((conflict) => open?.places?.includes(placeKey(conflict)))
  return (
    <span className="conflicts">
      <button type="button" className="conflicts__badge" aria-expanded={open !== null} onClick={() => onOpen(open ? null : { records: [] })}>
        ⚠ {count} {count === 1 ? 'conflict' : 'conflicts'}
      </button>
      {open && (
        <div className="conflicts__panel" role="dialog" aria-label="Conflicts">
          <p className="conflicts__note">These were changed by different users at the same time, each without seeing the other. {readOnly ? '' : 'Keep the one that should stand.'}</p>
          {cells.map(({ record, field, candidates }, at) => (
            <Conflict
              key={`${field.id}|${record.id}`}
              pointed={open.records.includes(record.id)}
              at={cells[at] === first ? pointed : undefined}
              title={`Row ${quoted(shown.title(record))} · ${field.name || 'Untitled'}`}
              note="Counts as empty until one is kept"
              candidates={candidates.map((each) => ({ label: cellValue(shown, field, each.value), by: nameOf(each.by), keep: () => data.change([{ op: 'settle_conflict', record: record.id, field: field.id, value: each.value }]) }))}
              readOnly={readOnly}
            />
          ))}
          {places.map((conflict) => {
            const { what, aspect } = placeOf(shown, conflict)
            // Configuration in conflict takes no effect, so none of its candidates is showing; at a name, a kind or a place the one combining kept stands.
            const stands = 'standing' in conflict
            return (
              <Conflict
                key={placeKey(conflict)}
                pointed={open.places?.includes(placeKey(conflict)) ?? false}
                at={conflict === firstPlace ? pointed : undefined}
                title={`${what} · ${aspect}`}
                note={stands ? undefined : 'Takes no effect until one is kept'}
                candidates={conflict.candidates.map((each) => {
                  const standing = stands && JSON.stringify(each.value) === JSON.stringify(conflict.standing)
                  return {
                    label: valueOf(shown, conflict, each.value, nameOf(each.by), standing),
                    by: nameOf(each.by),
                    standing,
                    keep: () => data.change([{ op: 'settle_conflict', map: conflict.map, id: conflict.id, key: conflict.key, value: each.value }]),
                  }
                })}
                readOnly={readOnly}
              />
            )
          })}
        </div>
      )}
    </span>
  )
}


/** One thing in conflict, with each of its candidates, who wrote it and, for an editor, a button that keeps it. */
export function Conflict({
  title,
  note,
  candidates,
  readOnly,
  pointed = false,
  at,
}: {
  title: string
  note?: string
  candidates: { label: string; by: string; standing?: boolean; keep: () => void }[]
  readOnly: boolean
  /** It is one of those the list was opened to show. */
  pointed?: boolean
  at?: Ref<HTMLElement>
}) {
  return (
    <section ref={at} className={pointed ? 'conflicts__item is-pointed' : 'conflicts__item'}>
      <h3>{title}</h3>
      {note && <p className="conflicts__note">{note}</p>}
      {candidates.map((each, at) => (
        <div className="conflicts__candidate" key={at}>
          <span className="conflicts__value">{each.label}</span>
          <span className="conflicts__by">{[each.by, each.standing ? 'showing now' : null].filter(Boolean).join(' · ')}</span>
          {!readOnly && (
            <button type="button" className="button" aria-label={`Keep ${each.label}`} onClick={each.keep}>
              Keep
            </button>
          )}
        </div>
      ))}
    </section>
  )
}
