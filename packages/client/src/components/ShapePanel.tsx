import type * as Y from 'yjs'
import {
  FIELD_KINDS,
  calculationSources,
  getField,
  listFields,
  listTables,
  canBeUnique,
  canChangeKind,
  CHANGEABLE_KINDS,
  countUnfit,
  listChoices,
  type Value,
  lossOf,
  nameField,
  type Field,
  type Table,
} from '../collab/records'
import { useMemo, useState, useSyncExternalStore } from 'react'
import { channelOf, type Change, type Channel } from '../collab/channel'
import { LossRefusal, OperationError, readSchema } from '../collab/operations'
import { KIND_LABELS, ShapeMark, shapeNote, useReading } from './RecordsView'
import { levelKey, tableKey } from '../collab/shape-diff'
import { useVersion } from '../collab/version'
import { BlocksEditor } from './BlocksEditor'
import type { DocHandle } from '../collab/docs'
import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { DRAG_SENSORS } from '../lib/drag'
import { choicePrompt, fieldPrompt, tablePrompt, trimPrompt, type Loss } from '../lib/delete-prompt'
import { DEFAULTABLE, REQUIRABLE, summarise, type Limits } from '../lib/rules'
import { Expandable, InlineText, Menu, RenameInput } from './ui'

// Stands for the document's own records in the target chooser, where an empty value means nothing is chosen yet.

/** The text field a level's records are called by, wherever one of them is named. */
function NamedBy({ doc, data, list }: { doc: Y.Doc; data: Channel; list: string }) {
  const named = nameField(doc, list)
  return (
    <label>
      Name records by
      <select value={named?.id ?? ''} onChange={(event) => event.target.value && data.change([{ op: 'name_records_by', of: list, field: event.target.value }])}>
        {!named && <option value="">No text field</option>}
        {listFields(doc, list, { includeHidden: true })
          .filter((field) => field.kind === 'text')
          .map((field) => (
            <option key={field.id} value={field.id}>
              {field.name || 'Untitled'}
            </option>
          ))}
      </select>
    </label>
  )
}

/** Re-render on any change to the document; the lists below are rebuilt from it. */
function useDocVersion(doc: Y.Doc): number {
  const [store] = useState(() => {
    let version = 0
    return {
      subscribe: (onChange: () => void) => {
        const bump = () => {
          version += 1
          onChange()
        }
        doc.on('update', bump)
        return () => doc.off('update', bump)
      },
      read: () => version,
    }
  })
  return useSyncExternalStore(store.subscribe, store.read, store.read)
}

/**
 * A document's whole shape: its data, which says what it holds, and its
 * blocks, which say what is shown of that.
 */
export function ShapePanel({ doc, handle }: { doc: Y.Doc; handle?: DocHandle }) {
  useDocVersion(doc)
  const data = useMemo(() => channelOf(doc), [doc])
  const shown = useReading(data)
  const tables = listTables(doc)
  const version = useVersion()
  if (version) {
    // A version shows every part at once, so each change to the shape is on the one page.
    const removed = listTables(version.before).filter((table) => !tables.some((each) => each.id === table.id))
    return (
      <div className="shape shape--version">
        <h2 className="shape__part">Data model</h2>
        {tables.map((table) => (
          <ShapeLevel key={table.id} doc={doc} data={data} table={table} />
        ))}
        {removed.map((table) => (
          <section key={table.id} className="shape__level is-lit is-gone">
            <ShapeMark at={tableKey(table.id)} gone note="removed" />
            <h3>{table.name || 'Untitled'}</h3>
          </section>
        ))}
        <h2 className="shape__part">Blocks</h2>
        <BlocksEditor reach={{ doc, data, shown }} handle={handle} />
      </div>
    )
  }
  return (
    <div className="shape">
      <p className="shape__hint">What this document holds. Changes apply at once, for everyone, and never remove what is stored unless a field or a table is deleted.</p>
      {tables.map((table) => (
        <ShapeLevel key={table.id} doc={doc} data={data} table={table} />
      ))}
      <button type="button" className="records__new" onClick={() => data.change([{ op: 'add_table', name: 'New table' }])}>
        + Table
      </button>
    </div>
  )
}

