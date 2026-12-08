import type * as Y from 'yjs'
import {
  FIELD_KINDS,
  addField,
  addTable,
  deleteField,
  deleteTable,
  getField,
  getLevel,
  listFields,
  listRecords,
  listTables,
  inTable,
  moveField,
  renameField,
  renameTable,
  canBeUnique,
  canChangeKind,
  CHANGEABLE_KINDS,
  setFieldKind,
  countUnfit,
  setFieldRules,
  listChoices,
  SchemaError,
  type Value,
  setFieldHidden,
  setFieldNoLoops,
  setFieldTarget,
  setFieldUnique,
  setLevel,
  type Field,
  type Table,
} from '../collab/records'
import { LEVEL_LAYOUTS, canSummarise, summaryFields, titleField, type LevelSettings } from '../lib/level'
import { useState } from 'react'
import { hasOwnRecords } from '../collab/screens'
import { readSchema } from '../collab/operations'
import { CalculationEditor, ChoiceEditor, KIND_LABELS, OWN_RECORDS_NAME, ShapeMark, shapeNote, useDocVersion } from './RecordsView'
import { levelKey, tableKey } from '../collab/shape-diff'
import { useVersion } from '../collab/version'
import { ViewsEditor } from './ViewsEditor'
import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { DRAG_SENSORS } from '../lib/drag'
import { NumberingForm } from './NumberingForm'
import { DEFAULTABLE, REQUIRABLE, summarise, type Limits } from '../lib/rules'
import { InlineText, Menu } from './ui'
import { GROUPABLE } from './ViewBar'

// Stands for the document's own records in the target chooser, where an empty value means nothing is chosen yet.
const OWN = '$own'

