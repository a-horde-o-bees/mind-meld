import { useMemo, useState } from 'react'
import type * as Y from 'yjs'
import { channelOf } from '../collab/channel'
import { listCollisions, type Collision } from '../collab/collisions'
import { getField, getRecord, listChoices, listConflicts, listTables, type Candidate, type Field, type FieldKind } from '../collab/records'
import { recordTitle } from '../collab/rows'
import { KIND_LABELS, useDocVersion } from './RecordsView'

const quoted = (name: string | undefined) => `“${name || 'Untitled'}”`

/** What a flagged place is, in words: the thing it belongs to and which of its settings. */
function placeOf(doc: Y.Doc, { map, id, key }: Collision): { what: string; aspect: string } {
  const aspect = key === 'name' ? 'name' : key === 'kind' ? 'type' : key === 'order' || key === '$order' ? 'position' : key === '$under' ? 'row it sits under' : key === 'hidden' ? 'whether it is hidden' : 'settings'
  if (map === 'fields') return { what: `Field ${quoted(getField(doc, id)?.name)}`, aspect }
  if (map === 'tables') return { what: `Table ${quoted(listTables(doc).find((table) => table.id === id)?.name)}`, aspect }
  if (map === 'records') {
    const record = getRecord(doc, id)
    return { what: `Row ${quoted(record ? recordTitle(doc, record) : undefined)}`, aspect }
  }
  return { what: 'Choice', aspect }
}

/** A candidate in words. A position is a sort key that says nothing to a reader, so it goes by whose it is. */
function valueOf(doc: Y.Doc, collision: Collision, value: unknown, by: string | null): string {
  if (collision.key === 'order' || collision.key === '$order') return by ? `Where ${by} put it` : 'Where it is now'
  if (collision.key === '$under') {
    const above = typeof value === 'string' ? getRecord(doc, value) : null
    return above ? `Under ${quoted(recordTitle(doc, above))}` : 'At the top level'
  }
  if (collision.key === 'kind' && typeof value === 'string' && value in KIND_LABELS) return KIND_LABELS[value as FieldKind]
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (value === null || value === '') return 'Empty'
  return typeof value === 'string' || typeof value === 'number' ? String(value) : JSON.stringify(value)
}

function cellValue(doc: Y.Doc, field: Field, value: Candidate['value']): string {
  if (value === null) return 'Empty'
  if (field.kind === 'checkbox') return value ? 'Ticked' : 'Not ticked'
  if (field.kind === 'choice') return listChoices(doc, field.id).find((choice) => choice.id === value)?.name || 'Untitled'
  if (field.kind === 'reference') {
    const target = getRecord(doc, String(value))
    return target ? recordTitle(doc, target) : 'None'
  }
  return String(value)
}

/**
 * Everything in the document that two people set without seeing each other's
 * change: a count beside the document's status that opens the list, where each
 * is settled by keeping one of its values. Draws nothing when there is none.
 */
export function ConflictsBadge({ doc, readOnly }: { doc: Y.Doc; readOnly: boolean }) {
  useDocVersion(doc)
  const data = useMemo(() => channelOf(doc), [doc])
  const [open, setOpen] = useState(false)
  const cells = listConflicts(doc)
  const places = listCollisions(doc)
  const count = cells.length + places.length
  if (count === 0) return null
  return (
    <span className="conflicts">
      <button type="button" className="conflicts__badge" aria-expanded={open} onClick={() => setOpen(!open)}>
        ⚠ {count} {count === 1 ? 'conflict' : 'conflicts'}
      </button>
      {open && (
        <div className="conflicts__panel" role="dialog" aria-label="Conflicts">
          <p className="conflicts__note">These were changed by different people at the same time, each without seeing the other. {readOnly ? '' : 'Keep the one that should stand.'}</p>
          {cells.map(({ record, field, candidates }) => (
            <Conflict
              key={`${field.id}|${record.id}`}
              title={`Row ${quoted(recordTitle(doc, record))} · ${field.name || 'Untitled'}`}
              note="Counts as empty until one is kept"
              candidates={candidates.map((each) => ({ label: cellValue(doc, field, each.value), by: each.by, keep: () => data.change([{ op: 'settle_conflict', record: record.id, field: field.id, value: each.value }]) }))}
              readOnly={readOnly}
            />
          ))}
          {places.map((collision) => {
            const { what, aspect } = placeOf(doc, collision)
            return (
              <Conflict
                key={`${collision.map}|${collision.id}|${collision.key}`}
                title={`${what} · ${aspect}`}
                candidates={collision.candidates.map((each) => ({
                  label: valueOf(doc, collision, each.value, each.by),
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


function Conflict({ title, note, candidates, readOnly }: { title: string; note?: string; candidates: { label: string; by: string | null; standing?: boolean; keep: () => void }[]; readOnly: boolean }) {
  return (
    <section className="conflicts__item">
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