function ShapeLevel({ doc, data, table }: { doc: Y.Doc; data: Channel; table: Table }) {
  const list = table.id
  const fields = listFields(doc, list, { includeHidden: true })
  const version = useVersion()
  const removed = version ? listFields(version.before, list, { includeHidden: true }).filter((field) => getField(doc, field.id) === null) : []
  const [renaming, setRenaming] = useState(false)
  return (
    <section className="shape__level">
        <h3 className="shape__field is-lit">
          <ShapeMark at={tableKey(table.id)} note={version && !listTables(version.before).some((each) => each.id === table.id) ? 'added' : 'renamed'} />
          {renaming ? (
            <RenameInput
              value={table.name}
              label="Table name"
              onDone={(next) => {
                setRenaming(false)
                if (next !== null) data.change([{ op: 'change_table', table: table.id, name: next }])
              }}
            />
          ) : (
            <InlineText value={table.name} onChange={(next) => data.change([{ op: 'change_table', table: table.id, name: next }])} placeholder="Untitled" ariaLabel="Table name" />
          )}
          <Menu label="⋯" title={`${table.name || 'Untitled'} actions`} align="left">
            {(close) => (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setRenaming(true)
                    close()
                  }}
                >
                  Rename
                </button>
                <button
                  type="button"
                  className="is-danger"
                  onClick={() => {
                    if (window.confirm(tablePrompt(table.name || 'Untitled', lossOf(doc, { table: table.id })))) data.change([{ op: 'delete_table', table: table.id, confirm: true }])
                    close()
                  }}
                >
                  Delete
                </button>
              </>
            )}
          </Menu>
        </h3>
      <div className="shape__properties is-lit">
        <ShapeMark at={levelKey(list)} />
        <div className="shape__label">Properties</div>
        <div className="level">
          <NamedBy doc={doc} data={data} list={list} />
        </div>
      </div>
      <div>
          {fields.length === 0 && removed.length === 0 ? (
            <p className="shape__hint">No fields yet.</p>
          ) : (
            <DragDropProvider
              sensors={DRAG_SENSORS}
              onDragEnd={(event) => {
                const source = event.operation.source
                if (event.canceled || !isSortable(source) || source.sortable.index === source.sortable.initialIndex) return
                data.change([{ op: 'change_field', field: String(source.id), index: source.sortable.index }])
              }}
            >
              <div className="shape__scroll">
              <table className="shape__table">
                <thead>
                  <tr>
                    <th aria-label="Reorder" />
                    <th>Field</th>
                    <th>Properties</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                {fields.map((field, index) => (
                  <ShapeField key={field.id} doc={doc} data={data} field={field} index={index} />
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
                      <td className="shape__tools is-lit">
                        <ShapeMark at={field.id} gone note="removed" part="end" />
                      </td>
                    </tr>
                  </tbody>
                ))}
              </table>
              </div>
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
                      data.change([{ op: 'add_field', table: list, name: KIND_LABELS[kind], kind }])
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
      <details className="views__stored">
        <summary>As stored</summary>
        <pre>{JSON.stringify(stored(doc, table), null, 2)}</pre>
      </details>
    </section>
  )
}

/** A table as the document holds it: what an agent reads, and what a change to the shape is written against. */
function stored(doc: Y.Doc, table: Table): unknown {
  return readSchema(doc).tables.find((each) => each.id === table.id)
}

// What a field's kind needs said before it does anything, in a few words for its row.
function setup(doc: Y.Doc, field: Field): string[] {
  if (field.kind === 'reference') {
    if (!field.target) return ['Points nowhere yet']
    const level = field.target.level
    return [`Points at ${listTables(doc).find((table) => table.id === level)?.name || 'a deleted table'}`, ...(field.several ? ['Holds several'] : []), ...(field.owned ? ['Deleted with what it points at'] : [])]
  }
  if (field.kind === 'calculated') {
    if (!field.calc) return ['Not set up yet']
    return [`${field.calc.sum ? 'Adds up' : 'Counts'} the records that point here`]
  }
  return []
}

// A rule typed half-way is not yet one the field can take, so it is left as it was until it reads.
function attempt(change: () => void): void {
  try {
    change()
  } catch (error) {
    if (!(error instanceof OperationError)) throw error
  }
}

/** Make a removal, and where the channel refuses it for what people filled in, ask about that loss first. */
function remove(data: Channel, change: Extract<Change, { op: 'delete_choice' }> | { op: 'change_field'; field: string; several: false }, ask: (loss: Loss) => string | null): void {
  try {
    data.change([change])
  } catch (refused) {
    if (!(refused instanceof LossRefusal)) throw refused
    const question = ask(refused.loss)
    if (question !== null && !window.confirm(question)) return
    data.change([{ ...change, confirm: true }])
  }
}

const numberOr = (raw: string): number | undefined => (raw.trim() === '' || !Number.isFinite(Number(raw)) ? undefined : Number(raw))

