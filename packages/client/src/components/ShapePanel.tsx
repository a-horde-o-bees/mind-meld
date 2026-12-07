import type * as Y from 'yjs'
import {
  FIELD_KINDS,
  addField,
  deleteField,
  deleteView,
  getLevel,
  listFields,
  listViews,
  moveField,
  renameField,
  renameView,
  canBeUnique,
  setFieldHidden,
  setFieldNoLoops,
  setFieldUnique,
  setLevel,
  type Field,
} from '../collab/records'
import { LEVEL_LAYOUTS, canSummarise, summaryFields, titleField, type LevelSettings } from '../lib/level'
import { CalculationEditor, ChoiceEditor, KIND_LABELS, useDocVersion } from './RecordsView'
import { InlineText, Menu } from './ui'
import { GROUPABLE } from './ViewBar'

/** How one level is shown: as a table or as pages, what names a row, what a row shows and what gathers the records. */
export function LevelForm({ doc, list }: { doc: Y.Doc; list: string | null }) {
  const level = getLevel(doc, list)
  const fields = listFields(doc, list, { includeHidden: true })
  const shown = new Set(summaryFields(level, fields).map((field) => field.id))
  const change = (patch: Partial<LevelSettings>) => setLevel(doc, list, { ...level, ...patch })
  const named = titleField(level, fields)
  return (
    <div className="level">
      <label>
        Show as
        <select value={level.layout} onChange={(event) => change({ layout: LEVEL_LAYOUTS.find((layout) => layout === event.target.value) ?? 'table' })}>
          <option value="table">Table: every field, edited in place</option>
          <option value="pages">List: a row per record, opening as a page</option>
          <option value="checklist">Checklist: names to tick off</option>
        </select>
      </label>
      <label>
        Name a record by
        <select value={named?.id ?? ''} onChange={(event) => change({ title: event.target.value || null })}>
          {!named && <option value="">No text field</option>}
          {fields
            .filter((field) => field.kind === 'text')
            .map((field) => (
              <option key={field.id} value={field.id}>
                {field.name || 'Untitled'}
              </option>
            ))}
        </select>
      </label>
      <label>
        Group by
        <select value={fields.some((field) => field.id === level.group) ? level.group! : ''} onChange={(event) => change({ group: event.target.value || null })}>
          <option value="">Nothing</option>
          {fields
            .filter((field) => GROUPABLE.includes(field.kind))
            .map((field) => (
              <option key={field.id} value={field.id}>
                {field.name || 'Untitled'}
              </option>
            ))}
        </select>
      </label>
      <div className="level__summary">
        On each row
        {fields
          .filter((field) => field.id !== named?.id && canSummarise(field))
          .map((field) => (
            <label key={field.id}>
              <input
                type="checkbox"
                checked={shown.has(field.id)}
                onChange={(event) => {
                  const next = new Set(shown)
                  if (event.target.checked) next.add(field.id)
                  else next.delete(field.id)
                  change({ summary: [...next] })
                }}
              />
              {field.name || 'Untitled'}
            </label>
          ))}
      </div>
    </div>
  )
}

/**
 * A document's whole shape in one place: each level with how it is shown and
 * the fields its records have, a list's own level nested under the list.
 */
