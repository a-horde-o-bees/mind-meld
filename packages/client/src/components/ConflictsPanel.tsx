import { createContext, useEffect, useRef, type Ref } from 'react'
import type { Channel } from '@mind-meld/document/collab/channel'
import type { Collision } from '@mind-meld/document/collab/collisions'
import type { Reading } from '@mind-meld/document/collab/reading'
import type { Candidate, Field, FieldKind } from '@mind-meld/document/collab/records'
import { KIND_LABELS } from './RecordsView'

const quoted = (name: string | undefined) => `“${name || 'Untitled'}”`

/** What a flagged place is, in words: the thing it belongs to and which of its settings. */
function placeOf(shown: Reading, { map, id, key }: Collision): { what: string; aspect: string } {
  const aspect = key === 'name' ? 'name' : key === 'kind' ? 'type' : key === 'order' || key === '$order' ? 'position' : key === '$under' ? 'row it sits under' : key === 'hidden' ? 'whether it is hidden' : 'settings'
  if (map === 'fields') return { what: `Field ${quoted(shown.field(id)?.name)}`, aspect }
  if (map === 'tables') return { what: `Table ${quoted(shown.tables().find((table) => table.id === id)?.name)}`, aspect }
  if (map === 'records') {
    const record = shown.record(id)
    return { what: `Row ${quoted(record ? shown.title(record) : undefined)}`, aspect }
  }
  return { what: 'Choice', aspect }
}

/** A candidate in words. A position is a sort key that says nothing to a reader, so it goes by whose it is. */
function valueOf(shown: Reading, collision: Collision, value: unknown, by: string | null): string {
  if (collision.key === 'order' || collision.key === '$order') return by ? `Where ${by} put it` : 'Where it is now'
  if (collision.key === '$under') {
    const above = typeof value === 'string' ? shown.record(value) : null
    return above ? `Under ${quoted(shown.title(above))}` : 'At the top level'
  }
  if (collision.key === 'kind' && typeof value === 'string' && value in KIND_LABELS) return KIND_LABELS[value as FieldKind]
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

/** The list of conflicts opened, pointing at those of these records where it was opened from something that depends on them. */
export interface ConflictsOpen {
  records: string[]
}

/** Opens the list of conflicts, pointing at those of the records given. Null where no list is on screen to open. */
export const OpenConflicts = createContext<((records?: string[]) => void) | null>(null)

/**
 * Everything in the document that two people set without seeing each other's
 * change: a count beside the document's status that opens the list, where each
 * is settled by keeping one of its values. Draws nothing when there is none.
 */
export function ConflictsBadge({ data, shown, readOnly, open, onOpen }: { data: Channel; shown: Reading; readOnly: boolean; open: ConflictsOpen | null; onOpen: (open: ConflictsOpen | null) => void }) {
  const cells = shown.conflicts()
  const places = shown.collisions()
  const count = cells.length + places.length
  const pointed = useRef<HTMLElement>(null)
  useEffect(() => {
    if (open) pointed.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [open])
  if (count === 0) return null
  const first = cells.find(({ record }) => open?.records.includes(record.id))
  return (
    <span className="conflicts">
      <button type="button" className="conflicts__badge" aria-expanded={open !== null} onClick={() => onOpen(open ? null : { records: [] })}>
        ⚠ {count} {count === 1 ? 'conflict' : 'conflicts'}
      </button>
      {open && (
        <div className="conflicts__panel" role="dialog" aria-label="Conflicts">
          <p className="conflicts__note">These were changed by different people at the same time, each without seeing the other. {readOnly ? '' : 'Keep the one that should stand.'}</p>
          {cells.map(({ record, field, candidates }, at) => (
            <Conflict
              key={`${field.id}|${record.id}`}
              pointed={open.records.includes(record.id)}
              at={cells[at] === first ? pointed : undefined}
              title={`Row ${quoted(shown.title(record))} · ${field.name || 'Untitled'}`}
              note="Counts as empty until one is kept"
              candidates={candidates.map((each) => ({ label: cellValue(shown, field, each.value), by: each.by, keep: () => data.change([{ op: 'settle_conflict', record: record.id, field: field.id, value: each.value }]) }))}
              readOnly={readOnly}
            />
          ))}
          {places.map((collision) => {
            const { what, aspect } = placeOf(shown, collision)
            return (
              <Conflict
                key={`${collision.map}|${collision.id}|${collision.key}`}
                title={`${what} · ${aspect}`}
                candidates={collision.candidates.map((each) => ({
                  label: valueOf(shown, collision, each.value, each.by),
                  by: each.by,
                  standing: JSON.stringify(each.value) === JSON.stringify(collision.standing),
                  keep: () => data.change([{ op: 'settle_conflict', map: collision.map, id: collision.id, key: collision.key, value: each.value }]),
                }))}
                readOnly={readOnly}
              />
            )
          })}
        </div>
      )}
    </span>
  )
}


function Conflict({
  title,
  note,
  candidates,
  readOnly,
  pointed = false,
  at,
}: {
  title: string
  note?: string
  candidates: { label: string; by: string | null; standing?: boolean; keep: () => void }[]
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