/** What a field is set up with, then the conditions its values are flagged against, gathered under one heading because none of them is ever enforced on a write. */
function FieldProperties({ doc, data, field }: { doc: Y.Doc; data: Channel; field: Field }) {
  const limits = field.limits ?? {}
  const set = (settings: Omit<Extract<Change, { op: 'change_field'; several?: true }>, 'op' | 'field'>) => data.change([{ op: 'change_field', field: field.id, ...settings }])
  const limit = (patch: Limits) => attempt(() => set({ limits: { ...limits, ...patch } }))
  const preset = (value: Value) => attempt(() => set({ default: value }))
  const held = field.defaultValue
  const validated = REQUIRABLE.includes(field.kind) || canBeUnique(field) || field.kind === 'number' || field.kind === 'text'
  const unfit = canChangeKind(field) ? countUnfit(doc, field.id) : 0
  return (
    <div className="level shape__props-panel">
      <label>
        Type
        {canChangeKind(field) ? (
          <select value={field.kind} onChange={(event) => set({ kind: CHANGEABLE_KINDS.find((kind) => kind === event.target.value) ?? field.kind })}>
            {CHANGEABLE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {KIND_LABELS[kind]}
              </option>
            ))}
          </select>
        ) : (
          <span className="shape__fixed" title="This type holds more than a single value, so it cannot be changed to another.">
            {KIND_LABELS[field.kind]}
          </span>
        )}
        {unfit > 0 && <small className="shape__unfit">These kept what they held before the type changed. They are flagged in the table until someone enters a value that fits or discards them.</small>}
      </label>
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
        <input type="text" defaultValue={field.description} placeholder="What this field is for" onBlur={(event) => set({ description: event.target.value.trim() })} />
      </label>
      {field.kind === 'reference' && (
        <label>
          Points at
          <select value={field.target?.level ?? ''} onChange={(event) => event.target.value && set({ target: event.target.value })}>
            {!field.target?.level && <option value="">Choose a table</option>}
            {listTables(doc).map((table) => (
              <option key={table.id} value={table.id}>
                {table.name || 'Untitled'}
              </option>
            ))}
            {field.target?.level && !listTables(doc).some((table) => table.id === field.target!.level) && <option value={field.target.level}>A deleted table</option>}
          </select>
        </label>
      )}
      {field.kind === 'reference' && (
        <label>
          Holds
          <select
            value={field.several ? 'several' : 'one'}
            onChange={(event) => {
              if (event.target.value === 'several') set({ several: true })
              else remove(data, { op: 'change_field', field: field.id, several: false }, (loss) => trimPrompt(field.name || 'Untitled', loss))
            }}
          >
            <option value="one">One record</option>
            <option value="several">Several records</option>
          </select>
        </label>
      )}
      {field.kind === 'reference' && (
        <label>
          {field.several ? 'When those records are deleted' : 'When that record is deleted'}
          <select value={field.owned ? 'owned' : 'related'} onChange={(event) => set({ owned: event.target.value === 'owned' })}>
            <option value="related">{field.several ? 'Keep this one, without them' : 'Keep this one, with the field left empty'}</option>
            <option value="owned">{field.several ? 'Delete this one too, once the last of them is gone' : 'Delete this one too, since it belongs to it'}</option>
          </select>
        </label>
      )}
      {field.kind === 'calculated' && (
        <label>
          Works out
          <CalculationEditor doc={doc} data={data} field={field} />
        </label>
      )}
      {validated && (
        <fieldset className="shape__validation">
          <legend>Data validation</legend>
          <small>Flag values that do not meet the following conditions</small>
          {REQUIRABLE.includes(field.kind) && (
            <label className="shape__check">
              <input type="checkbox" checked={field.required} onChange={(event) => set({ required: event.target.checked })} />
              <span>
                Required <small>not blank</small>
              </span>
            </label>
          )}
          {canBeUnique(field) && (
            <label className="shape__check">
              <input type="checkbox" checked={field.unique} onChange={(event) => set({ unique: event.target.checked })} />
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
    </div>
  )
}

/** One field as a row of the fields table, dragged to a new place by its grip: its name, then everything set on it, type first, summed up and opened in place to change. Whatever more its kind holds sits on a row beneath. */
function ShapeField({ doc, data, field, index }: { doc: Y.Doc; data: Channel; field: Field; index: number }) {
  const name = field.name || 'Untitled'
  const { ref, handleRef, isDragSource } = useSortable({ id: field.id, index })
  const unfit = canChangeKind(field) ? countUnfit(doc, field.id) : 0
  const detailed = field.kind === 'choice'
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
          <InlineText value={field.name} onChange={(next) => data.change([{ op: 'change_field', field: field.id, name: next }])} placeholder="Untitled" ariaLabel="Field name" />
          {field.description !== '' && <div className="shape__described">{field.description}</div>}
        </td>
        <td className="shape__props is-lit">
          <ShapeMark at={field.id} part="middle" />
          <Expandable
            of={name}
            summary={[
              KIND_LABELS[field.kind],
              ...(unfit > 0 ? [unfit === 1 ? '⚠ 1 value does not fit' : `⚠ ${unfit} values do not fit`] : []),
              ...setup(doc, field),
              ...summarise({ ...field, unique: field.unique && canBeUnique(field) }),
            ]}
          >
            {() => <FieldProperties doc={doc} data={data} field={field} />}
          </Expandable>
        </td>
        <td className="shape__tools is-lit">
          <ShapeMark at={field.id} note={note} part="end" />
          {/* Which fields a view shows is the view's to say. This only brings back a field hidden before that was so. */}
          {field.hidden && (
            <button type="button" className="shape__tool" onClick={() => data.change([{ op: 'change_field', field: field.id, hidden: false }])}>
              Show
            </button>
          )}
          <button
            type="button"
            className="shape__tool is-danger"
            onClick={() => {
              if (window.confirm(fieldPrompt(name, lossOf(doc, { field: field.id })))) data.change([{ op: 'delete_field', field: field.id, confirm: true }])
            }}
          >
            Delete
          </button>
        </td>
      </tr>
      {detailed && (
        <tr>
          <td />
          <td colSpan={3} className="shape__detail">
            <ChoiceEditor doc={doc} data={data} field={field} />
          </td>
        </tr>
      )}
    </tbody>
  )
}

function ChoiceEditor({ doc, data, field }: { doc: Y.Doc; data: Channel; field: Field }) {
  useDocVersion(doc)
  const [draft, setDraft] = useState('')
  const choices = listChoices(doc, field.id)
  const add = () => {
    const name = draft.trim()
    if (name === '') return
    data.change([{ op: 'add_choice', field: field.id, name }])
    setDraft('')
  }
  return (
    <div className="records__choices">
      {choices.map((choice) => (
        <div key={choice.id} className="records__choice">
          <InlineText value={choice.name} onChange={(name) => data.change([{ op: 'rename_choice', choice: choice.id, name }])} ariaLabel="Choice name" />
          <button
            type="button"
            title="Remove choice"
            onClick={() => remove(data, { op: 'delete_choice', choice: choice.id }, (loss) => choicePrompt(choice.name || 'Untitled', loss))}
          >
            ✕
          </button>
        </div>
      ))}
      <input
        className="table__input"
        value={draft}
        placeholder="Add a choice"
        aria-label="Add a choice"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') add()
        }}
        onBlur={add}
      />
    </div>
  )
}

