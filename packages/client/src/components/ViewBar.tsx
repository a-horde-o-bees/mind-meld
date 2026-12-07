import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { useState } from 'react'
import type * as Y from 'yjs'
import {
  addView,
  deleteView,
  listChoices,
  moveView,
  renameView,
  setViewSettings,
  type Field,
  type FieldKind,
  type SavedView,
} from '../collab/records'
import type { Filter, FilterTest, ViewSettings } from '../lib/view'
import { DRAG_SENSORS } from '../lib/drag'
import { InlineText, Menu, RenameInput } from './ui'

/** Kinds whose values a view can test, order and gather by. */
const FILTERABLE: FieldKind[] = ['text', 'number', 'counter', 'calculated', 'checkbox', 'date', 'choice', 'link', 'person']
const NUMERIC: FieldKind[] = ['number', 'counter', 'calculated']
export const GROUPABLE: FieldKind[] = ['choice', 'checkbox', 'date', 'text', 'person', 'reference']

type Test = FilterTest['test']

const NUMBER_TESTS: [Test, string][] = [['above', 'is more than'], ['below', 'is less than'], ['filled', 'is filled'], ['empty', 'is empty']]

const TESTS: Record<string, [Test, string][]> = {
  text: [['contains', 'contains'], ['filled', 'is filled'], ['empty', 'is empty']],
  link: [['contains', 'contains'], ['filled', 'is filled'], ['empty', 'is empty']],
  number: NUMBER_TESTS,
  counter: NUMBER_TESTS,
  calculated: NUMBER_TESTS,
  date: [['below', 'is before'], ['above', 'is after'], ['filled', 'is filled'], ['empty', 'is empty']],
  choice: [['is', 'is'], ['isNot', 'is not'], ['filled', 'is filled'], ['empty', 'is empty']],
  checkbox: [['filled', 'is ticked'], ['empty', 'is not ticked']],
  person: [['filled', 'is filled'], ['empty', 'is empty']],
}

function blank(field: Field, test: Test, doc: Y.Doc): Filter {
  if (test === 'empty' || test === 'filled') return { field: field.id, test }
  if (test === 'contains') return { field: field.id, test, value: '' }
  if (test === 'is' || test === 'isNot') return { field: field.id, test, value: listChoices(doc, field.id)[0]?.id ?? '' }
  return { field: field.id, test, value: NUMERIC.includes(field.kind) ? 0 : '' }
}

