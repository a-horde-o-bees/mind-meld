import type * as Y from 'yjs'
import {
  FIELD_KINDS,
  addField,
  addTable,
  deleteField,
  deleteTable,
  deleteView,
  getLevel,
  listFields,
  listRecords,
  listTables,
  listViews,
  inTable,
  moveField,
  renameField,
  renameTable,
  renameView,
  canBeUnique,
  setFieldHidden,
  setFieldListed,
  setFieldNoLoops,
  setFieldTarget,
  setFieldUnique,
  setLevel,
  setTableShown,
  type Field,
  type Table,
} from '../collab/records'
import { LEVEL_LAYOUTS, canSummarise, summaryFields, titleField, type LevelSettings } from '../lib/level'
import { CalculationEditor, ChoiceEditor, KIND_LABELS, OWN_RECORDS_NAME, hasOwnRecords, useDocVersion } from './RecordsView'
import { InlineText, Menu } from './ui'
import { GROUPABLE } from './ViewBar'

// Stands for the document's own records in the target chooser, where an empty value means nothing is chosen yet.
const OWN = '$own'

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
          <option value="groups">Groups: a row per group, opening as a checklist</option>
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
 * A document's whole shape in one place: its own records and each table, with
 * how each is shown and the fields its records have. A list's own level is
 * nested under the list.
 */
export function ShapePanel({ doc }: { doc: Y.Doc }) {
  useDocVersion(doc)
  const views = listViews(doc)
  const tables = listTables(doc)
  return (
    <div className="shape">
      <p className="shape__hint">
        What this document holds and how it is shown. Changes apply at once, for everyone, and never remove what is stored unless a field is deleted.
      </p>
      {hasOwnRecords(doc) && <ShapeLevel doc={doc} list={null} name={OWN_RECORDS_NAME} />}
      {tables.map((table) => (
        <ShapeLevel key={table.id} doc={doc} list={table.id} name={table.name} table={table} />
      ))}
      <button type="button" className="records__new" onClick={() => addTable(doc, 'New table')}>
        + Table
      </button>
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

function ShapeLevel({ doc, list, name, table }: { doc: Y.Doc; list: string | null; name: string; table?: Table }) {
  const fields = listFields(doc, list, { includeHidden: true })
  return (
    <section className="shape__level">
      {table ? (
        <h3 className="shape__field">
          <InlineText value={table.name} onChange={(next) => renameTable(doc, table.id, next)} placeholder="Untitled" ariaLabel="Table name" />
          <button
            type="button"
            className="shape__tool is-danger"
            onClick={() => {
              const held = listRecords(doc, inTable(table.id)).length
              if (window.confirm(`Delete the table “${table.name || 'Untitled'}”, its fields and its ${held === 1 ? 'one record' : `${held} records`}?`)) deleteTable(doc, table.id)
            }}
          >
            Delete
          </button>
        </h3>
      ) : (
        <h3>{name}</h3>
      )}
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
          {table && (
            <label className="shape__check">
              <input type="checkbox" checked={table.shown} onChange={(event) => setTableShown(doc, table.id, event.target.checked)} />
              Show as a tab of the document
            </label>
          )}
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
      {field.kind === 'reference' && (
        <div className="shape__detail">
          <label>
            Points at one of{' '}
            <select
              value={field.target ? (field.target.level ?? OWN) : ''}
              onChange={(event) => setFieldTarget(doc, field.id, event.target.value === OWN ? null : event.target.value)}
            >
              {!field.target && <option value="">Choose a table</option>}
              {(hasOwnRecords(doc) || field.target?.level === null) && <option value={OWN}>{OWN_RECORDS_NAME}</option>}
              {listTables(doc).map((table) => (
                <option key={table.id} value={table.id}>
                  {table.name || 'Untitled'}
                </option>
              ))}
              {field.target?.level && !listTables(doc).some((table) => table.id === field.target!.level) && <option value={field.target.level}>A list's items</option>}
            </select>
          </label>
          {field.target && (
            <label className="shape__check">
              <input type="checkbox" checked={field.listed} onChange={(event) => setFieldListed(doc, field.id, event.target.checked)} />
              Show a list of these on the page of the record they point at
            </label>
          )}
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