export function ShapePanel({ doc }: { doc: Y.Doc }) {
  useDocVersion(doc)
  const views = listViews(doc)
  return (
    <div className="shape">
      <p className="shape__hint">
        What this document holds and how it is shown. Changes apply at once, for everyone, and never remove what is stored unless a field is deleted.
      </p>
      <ShapeLevel doc={doc} list={null} name="Records" />
      {views.length > 0 && (
        <section className="shape__level">
          <h3>Saved views</h3>
          <p className="shape__hint">A view's filters, sorting and grouping are edited from the view bar above the table.</p>
          <ul className="shape__fields">
            {views.map((view) => (
              <li key={view.id} className="shape__field">
                <InlineText value={view.name} onChange={(name) => renameView(doc, view.id, name)} placeholder="Untitled" ariaLabel="View name" />
                <button
                  type="button"
                  className="shape__tool is-danger"
                  onClick={() => {
                    if (window.confirm(`Delete the view “${view.name || 'Untitled'}”? The records stay.`)) deleteView(doc, view.id)
                  }}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function ShapeLevel({ doc, list, name }: { doc: Y.Doc; list: string | null; name: string }) {
  const fields = listFields(doc, list, { includeHidden: true })
  return (
    <section className="shape__level">
      <h3>{name}</h3>
      <div className="shape__columns">
        <div>
          <div className="shape__label">Fields</div>
          <ul className="shape__fields">
            {fields.map((field, index) => (
              <ShapeField key={field.id} doc={doc} field={field} index={index} last={index === fields.length - 1} />
            ))}
          </ul>
          {fields.length === 0 && <p className="shape__hint">No fields yet.</p>}
          <Menu label="+ Field" title="Add a field" align="left" className="records__add">
            {(close) => (
              <>
                {FIELD_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => {
                      addField(doc, { name: KIND_LABELS[kind], kind, parent: list })
                      close()
                    }}
                  >
                    {KIND_LABELS[kind]}
                  </button>
                ))}
              </>
            )}
          </Menu>
        </div>
        <div>
          <div className="shape__label">Layout</div>
          <LevelForm doc={doc} list={list} />
        </div>
      </div>
    </section>
  )
}

function ShapeField({ doc, field, index, last }: { doc: Y.Doc; field: Field; index: number; last: boolean }) {
  const name = field.name || 'Untitled'
  return (
    <li className={field.hidden ? 'shape__item is-hidden' : 'shape__item'}>
      <div className="shape__field">
        <InlineText value={field.name} onChange={(next) => renameField(doc, field.id, next)} placeholder="Untitled" ariaLabel="Field name" />
        <span className="shape__kind">{KIND_LABELS[field.kind]}</span>
        <span className="shape__tools">
          <button type="button" className="shape__tool" title={`Move ${name} up`} disabled={index === 0} onClick={() => moveField(doc, field.id, index - 1)}>
            ↑
          </button>
          <button type="button" className="shape__tool" title={`Move ${name} down`} disabled={last} onClick={() => moveField(doc, field.id, index + 1)}>
            ↓
          </button>
          {canBeUnique(field) && (
            <button type="button" className="shape__tool" aria-pressed={field.unique} onClick={() => setFieldUnique(doc, field.id, !field.unique)}>
              {field.unique ? 'Stop flagging duplicates' : 'Flag duplicates'}
            </button>
          )}
          {field.kind === 'relation' && (
            <button type="button" className="shape__tool" aria-pressed={field.noLoops} onClick={() => setFieldNoLoops(doc, field.id, !field.noLoops)}>
              {field.noLoops ? 'Allow loops' : 'Forbid loops'}
            </button>
          )}
          <button type="button" className="shape__tool" onClick={() => setFieldHidden(doc, field.id, !field.hidden)}>
            {field.hidden ? 'Show' : 'Hide'}
          </button>
          <button
            type="button"
            className="shape__tool is-danger"
            onClick={() => {
              if (window.confirm(`Delete the field “${name}” and everything stored in it?`)) deleteField(doc, field.id)
            }}
          >
            Delete
          </button>
        </span>
      </div>
      {field.kind === 'choice' && (
        <div className="shape__detail">
          <ChoiceEditor doc={doc} field={field} />
        </div>
      )}
      {field.kind === 'calculated' && (
        <div className="shape__detail">
          <CalculationEditor doc={doc} field={field} />
        </div>
      )}
      {field.kind === 'list' && (
        <div className="shape__nested">
          <ShapeLevel doc={doc} list={field.id} name={`Each of ${name}`} />
        </div>
      )}
    </li>
  )
}
