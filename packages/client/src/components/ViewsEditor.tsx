import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { useState, type ReactNode } from 'react'
import type * as Y from 'yjs'
import { getField, listFields, listTables, type Field } from '../collab/records'
import { copyScreen, deleteScreen, getScreen, hasOwnRecords, listLenses, listScreens, moveScreen, setScreen, setStart, type Lens } from '../collab/screens'
import { AGGREGATES, type AggregateKind, type Filter } from '../lib/view'
import { SCREEN_KINDS, THIS_RECORD, type RowItem, type Screen, type ScreenKind as AnyKind, type ShowItem, type TextScreen } from '../lib/screen'
import { DRAG_SENSORS } from '../lib/drag'
import { NumberingForm } from './NumberingForm'
import { InlineText, Listed, Menu, RenameInput } from './ui'
import { screenKey } from '../collab/shape-diff'
import { useVersion } from '../collab/version'
import { AGGREGATE_LABELS, ShapeMark } from './RecordsView'
import { FILTERABLE, FilterValue, GROUPABLE, NUMERIC, TESTS, blank, type Test } from './Filters'

// A text is a document's whole body, set by its starting shape, so it is not among the kinds a view is made as or changed to.
type ScreenKind = Exclude<AnyKind, 'text'>
const KINDS = SCREEN_KINDS.filter((kind): kind is ScreenKind => kind !== 'text')

const AGGREGATE_HINTS: Record<AggregateKind, string> = {
  sum: 'Every number added up.',
  count: 'How many records hold something here.',
  average: 'The total divided by how many hold a number.',
  min: 'The smallest number.',
  max: 'The largest number.',
}

// Kinds whose values have an order to sort by.
const SORTABLE = ['text', 'number', 'checkbox', 'date', 'choice', 'link']

const KIND_NAMES: Record<ScreenKind, string> = {
  list: 'List',
  table: 'Table',
  checklist: 'Checklist',
  record: 'Record',
  tabs: 'Tabs',
}

const KIND_HINTS: Record<ScreenKind, string> = {
  list: 'A row for each record, or for each group of them, that opens another page',
  table: 'Every record as a row of cells, edited in place',
  checklist: 'Records to tick off, edited in place',
  record: 'One record on its own',
  tabs: 'Other pages side by side as tabs',
}

// Stands for the document's own records in a chooser, where an empty value means nothing is chosen.
const OWN = '$own'

const nameOf = (field: Field | undefined | null) => field?.name || 'Untitled'

function levelName(doc: Y.Doc, level: string | null): string {
  if (level === null) return 'Records'
  const table = listTables(doc).find((each) => each.id === level)
  return table ? table.name || 'Untitled' : `Each of ${nameOf(getField(doc, level))}`
}

/** A view of this kind showing a level the plainest way, to be changed from there. */
function plain(doc: Y.Doc, kind: ScreenKind, name: string, of: string | null): Screen {
  const fields = listFields(doc, of)
  const named = fields.filter((field) => field.kind === 'text').slice(0, 1).map((field) => ({ field: field.id }))
  if (kind === 'tabs') return { kind, name, views: [] }
  if (kind === 'record') return { kind, name, of, show: fields.map((field) => ({ field: field.id })) }
  if (kind === 'table') return { kind, name, of, add: true, columns: fields.map((field) => field.id) }
  const tick = fields.find((field) => field.kind === 'checkbox')
  if (kind === 'checklist') return { kind, name, of, add: true, ...(tick ? { tick: tick.id } : {}), row: named }
  return { kind, name, of, add: true, row: named }
}