export function ViewBar({
  doc,
  fields,
  views,
  active,
  readOnly,
  onSelect,
}: {
  doc: Y.Doc
  fields: Field[]
  views: SavedView[]
  active: SavedView | null
  readOnly: boolean
  onSelect: (id: string | null) => void
}) {
  const usable = fields.filter((field) => FILTERABLE.includes(field.kind))
  const byId = new Map(fields.map((field) => [field.id, field]))
  const name = (id: string) => byId.get(id)?.name || 'Untitled'
  const change = (patch: Partial<ViewSettings>) => {
    if (active) setViewSettings(doc, active.id, { ...active.settings, ...patch })
  }
  const settings = active?.settings

  return (
    <div className="views">
      <div className="views__tabs" role="tablist" aria-label="Views">
        <button type="button" role="tab" aria-selected={active === null} className={active === null ? 'is-active' : ''} onClick={() => onSelect(null)}>
          All
        </button>
        <DragDropProvider
          sensors={DRAG_SENSORS}
          onDragEnd={(event) => {
            const source = event.operation.source
            if (event.canceled || !isSortable(source) || source.sortable.index === source.sortable.initialIndex) return
            moveView(doc, String(source.id), source.sortable.index)
          }}
        >
          {views.map((view, index) => (
            <ViewTab
              key={view.id}
              doc={doc}
              view={view}
              index={index}
              selected={active?.id === view.id}
              readOnly={readOnly}
              onSelect={() => onSelect(view.id)}
            />
          ))}
        </DragDropProvider>
        {!readOnly && (
          <button type="button" className="views__add" title="Save a new view" onClick={() => onSelect(addView(doc, 'New view').id)}>
            + View
          </button>
        )}
      </div>

      {active && settings && (
        <div className="views__settings">
          {!readOnly && (
            <InlineText value={active.name} onChange={(next) => renameView(doc, active.id, next)} placeholder="Untitled" ariaLabel="View name" className="views__name" />
          )}

          {settings.filters.map((filter, index) => {
            const field = byId.get(filter.field)
            const replace = (next: Filter) => change({ filters: settings.filters.map((each, at) => (at === index ? next : each)) })
            return (
              <span key={index} className="views__rule">
                <strong>{field ? name(filter.field) : 'Deleted field'}</strong>
                {field && !readOnly ? (
                  <select aria-label="Test" value={filter.test} onChange={(event) => replace(blank(field, event.target.value as Test, doc))}>
                    {(TESTS[field.kind] ?? []).map(([test, label]) => (
                      <option key={test} value={test}>
                        {label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span>{(field && TESTS[field.kind]?.find(([test]) => test === filter.test)?.[1]) ?? filter.test}</span>
                )}
                {field && 'value' in filter && (
                  <FilterValue doc={doc} field={field} filter={filter} readOnly={readOnly} onChange={replace} />
                )}
                {!readOnly && (
                  <button type="button" title="Remove filter" onClick={() => change({ filters: settings.filters.filter((_, at) => at !== index) })}>
                    ✕
                  </button>
                )}
              </span>
            )
          })}

          {settings.sorts.map((sort, index) => (
            <span key={`sort-${index}`} className="views__rule">
              Sort by <strong>{byId.has(sort.field) ? name(sort.field) : 'Deleted field'}</strong>
              <button
                type="button"
                disabled={readOnly}
                title="Reverse"
                onClick={() => change({ sorts: settings.sorts.map((each, at) => (at === index ? { ...each, descending: !each.descending } : each)) })}
              >
                {sort.descending ? '↓' : '↑'}
              </button>
              {!readOnly && (
                <button type="button" title="Remove sort" onClick={() => change({ sorts: settings.sorts.filter((_, at) => at !== index) })}>
                  ✕
                </button>
              )}
            </span>
          ))}

          {settings.totals.map((id) => (
            <span key={`total-${id}`} className="views__rule">
              Total of <strong>{byId.has(id) ? name(id) : 'Deleted field'}</strong>
              {!readOnly && (
                <button type="button" title="Remove total" onClick={() => change({ totals: settings.totals.filter((each) => each !== id) })}>
                  ✕
                </button>
              )}
            </span>
          ))}

          {settings.group !== null && (
            <span className="views__rule">
              Grouped by <strong>{byId.has(settings.group) ? name(settings.group) : 'Deleted field'}</strong>
              {!readOnly && (
                <button type="button" title="Stop grouping" onClick={() => change({ group: null })}>
                  ✕
                </button>
              )}
            </span>
          )}

          {!readOnly && (
            <>
              <Picker
                label="+ Filter"
                fields={usable}
                onPick={(field) => change({ filters: [...settings.filters, blank(field, TESTS[field.kind]![0]![0], doc)] })}
              />
              <Picker
                label="+ Sort"
                fields={usable.filter((field) => !settings.sorts.some((sort) => sort.field === field.id))}
                onPick={(field) => change({ sorts: [...settings.sorts, { field: field.id, descending: false }] })}
              />
              <Picker
                label="+ Total"
                fields={fields.filter((field) => NUMERIC.includes(field.kind) && !settings.totals.includes(field.id))}
                onPick={(field) => change({ totals: [...settings.totals, field.id] })}
              />
              <Menu label={settings.hide.length > 0 ? `Fields (${settings.hide.length} hidden)` : 'Fields'} className="views__add">
                {() => (
                  <>
                    {fields.map((field) => (
                      <label key={field.id} className="views__field">
                        <input
                          type="checkbox"
                          checked={!settings.hide.includes(field.id)}
                          onChange={(event) =>
                            change({ hide: event.target.checked ? settings.hide.filter((id) => id !== field.id) : [...settings.hide, field.id] })
                          }
                        />
                        {field.name || 'Untitled'}
                      </label>
                    ))}
                  </>
                )}
              </Menu>
              <Picker label="Group" fields={usable.filter((field) => GROUPABLE.includes(field.kind))} onPick={(field) => change({ group: field.id })} />
              <button
                type="button"
                className="views__delete"
                onClick={() => {
                  if (window.confirm(`Delete the view “${active.name || 'Untitled'}” for everyone? The records are not affected.`)) {
                    deleteView(doc, active.id)
                    onSelect(null)
                  }
                }}
              >
                Delete view
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function Picker({ label, fields, onPick }: { label: string; fields: Field[]; onPick: (field: Field) => void }) {
  if (fields.length === 0) return null
  return (
    <Menu label={label} className="views__add">
      {(close) => (
        <>
          {fields.map((field) => (
            <button key={field.id} type="button" onClick={() => { onPick(field); close() }}>
              {field.name || 'Untitled'}
            </button>
          ))}
        </>
      )}
    </Menu>
  )
}

function FilterValue({
  doc,
  field,
  filter,
  readOnly,
  onChange,
}: {
  doc: Y.Doc
  field: Field
  filter: Extract<Filter, { value: unknown }>
  readOnly: boolean
  onChange: (filter: Filter) => void
}) {
  if (filter.test === 'is' || filter.test === 'isNot') {
    return (
      <select aria-label="Value" disabled={readOnly} value={String(filter.value)} onChange={(event) => onChange({ ...filter, value: event.target.value })}>
        {listChoices(doc, field.id).map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.name || 'Untitled'}
          </option>
        ))}
      </select>
    )
  }
  if (filter.test === 'contains') {
    return <input aria-label="Value" disabled={readOnly} value={filter.value} placeholder="text" onChange={(event) => onChange({ ...filter, value: event.target.value })} />
  }
  return field && NUMERIC.includes(field.kind) ? (
    <input
      type="number"
      aria-label="Value"
      disabled={readOnly}
      value={typeof filter.value === 'number' ? filter.value : 0}
      onChange={(event) => onChange({ ...filter, value: Number(event.target.value) || 0 })}
    />
  ) : (
    <input type="date" aria-label="Value" disabled={readOnly} value={String(filter.value)} onChange={(event) => onChange({ ...filter, value: event.target.value })} />
  )
}

/** A saved view's tab: click to show it, drag to reorder, double-click to rename. */
function ViewTab({
  doc,
  view,
  index,
  selected,
  readOnly,
  onSelect,
}: {
  doc: Y.Doc
  view: SavedView
  index: number
  selected: boolean
  readOnly: boolean
  onSelect: () => void
}) {
  const { ref } = useSortable({ id: view.id, index, disabled: readOnly })
  const [renaming, setRenaming] = useState(false)

  if (renaming) {
    return (
      <RenameInput
        value={view.name}
        label="View name"
        onDone={(next) => {
          setRenaming(false)
          if (next !== null) renameView(doc, view.id, next)
        }}
      />
    )
  }
  return (
    <button
      ref={ref}
      type="button"
      role="tab"
      aria-selected={selected}
      className={selected ? 'is-active' : ''}
      title={readOnly ? undefined : 'Drag to reorder. Double-click to rename.'}
      onClick={onSelect}
      onDoubleClick={() => !readOnly && setRenaming(true)}
    >
      {view.name || 'Untitled'}
    </button>
  )
}