/** How a list field's items are shown on the record that holds them. A table's records are shown by the document's views. */
function LevelForm({ doc, list }: { doc: Y.Doc; list: string | null }) {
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

/** The text field a level's records are called by, wherever one of them is named. */
function NamedBy({ doc, list }: { doc: Y.Doc; list: string | null }) {
  const level = getLevel(doc, list)
  const fields = listFields(doc, list, { includeHidden: true })
  const named = titleField(level, fields)
  return (
    <div className="level">
      <label>
        Name a record by
        <select value={named?.id ?? ''} onChange={(event) => setLevel(doc, list, { ...level, title: event.target.value || null })}>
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
    </div>
  )
}

/**
 * A document's whole shape, in two parts: the tables that say what it holds,
 * and the views that say what it shows of them.
 */
export function ShapePanel({ doc }: { doc: Y.Doc }) {
  useDocVersion(doc)
  const version = useVersion()
  const [tab, setTab] = useState<'tables' | 'views'>('tables')
  const tables = listTables(doc)
  if (version) {
    // A version shows both parts at once, so every change to the shape is on the one screen.
    const removed = listTables(version.before).filter((table) => !tables.some((each) => each.id === table.id))
    return (
      <div className="shape shape--version">
        <h2 className="shape__part">Data</h2>
        {hasOwnRecords(doc) && <ShapeLevel doc={doc} list={null} name={OWN_RECORDS_NAME} />}
        {tables.map((table) => (
          <ShapeLevel key={table.id} doc={doc} list={table.id} name={table.name} table={table} />
        ))}
        {removed.map((table) => (
          <section key={table.id} className="shape__level is-lit is-gone">
            <ShapeMark at={tableKey(table.id)} gone note="removed" />
            <h3>{table.name || 'Untitled'}</h3>
          </section>
        ))}
        <h2 className="shape__part">Views</h2>
        <ViewsEditor doc={doc} />
      </div>
    )
  }
  return (
    <div className="shape">
      <div className="records__tables" role="tablist" aria-label="Parts of the shape">
        <button type="button" role="tab" aria-selected={tab === 'tables'} className={tab === 'tables' ? 'is-active' : ''} onClick={() => setTab('tables')}>
          Data
        </button>
        <button type="button" role="tab" aria-selected={tab === 'views'} className={tab === 'views' ? 'is-active' : ''} onClick={() => setTab('views')}>
          Views
        </button>
      </div>
      {tab === 'views' ? (
        <ViewsEditor doc={doc} />
      ) : (
        <>
          <p className="shape__hint">What this document holds. Changes apply at once, for everyone, and never remove what is stored unless a field or a table is deleted.</p>
          {hasOwnRecords(doc) && <ShapeLevel doc={doc} list={null} name={OWN_RECORDS_NAME} />}
          {tables.map((table) => (
            <ShapeLevel key={table.id} doc={doc} list={table.id} name={table.name} table={table} />
          ))}
          <button type="button" className="records__new" onClick={() => addTable(doc, 'New table')}>
            + Table
          </button>
        </>
      )}
    </div>
  )
}

function ShapeLevel({ doc, list, name, table }: { doc: Y.Doc; list: string | null; name: string; table?: Table }) {
  const fields = listFields(doc, list, { includeHidden: true })
  const level = getLevel(doc, list)
  // A list field's items have no view of their own, so how they are shown and numbered is set here.
  const ownViews = table !== undefined || list === null
  const version = useVersion()
  const removed = version ? listFields(version.before, list, { includeHidden: true }).filter((field) => getField(doc, field.id) === null) : []
  return (
    <section className="shape__level">
      {table ? (
        <h3 className="shape__field is-lit">
          <ShapeMark at={tableKey(table.id)} note={version && !listTables(version.before).some((each) => each.id === table.id) ? 'added' : 'renamed'} />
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
          {fields.length === 0 && removed.length === 0 ? (
            <p className="shape__hint">No fields yet.</p>
          ) : (
            <DragDropProvider
              sensors={DRAG_SENSORS}
              onDragEnd={(event) => {
                const source = event.operation.source
                if (event.canceled || !isSortable(source) || source.sortable.index === source.sortable.initialIndex) return
                moveField(doc, String(source.id), source.sortable.index)
              }}
            >
              <table className="shape__table">
                <thead>
                  <tr>
                    <th aria-label="Reorder" />
                    <th>Field</th>
                    <th>Type</th>
                    <th>Properties</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                {fields.map((field, index) => (
                  <ShapeField key={field.id} doc={doc} field={field} index={index} />
                ))}
                {removed.map((field) => (
                  <tbody key={field.id} className="shape__item is-gone">
                    <tr className="shape__row">
                      <td className="shape__grip is-lit">
                        <ShapeMark at={field.id} gone part="start" />
                      </td>
                      <td className="shape__name is-lit">
                        <ShapeMark at={field.id} gone part="middle" />
                        {field.name || 'Untitled'}
                      </td>
                      <td className="shape__kind is-lit">
                        <ShapeMark at={field.id} gone part="middle" />
                        {KIND_LABELS[field.kind]}
                      </td>
                      <td className="is-lit">
                        <ShapeMark at={field.id} gone part="middle" />
                      </td>
                      <td className="shape__tools is-lit">
                        <ShapeMark at={field.id} gone note="removed" part="end" />
                      </td>
                    </tr>
                  </tbody>
                ))}
              </table>
            </DragDropProvider>
          )}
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
        <div className="is-lit">
          <ShapeMark at={levelKey(list)} />
          <div className="shape__label">{ownViews ? 'Records' : 'Shown as'}</div>
          {ownViews ? (
            <NamedBy doc={doc} list={list} />
          ) : (
            <>
              <LevelForm doc={doc} list={list} />
              <NumberingForm
                value={level.numbering}
                onChange={(numbering) => {
                  const { numbering: _, ...rest } = level
                  setLevel(doc, list, numbering ? { ...rest, numbering } : rest)
                }}
              />
            </>
          )}
        </div>
      </div>
      {ownViews && (
        <details className="views__stored">
          <summary>As stored</summary>
          <pre>{JSON.stringify(stored(doc, table), null, 2)}</pre>
        </details>
      )}
    </section>
  )
}

/** A table as the document holds it: what an agent reads, and what a change to the shape is written against. */
function stored(doc: Y.Doc, table: Table | undefined): unknown {
  const shape = readSchema(doc)
  const level = shape.levels.find((each) => each.list === (table?.id ?? null))?.settings
  return { ...(table ? shape.tables.find((each) => each.id === table.id) : { fields: shape.fields }), ...(level ? { level } : {}) }
}

// What a field's kind needs said before it does anything, in a few words for its row.
function setup(doc: Y.Doc, field: Field): string[] {
  if (field.kind === 'reference') {
    if (!field.target) return ['Points nowhere yet']
    const level = field.target.level
    return [`Points at ${level === null ? OWN_RECORDS_NAME : listTables(doc).find((table) => table.id === level)?.name || "a list's items"}`]
  }
  if (field.kind === 'calculated') return [field.calc ? (field.calc.sum ? 'Adds up a list' : 'Counts a list') : 'Not set up yet']
  return []
}

// A rule typed half-way is not yet one the field can take, so it is left as it was until it reads.
function attempt(change: () => void): void {
  try {
    change()
  } catch (error) {
    if (!(error instanceof SchemaError)) throw error
  }
}

const numberOr = (raw: string): number | undefined => (raw.trim() === '' || !Number.isFinite(Number(raw)) ? undefined : Number(raw))

/** What a field is set up with, then the conditions its values are flagged against, gathered under one heading because none of them is ever enforced on a write. */
function FieldProperties({ doc, field }: { doc: Y.Doc; field: Field }) {
  const limits = field.limits ?? {}
  const limit = (patch: Limits) => attempt(() => setFieldRules(doc, field.id, { limits: { ...limits, ...patch } }))
  const preset = (value: Value) => attempt(() => setFieldRules(doc, field.id, { defaultValue: value }))
  const held = field.defaultValue
  const validated = REQUIRABLE.includes(field.kind) || canBeUnique(field) || field.kind === 'number' || field.kind === 'text'
  return (
    <div className="level shape__props-panel">
      {DEFAULTABLE.includes(field.kind) &&
        (field.kind === 'checkbox' ? (
          <label className="shape__check">
            <input type="checkbox" checked={held === true} onChange={(event) => preset(event.target.checked ? true : null)} />
            <span>
              Ticked by default
              <small>A new record starts ticked.</small>
            </span>
          </label>
        ) : (
          <label>
            Default value
            {field.kind === 'choice' ? (
              <select value={typeof held === 'string' ? held : ''} onChange={(event) => preset(event.target.value || null)}>
                <option value="">None</option>
                {listChoices(doc, field.id).map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.name || 'Untitled'}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type={field.kind === 'number' ? 'number' : field.kind === 'date' ? 'date' : field.kind === 'link' ? 'url' : 'text'}
                defaultValue={held === null ? '' : String(held)}
                placeholder="None"
                onBlur={(event) => {
                  const raw = event.target.value.trim()
                  preset(raw === '' ? null : field.kind === 'number' ? (numberOr(raw) ?? null) : raw)
                }}
              />
            )}
          </label>
        ))}
      <label>
        Description
        <input type="text" defaultValue={field.description} placeholder="What this field is for" onBlur={(event) => setFieldRules(doc, field.id, { description: event.target.value.trim() })} />
      </label>
      {field.kind === 'reference' && (
        <label>
          Points at one of
          <select value={field.target ? (field.target.level ?? OWN) : ''} onChange={(event) => setFieldTarget(doc, field.id, event.target.value === OWN ? null : event.target.value)}>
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
      )}
      {field.kind === 'calculated' && (
        <label>
          Works out
          <CalculationEditor doc={doc} field={field} />
        </label>
      )}
      {validated && (
        <fieldset className="shape__validation">
          <legend>Data validation</legend>
          <small>Flag values that do not meet the following conditions</small>
          {REQUIRABLE.includes(field.kind) && (
            <label className="shape__check">
              <input type="checkbox" checked={field.required} onChange={(event) => setFieldRules(doc, field.id, { required: event.target.checked })} />
              <span>
                Required <small>not blank</small>
              </span>
            </label>
          )}
          {canBeUnique(field) && (
            <label className="shape__check">
              <input type="checkbox" checked={field.unique} onChange={(event) => setFieldUnique(doc, field.id, event.target.checked)} />
              <span>
                Unique <small>no duplicates</small>
              </span>
            </label>
          )}
          {field.kind === 'number' && (
            <>
              <label>
                Min value
                <input type="number" defaultValue={limits.min ?? ''} onBlur={(event) => limit({ min: numberOr(event.target.value) })} />
              </label>
              <label>
                Max value
                <input type="number" defaultValue={limits.max ?? ''} onBlur={(event) => limit({ max: numberOr(event.target.value) })} />
              </label>
            </>
          )}
          {field.kind === 'text' && (
            <>
              <label>
                Min length
                <input type="number" min={0} defaultValue={limits.minLength ?? ''} placeholder="characters" onBlur={(event) => limit({ minLength: numberOr(event.target.value) })} />
              </label>
              <label>
                Max length
                <input type="number" min={0} defaultValue={limits.maxLength ?? ''} placeholder="characters" onBlur={(event) => limit({ maxLength: numberOr(event.target.value) })} />
              </label>
              <label title="A regular expression the whole value must match, such as [A-Z]{2}-\d+">
                Pattern
                <input type="text" defaultValue={limits.pattern ?? ''} placeholder="[A-Z]{2}-\d+" onBlur={(event) => limit({ pattern: event.target.value.trim() || undefined })} />
              </label>
            </>
          )}
        </fieldset>
      )}
      {field.kind === 'relation' && (
        <label className="shape__check">
          <input type="checkbox" checked={field.noLoops} onChange={(event) => setFieldNoLoops(doc, field.id, event.target.checked)} />
          <span>
            No loops
            <small>Refuses a link that would lead back to the record it starts from.</small>
          </span>
        </label>
      )}
    </div>
  )
}

/** One field as a row of the fields table, dragged to a new place by its grip, with whatever more its kind needs set on a row beneath. */
function ShapeField({ doc, field, index }: { doc: Y.Doc; field: Field; index: number }) {
  const name = field.name || 'Untitled'
  const { ref, handleRef, isDragSource } = useSortable({ id: field.id, index })
  const unfit = canChangeKind(field) ? countUnfit(doc, field.id) : 0
  const detailed = field.kind === 'choice' || field.kind === 'list'
  const version = useVersion()
  const was = version ? getField(version.before, field.id) : null
  const note = version ? shapeNote(was, field) : undefined
  return (
    <tbody ref={ref} className={`shape__item${field.hidden ? ' is-hidden' : ''}${isDragSource ? ' is-dragging' : ''}`}>
      <tr className="shape__row">
        <td className="shape__grip is-lit">
          <ShapeMark at={field.id} part="start" />
          <button type="button" className="checklist__grip" ref={handleRef} title="Drag to reorder" aria-label={`Drag ${name} to reorder`}>
            ⠿
          </button>
        </td>
        <td className="shape__name is-lit">
          <ShapeMark at={field.id} part="middle" />
          {was && was.name !== field.name && <span className="was">{was.name || 'Untitled'} </span>}
          <InlineText value={field.name} onChange={(next) => renameField(doc, field.id, next)} placeholder="Untitled" ariaLabel="Field name" />
          {field.description !== '' && <div className="shape__described">{field.description}</div>}
        </td>
        <td className="shape__kind is-lit">
          <ShapeMark at={field.id} part="middle" />
          {canChangeKind(field) ? (
            <select aria-label={`Type of ${name}`} value={field.kind} onChange={(event) => setFieldKind(doc, field.id, CHANGEABLE_KINDS.find((kind) => kind === event.target.value) ?? field.kind)}>
              {CHANGEABLE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {KIND_LABELS[kind]}
                </option>
              ))}
            </select>
          ) : (
            KIND_LABELS[field.kind]
          )}
          {unfit > 0 && (
            <div className="shape__unfit" title="These kept what they held before the type changed. They are flagged in the table until someone enters a value that fits or discards them.">
              ⚠ {unfit === 1 ? '1 value does not fit' : `${unfit} values do not fit`}
            </div>
          )}
        </td>
        <td className="shape__props is-lit">
          <ShapeMark at={field.id} part="middle" />
          <Menu label={`${[...setup(doc, field), ...summarise({ ...field, unique: field.unique && canBeUnique(field), noLoops: field.noLoops && field.kind === 'relation' })].join(', ') || 'None'} ▾`} title={`Properties of ${name}`} align="right" className="shape__props-menu">
            {() => <FieldProperties doc={doc} field={field} />}
          </Menu>
        </td>
        <td className="shape__tools is-lit">
          <ShapeMark at={field.id} note={note} part="end" />
          {/* Which fields a view shows is the view's to say. This only brings back a field hidden before that was so. */}
          {field.hidden && (
            <button type="button" className="shape__tool" onClick={() => setFieldHidden(doc, field.id, false)}>
              Show
            </button>
          )}
          <button
            type="button"
            className="shape__tool is-danger"
            onClick={() => {
              if (window.confirm(`Delete the field “${name}” and everything stored in it?`)) deleteField(doc, field.id)
            }}
          >
            Delete
          </button>
        </td>
      </tr>
      {detailed && (
        <tr>
          <td />
          <td colSpan={4} className={field.kind === 'list' ? 'shape__nested' : 'shape__detail'}>
            {field.kind === 'choice' && <ChoiceEditor doc={doc} field={field} />}
            {field.kind === 'list' && <ShapeLevel doc={doc} list={field.id} name={`Each of ${name}`} />}
          </td>
        </tr>
      )}
    </tbody>
  )
}