/** Things in an order that matters: each is dragged to its place by its handle or removed, and more are added from a menu. */
function Ordered<T>({
  label,
  items,
  describe,
  detail,
  options,
  onChange,
}: {
  label: string
  items: T[]
  describe: (item: T) => string
  detail?: (item: T, replace: (next: T) => void) => ReactNode
  options: { label: string; item: T }[]
  onChange: (next: T[]) => void
}) {
  // What is dragged is known by what it is, since an item has no id of its own; the same thing twice is told apart by its turn.
  const seen = new Map<string, number>()
  const keys = items.map((item) => {
    const said = JSON.stringify(item)
    const turn = seen.get(said) ?? 0
    seen.set(said, turn + 1)
    return `${said}#${turn}`
  })
  return (
    <div className="views__ordered">
      <div className="shape__label">{label}</div>
      <DragDropProvider
        sensors={DRAG_SENSORS}
        onDragEnd={(event) => {
          const source = event.operation.source
          if (event.canceled || !isSortable(source) || source.sortable.index === source.sortable.initialIndex) return
          const next = [...items]
          const [moved] = next.splice(source.sortable.initialIndex, 1)
          next.splice(source.sortable.index, 0, moved!)
          onChange(next)
        }}
      >
        <ul className="shape__fields">
          {items.map((item, at) => (
            <OrderedRow key={keys[at]} id={keys[at]!} index={at} name={describe(item)} onRemove={() => onChange(items.filter((_, index) => index !== at))}>
              {detail?.(item, (next) => onChange(items.map((each, index) => (index === at ? next : each))))}
            </OrderedRow>
          ))}
        </ul>
      </DragDropProvider>
      {items.length === 0 && <p className="shape__hint">Nothing yet.</p>}
      {options.length > 0 && (
        <Menu label="+ Add" title={`Add to ${label.toLowerCase()}`} align="left" className="records__add">
          {(close) => (
            <>
              {options.map((option, at) => (
                <button
                  key={at}
                  type="button"
                  onClick={() => {
                    onChange([...items, option.item])
                    close()
                  }}
                >
                  {option.label}
                </button>
              ))}
            </>
          )}
        </Menu>
      )}
    </div>
  )
}

function OrderedRow({ id, index, name, onRemove, children }: { id: string; index: number; name: string; onRemove: () => void; children?: ReactNode }) {
  const { ref, handleRef, isDragSource } = useSortable({ id, index })
  return (
    <li ref={ref} className={isDragSource ? 'shape__item is-dragging' : 'shape__item'}>
      <div className="shape__field">
        <button type="button" className="checklist__grip" ref={handleRef} title="Drag to reorder" aria-label={`Drag ${name} to reorder`}>
          ⠿
        </button>
        <span className="views__item">{name}</span>
        {children}
        <span className="shape__tools">
          <button type="button" className="shape__tool is-danger" title={`Take ${name} off this page. Nothing stored is deleted.`} onClick={onRemove}>
            Remove
          </button>
        </span>
      </div>
    </li>
  )
}

/** A page's name and, under its ⋯, what can be done to the page as a whole. A page moved or copied to another view goes on opening what it opened. */
function PageHead({ doc, id, name, start, lens, onRename }: { doc: Y.Doc; id: string; name: string; start: boolean; lens: string; onRename: (name: string) => void }) {
  const [renaming, setRenaming] = useState(false)
  const [expanded, setExpanded] = useState<'move' | 'copy' | null>(null)
  const lenses = listLenses(doc)
  const shown = name || 'Untitled'
  const to = (kind: 'move' | 'copy', label: string, close: () => void) => {
    const targets = kind === 'move' ? lenses.filter((each) => each.id !== lens) : lenses
    return (
      <>
        <button type="button" aria-expanded={expanded === kind} disabled={targets.length === 0} title={targets.length === 0 ? 'There is no other view' : undefined} onClick={() => setExpanded(expanded === kind ? null : kind)}>
          {label} <span aria-hidden="true">{expanded === kind ? '▾' : '▸'}</span>
        </button>
        {expanded === kind &&
          targets.map((target) => (
            <button
              key={target.id}
              type="button"
              className="menu__nested"
              onClick={() => {
                if (kind === 'move') moveScreen(doc, id, target.id)
                else copyScreen(doc, id, target.id)
                close()
              }}
            >
              {target.name || 'Untitled'}
            </button>
          ))}
      </>
    )
  }
  return (
    <>
      {renaming ? (
        <RenameInput
          value={name}
          label="Page name"
          onDone={(next) => {
            setRenaming(false)
            if (next !== null) onRename(next)
          }}
        />
      ) : (
        <InlineText value={name} onChange={onRename} placeholder="Untitled" ariaLabel="Page name" />
      )}
      {start && <span className="shape__kind">The view opens here</span>}
      <Menu label="⋯" title={`${shown} actions`} align="left">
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
            {to('move', 'Move to', close)}
            {to('copy', 'Copy to', close)}
            <button
              type="button"
              disabled={start}
              title={start ? 'The view already opens here' : undefined}
              onClick={() => {
                setStart(doc, id)
                close()
              }}
            >
              Open the view here
            </button>
            <button
              type="button"
              className="is-danger"
              onClick={() => {
                if (window.confirm(`Delete the page “${shown}”? The records stay.`)) deleteScreen(doc, id)
                close()
              }}
            >
              Delete
            </button>
          </>
        )}
      </Menu>
    </>
  )
}