/** Which records a calculated field reads, and whether it counts them or adds up one of their numbers. */
function CalculationEditor({ doc, data, field }: { doc: Y.Doc; data: Channel; field: Field }) {
  const sources = calculationSources(doc, field.parent)
  const over = sources.find((source) => source.id === field.calc?.over)
  const numbers = over ? listFields(doc, over.parent, { includeHidden: true }).filter((other) => other.kind === 'number' || other.kind === 'counter') : []
  const label = (source: Field) => `${listTables(doc).find((table) => table.id === source.parent)?.name || 'Untitled'}, by ${source.name || 'Untitled'}`
  if (sources.length === 0) return <p className="records__hint">Nothing points at these records yet. Add a reference field to another table that points here; this field counts or adds up the records that do.</p>
  return (
    <div className="records__calculation">
      <select
        aria-label="Records to read"
        value={over?.id ?? ''}
        onChange={(event) => {
          if (event.target.value !== '') data.change([{ op: 'change_field', field: field.id, calc: { over: event.target.value, sum: null } }])
        }}
      >
        {!over && <option value="">Pick what to read</option>}
        {sources.map((source) => (
          <option key={source.id} value={source.id}>
            {label(source)}
          </option>
        ))}
      </select>
      {over && (
        <select
          aria-label="What to work out"
          value={numbers.some((number) => number.id === field.calc?.sum) ? field.calc!.sum! : ''}
          onChange={(event) => data.change([{ op: 'change_field', field: field.id, calc: { over: over.id, sum: event.target.value === '' ? null : event.target.value } }])}
        >
          <option value="">Count them</option>
          {numbers.map((number) => (
            <option key={number.id} value={number.id}>
              Add up {number.name || 'Untitled'}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}