function TextCard({ doc, id, screen, start, lens }: { doc: Y.Doc; id: string; screen: TextScreen; start: boolean; lens: string }) {
  return (
    <section className="shape__level views__card is-lit">
      <ShapeMark at={screenKey(id)} />
      <h3 className="shape__field">
        <PageHead doc={doc} id={id} name={screen.name} start={start} lens={lens} onRename={(name) => setScreen(doc, id, { ...screen, name })} />
      </h3>
      <p className="shape__hint">{screen.plain ? 'One text without formatting, filling the page.' : 'One formatted text, filling the page.'}</p>
    </section>
  )
}

function ViewCard({ doc, id, screen, start, lens }: { doc: Y.Doc; id: string; screen: Exclude<Screen, TextScreen>; start: boolean; lens: string }) {
  // A page opens and holds pages of its own view.
  const every = listScreens(doc, lens)
  // A page made anew from a kind or a table stays in the view it was in.
  const save = (next: Screen) => setScreen(doc, id, screen.lens ? { ...next, lens: screen.lens } : next)
  const viewName = (other: string) => getScreen(doc, other)?.name || `${other} (missing)`
  const fields = screen.kind === 'tabs' ? [] : listFields(doc, screen.of, { includeHidden: true })
  const fieldName = (fieldId: string) => nameOf(fields.find((field) => field.id === fieldId) ?? getField(doc, fieldId))
  const fieldOptions = (taken: string[]) => fields.filter((field) => !field.hidden && !taken.includes(field.id)).map((field) => ({ label: nameOf(field), item: { field: field.id } }))
  const levels = [...(hasOwnRecords(doc) ? [null] : []), ...listTables(doc).map((table) => table.id)]
  // The settings a page can do without, said in a line: only those in use are listed.
  const summary =
    screen.kind === 'tabs' || screen.kind === 'record'
      ? []
      : [
          ...(screen.kind !== 'checklist' && screen.groupBy ? [screen.kind === 'list' ? `One row for each ${fieldName(screen.groupBy)}` : `Grouped by ${fieldName(screen.groupBy)}`] : []),
          ...(screen.kind === 'list' && screen.open ? [`A row opens ${viewName(screen.open)}`] : []),
          ...(screen.sort?.[0] ? [`Sorted by ${fieldName(screen.sort[0].field)}${screen.sort[0].descending ? ', highest first' : ''}`] : []),
          ...(screen.filters?.length ? [screen.filters.length === 1 ? '1 filter' : `${screen.filters.length} filters`] : []),
          ...(screen.kind === 'table' && screen.numbering ? ['Numbered'] : []),
          ...(screen.add ? ['Records can be added'] : []),
          ...(screen.kind === 'list' && screen.search ? ['Search box'] : []),
        ]

  return (
    <section className="shape__level views__card is-lit">
      <ShapeMark at={screenKey(id)} />
      <h3 className="shape__field">
        <PageHead doc={doc} id={id} name={screen.name} start={start} lens={lens} onRename={(name) => save({ ...screen, name })} />
      </h3>
      <div className="level">
        <label>
          Kind
          <select
            value={screen.kind}
            title={KIND_HINTS[screen.kind]}
            onChange={(event) => {
              const kind = KINDS.find((each) => each === event.target.value)
              if (kind && kind !== screen.kind) save(plain(doc, kind, screen.name, screen.kind === 'tabs' ? (levels[0] ?? null) : screen.of))
            }}
          >
            {KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {KIND_NAMES[kind]}
              </option>
            ))}
          </select>
        </label>
        {screen.kind !== 'tabs' && (
          <label>
            {screen.kind === 'record' ? 'A record of' : 'Records of'}
            <select value={screen.of ?? OWN} onChange={(event) => save(plain(doc, screen.kind, screen.name, event.target.value === OWN ? null : event.target.value))}>
              {!levels.includes(screen.of) && <option value={screen.of ?? OWN}>{levelName(doc, screen.of)}</option>}
              {levels.map((level) => (
                <option key={level ?? OWN} value={level ?? OWN}>
                  {levelName(doc, level)}
                </option>
              ))}
            </select>
          </label>
        )}
        {screen.kind === 'checklist' && (
          <label>
            Tick off with
            <select
              value={screen.tick ?? ''}
              onChange={(event) => {
                const { tick: _, ...rest } = screen
                save(event.target.value ? { ...rest, tick: event.target.value } : rest)
              }}
            >
              <option value="">Nothing</option>
              {fields
                .filter((field) => field.kind === 'checkbox')
                .map((field) => (
                  <option key={field.id} value={field.id}>
                    {nameOf(field)}
                  </option>
                ))}
            </select>
          </label>
        )}
      </div>
      {screen.kind !== 'tabs' && screen.kind !== 'record' && (
        <div className="views__props">
          Properties
          <Menu label={<Listed items={summary} after=" ▾" />} title={`Properties of ${screen.name || 'Untitled'}`} align="left" className="shape__props-menu">
            {() => (
              <div className="level shape__props-panel views__props-panel">
          {(screen.kind === 'list' || screen.kind === 'table') && (
            <label>
              {screen.kind === 'list' ? 'One row for each' : 'Group by'}
              <select
                value={screen.groupBy ?? ''}
                onChange={(event) => {
                  const { groupBy: _, ...rest } = screen
                  save(event.target.value ? { ...rest, groupBy: event.target.value } : rest)
                }}
              >
                <option value="">{screen.kind === 'list' ? 'Record' : 'Nothing'}</option>
                {fields
                  .filter((field) => GROUPABLE.includes(field.kind))
                  .map((field) => (
                    <option key={field.id} value={field.id}>
                      {nameOf(field)}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {screen.kind === 'list' && (
            <label>
              A row opens
              <select
                value={screen.open ?? ''}
                onChange={(event) => {
                  const { open: _, ...rest } = screen
                  save(event.target.value ? { ...rest, open: event.target.value } : rest)
                }}
              >
                <option value="">Nothing</option>
                {screen.open && !every.some((each) => each.id === screen.open) && <option value={screen.open}>{viewName(screen.open)}</option>}
                {every
                  // A row for a record opens that record; a row for a group opens those records.
                  .filter((each) => each.id !== id && each.screen.kind !== 'tabs' && each.screen.kind !== 'text' && each.screen.of === screen.of && (each.screen.kind === 'record') === !screen.groupBy)
                  .map((each) => (
                    <option key={each.id} value={each.id}>
                      {each.screen.name || each.id}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {(
            <label>
              Always sorted by
              <span className="views__sort">
                <select
                  value={screen.sort?.[0]?.field ?? ''}
                  onChange={(event) => {
                    const { sort: _, ...rest } = screen
                    save(event.target.value ? { ...rest, sort: [{ field: event.target.value, descending: screen.sort?.[0]?.descending ?? false }] } : rest)
                  }}
                >
                  <option value="">The order set by hand</option>
                  {fields
                    .filter((field) => SORTABLE.includes(field.kind))
                    .map((field) => (
                      <option key={field.id} value={field.id}>
                        {nameOf(field)}
                      </option>
                    ))}
                </select>
                {screen.sort?.[0] && (
                  <select aria-label="Direction" value={screen.sort[0].descending ? 'down' : 'up'} onChange={(event) => save({ ...screen, sort: [{ field: screen.sort![0]!.field, descending: event.target.value === 'down' }] })}>
                    <option value="up">A to Z, lowest first</option>
                    <option value="down">Z to A, highest first</option>
                  </select>
                )}
              </span>
            </label>
          )}
          {(
            <label className="shape__check">
              <input
                type="checkbox"
                checked={screen.add === true}
                onChange={(event) => {
                  const { add: _, ...rest } = screen
                  save(event.target.checked ? { ...rest, add: true } : rest)
                }}
              />
              Records can be added here
            </label>
          )}
          {screen.kind === 'list' && (
            <label className="shape__check">
              <input
                type="checkbox"
                checked={screen.search === true}
                onChange={(event) => {
                  const { search: _, ...rest } = screen
                  save(event.target.checked ? { ...rest, search: true } : rest)
                }}
              />
              Search box above the rows
            </label>
          )}
          {screen.kind === 'table' && (
            <NumberingForm
              value={screen.numbering}
              onChange={(numbering) => {
                const { numbering: _, ...rest } = screen
                save(numbering ? { ...rest, numbering } : rest)
              }}
            />
          )}
          {(
            <Ordered<Filter>
              label="Only records where"
              items={screen.filters ?? []}
              describe={(filter) => fieldName(filter.field)}
              detail={(filter, replace) => {
                const field = fields.find((each) => each.id === filter.field)
                if (!field) return null
                return (
                  <span className="views__rule">
                    <select aria-label="Test" value={filter.test} onChange={(event) => replace(blank(field, event.target.value as Test, doc))}>
                      {(TESTS[field.kind] ?? []).map(([test, label]) => (
                        <option key={test} value={test}>
                          {label}
                        </option>
                      ))}
                    </select>
                    {'value' in filter && <FilterValue doc={doc} field={field} filter={filter} readOnly={false} onChange={replace} />}
                  </span>
                )
              }}
              options={fields.filter((field) => FILTERABLE.includes(field.kind) && TESTS[field.kind]).map((field) => ({ label: nameOf(field), item: blank(field, TESTS[field.kind]![0]![0], doc) }))}
              onChange={(filters) => {
                const { filters: _, ...rest } = screen
                save(filters.length > 0 ? { ...rest, filters } : rest)
              }}
            />
          )}
              </div>
            )}
          </Menu>
        </div>
      )}

      {screen.kind === 'table' && (
        <Ordered
          label="Columns"
          items={screen.columns}
          describe={fieldName}
          detail={(column) => {
            const field = fields.find((each) => each.id === column)
            if (!field) return null
            // Anything can be counted; the rest is worked out from numbers.
            const kinds = AGGREGATES.filter((kind) => kind === 'count' || NUMERIC.includes(field.kind))
            const others = (screen.aggregates ?? []).filter((each) => each.field !== column)
            const on = (screen.aggregates ?? []).filter((each) => each.field === column).map((each) => each.kind)
            return (
              <Menu label={<Listed items={kinds.filter((kind) => on.includes(kind)).map((kind) => AGGREGATE_LABELS[kind])} after=" ▾" />} title={`Properties of ${nameOf(field)} on this page`} align="right" className="shape__props-menu">
                {() => (
                  <div className="level shape__props-panel">
                    <div className="shape__label">Under each group and under the table, show its</div>
                    {kinds.map((kind) => (
                      <label key={kind} className="shape__check">
                        <input
                          type="checkbox"
                          checked={on.includes(kind)}
                          onChange={(event) => {
                            const { aggregates: _, ...rest } = screen
                            const aggregates = [...others, ...kinds.filter((each) => (each === kind ? event.target.checked : on.includes(each))).map((each) => ({ field: column, kind: each }))]
                            save(aggregates.length > 0 ? { ...rest, aggregates } : rest)
                          }}
                        />
                        <span>
                          {AGGREGATE_LABELS[kind]}
                          <small>{AGGREGATE_HINTS[kind]}</small>
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </Menu>
            )
          }}
          options={fieldOptions(screen.columns).map((option) => ({ label: option.label, item: option.item.field }))}
          onChange={(columns) => {
            // A column taken off takes what was worked out from it with it.
            const { aggregates: _, ...rest } = screen
            const aggregates = (screen.aggregates ?? []).filter((each) => columns.includes(each.field))
            save({ ...rest, columns, ...(aggregates.length > 0 ? { aggregates } : {}) })
          }}
        />
      )}
      {screen.kind === 'checklist' && (
        <Ordered
          label="Each row shows"
          items={screen.row}
          describe={(item) => fieldName(item.field)}
          options={fieldOptions(screen.row.map((item) => item.field))}
          onChange={(row) => save({ ...screen, row })}
        />
      )}
      {screen.kind === 'list' && (
        <Ordered<RowItem>
          label="Each row shows"
          items={screen.row}
          describe={(item) => fieldName('collect' in item ? item.collect : item.field)}
          detail={(item, replace) => {
            // Gathering is something a row for a group does: a row for one record has one value to show.
            if (!screen.groupBy) return null
            const id = 'collect' in item ? item.collect : item.field
            const only = 'collect' in item ? (Object.entries(item.where ?? {}).find(([, value]) => value === true)?.[0] ?? '') : ''
            const said = !('collect' in item) ? 'None' : only ? `Every one in the group where ${fieldName(only)} is ticked` : 'Every one in the group'
            return (
              <Menu label={`${said} ▾`} title={`Properties of ${fieldName(id)} on this page`} align="right" className="shape__props-menu">
                {() => (
                  <div className="level shape__props-panel">
                    <label className="shape__check">
                      <input type="checkbox" checked={'collect' in item} onChange={(event) => replace(event.target.checked ? { collect: id } : { field: id })} />
                      <span>
                        Gather from the group
                        <small>Show this field of every record in the row's group.</small>
                      </span>
                    </label>
                    {'collect' in item && (
                      <label>
                        Only from records where
                        <select value={only} onChange={(event) => replace(event.target.value ? { collect: item.collect, where: { [event.target.value]: true } } : { collect: item.collect })}>
                          <option value="">(all of them)</option>
                          {fields
                            .filter((field) => field.kind === 'checkbox')
                            .map((field) => (
                              <option key={field.id} value={field.id}>
                                {nameOf(field)} is ticked
                              </option>
                            ))}
                        </select>
                      </label>
                    )}
                  </div>
                )}
              </Menu>
            )
          }}
          options={fieldOptions(screen.row.map((item) => ('field' in item ? item.field : item.collect)))}
          onChange={(row) => save({ ...screen, row })}
        />
      )}
      {screen.kind === 'record' && (
        <Ordered<ShowItem>
          label="Shows"
          items={screen.show}
          describe={(item) => {
            if ('field' in item) return fieldName(item.field)
            const through = Object.keys(item.where ?? {}).map((field) => nameOf(getField(doc, field)))
            return through.length > 0 ? `Page: ${viewName(item.view)}, where ${through.join(' and ')} is this record` : `Page: ${viewName(item.view)}`
          }}
          options={[
            ...fieldOptions(screen.show.flatMap((item) => ('field' in item ? [item.field] : []))),
            // Another view belongs on a record when its records can point at this one.
            ...every.flatMap((each) =>
              each.screen.kind === 'tabs' || each.screen.kind === 'record' || each.screen.kind === 'text'
                ? []
                : listFields(doc, each.screen.of)
                    .filter((field) => field.kind === 'reference' && field.target?.level === screen.of)
                    .map((field) => ({ label: `Page: ${each.screen.name || each.id}, where ${nameOf(field)} is this record`, item: { view: each.id, where: { [field.id]: THIS_RECORD } } as ShowItem })),
            ),
          ]}
          onChange={(show) => save({ ...screen, show })}
        />
      )}
      {screen.kind === 'tabs' && (
        <Ordered
          label="Tabs"
          items={screen.views}
          describe={viewName}
          options={every.filter((each) => each.id !== id && each.screen.kind !== 'record' && !screen.views.includes(each.id)).map((each) => ({ label: each.screen.name || each.id, item: each.id }))}
          onChange={(views) => save({ ...screen, views })}
        />
      )}
      <details className="views__stored">
        <summary>As stored</summary>
        <pre>{JSON.stringify({ id, ...screen }, null, 2)}</pre>
      </details>
    </section>
  )
}

/**
 * Everything one of the document's views shows, one entry for each page. Nothing is nested:
 * a page that opens or holds another names it, and the other has its own entry.
 */
export function ViewsEditor({ doc, lens }: { doc: Y.Doc; lens: Lens }) {
  const screens = listScreens(doc, lens.id)
  const first = hasOwnRecords(doc) ? null : (listTables(doc)[0]?.id ?? null)
  const version = useVersion()
  // A page the changeset took out of this view, whether it deleted it or the view it was in.
  const removed = version ? listScreens(version.before, lens.id).filter((each) => getScreen(doc, each.id) === null) : []
  return (
    <>
      <p className="shape__hint">
        Each page is one thing this view shows, and shows only the fields listed on it. A page that opens or holds another names it, and that one has its own entry here.
      </p>
      {screens.map(({ id, screen }) => (
        screen.kind === 'text' ? <TextCard key={id} doc={doc} id={id} screen={screen} start={id === lens.start} lens={lens.id} /> : <ViewCard key={id} doc={doc} id={id} screen={screen} start={id === lens.start} lens={lens.id} />
      ))}
      {removed.map(({ id, screen }) => (
        <section key={id} className="shape__level views__card is-lit is-gone">
          <ShapeMark at={screenKey(id)} gone note="removed" />
          <h3>{screen.name || 'Untitled'}</h3>
        </section>
      ))}
      <Menu label="+ Page" title="Add a page to this view" align="left" className="records__add">
        {(close) => (
          <>
            {KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                title={KIND_HINTS[kind]}
                onClick={() => {
                  setScreen(doc, `view-${Math.random().toString(36).slice(2, 8)}`, { ...plain(doc, kind, `New ${KIND_NAMES[kind].toLowerCase()}`, first), ...(lens.stored ? { lens: lens.id } : {}) })
                  close()
                }}
              >
                {KIND_NAMES[kind]}
              </button>
            ))}
          </>
        )}
      </Menu>
    </>
  )
}
