import type { ReactNode } from 'react'
import type * as Y from 'yjs'
import { deleteView, getField, listFields, listTables, listViews, renameView, type Field } from '../collab/records'
import { deleteScreen, getScreen, hasOwnRecords, listScreens, setScreen, setStart, type Lens } from '../collab/screens'
import { SCREEN_KINDS, THIS_RECORD, type RowItem, type Screen, type ScreenKind as AnyKind, type ShowItem, type TextScreen } from '../lib/screen'
import { NumberingForm } from './NumberingForm'
import { InlineText, Menu } from './ui'
import { screenKey, viewKey } from '../collab/shape-diff'
import { useVersion } from '../collab/version'
import { ShapeMark } from './RecordsView'
import { GROUPABLE } from './ViewBar'

// A text is a document's whole body, set by its starting shape, so it is not among the kinds a view is made as or changed to.
type ScreenKind = Exclude<AnyKind, 'text'>
const KINDS = SCREEN_KINDS.filter((kind): kind is ScreenKind => kind !== 'text')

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

/** Things in an order that matters: each can move up, move down or go, and more are added from a menu. */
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
  const swap = (from: number, to: number) => {
    const next = [...items]
    ;[next[from], next[to]] = [next[to]!, next[from]!]
    onChange(next)
  }
  return (
    <div className="views__ordered">
      <div className="shape__label">{label}</div>
      <ul className="shape__fields">
        {items.map((item, at) => (
          <li key={at} className="shape__item">
            <div className="shape__field">
              <span className="views__item">{describe(item)}</span>
              {detail?.(item, (next) => onChange(items.map((each, index) => (index === at ? next : each))))}
              <span className="shape__tools">
                <button type="button" className="shape__tool" title="Move up" disabled={at === 0} onClick={() => swap(at, at - 1)}>
                  ↑
                </button>
                <button type="button" className="shape__tool" title="Move down" disabled={at === items.length - 1} onClick={() => swap(at, at + 1)}>
                  ↓
                </button>
                <button type="button" className="shape__tool" title="Take off" onClick={() => onChange(items.filter((_, index) => index !== at))}>
                  ✕
                </button>
              </span>
            </div>
          </li>
        ))}
      </ul>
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

function TextCard({ doc, id, screen, start }: { doc: Y.Doc; id: string; screen: TextScreen; start: boolean }) {
  return (
    <section className="shape__level views__card is-lit">
      <ShapeMark at={screenKey(id)} />
      <h3 className="shape__field">
        <InlineText value={screen.name} onChange={(name) => setScreen(doc, id, { ...screen, name })} placeholder="Untitled" ariaLabel="Page name" />
        {start ? (
          <span className="shape__kind">The view opens here</span>
        ) : (
          <button type="button" className="shape__tool" onClick={() => setStart(doc, id)}>
            Open the view here
          </button>
        )}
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

  return (
    <section className="shape__level views__card is-lit">
      <ShapeMark at={screenKey(id)} />
      <h3 className="shape__field">
        <InlineText value={screen.name} onChange={(name) => save({ ...screen, name })} placeholder="Untitled" ariaLabel="Page name" />
        {start ? (
          <span className="shape__kind">The view opens here</span>
        ) : (
          <button type="button" className="shape__tool" onClick={() => setStart(doc, id)}>
            Open the view here
          </button>
        )}
        <button
          type="button"
          className="shape__tool is-danger"
          onClick={() => {
            if (window.confirm(`Delete the page “${screen.name || 'Untitled'}”? The records stay.`)) deleteScreen(doc, id)
          }}
        >
          Delete
        </button>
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
        {screen.kind !== 'tabs' && screen.kind !== 'record' && (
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
        {screen.kind !== 'tabs' && screen.kind !== 'record' && (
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
      </div>

      {screen.kind === 'table' && (
        <NumberingForm
          value={screen.numbering}
          onChange={(numbering) => {
            const { numbering: _, ...rest } = screen
            save(numbering ? { ...rest, numbering } : rest)
          }}
        />
      )}
      {screen.kind === 'table' && (
        <Ordered
          label="Columns"
          items={screen.columns}
          describe={fieldName}
          options={fieldOptions(screen.columns).map((option) => ({ label: option.label, item: option.item.field }))}
          onChange={(columns) => save({ ...screen, columns })}
        />
      )}
      {screen.kind === 'checklist' && (
        <Ordered
          label="On each row"
          items={screen.row}
          describe={(item) => fieldName(item.field)}
          options={fieldOptions(screen.row.map((item) => item.field))}
          onChange={(row) => save({ ...screen, row })}
        />
      )}
      {screen.kind === 'list' && (
        <Ordered<RowItem>
          label="On each row"
          items={screen.row}
          describe={(item) => ('collect' in item ? `Every ${fieldName(item.collect)} in the group` : fieldName(item.field))}
          detail={(item, replace) => {
            if (!('collect' in item)) return null
            const only = Object.entries(item.where ?? {}).find(([, value]) => value === true)?.[0] ?? ''
            return (
              <label className="views__only">
                only where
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
            )
          }}
          options={[
            ...fieldOptions(screen.row.flatMap((item) => ('field' in item ? [item.field] : []))),
            ...(screen.groupBy ? fields.filter((field) => !field.hidden && field.id !== screen.groupBy).map((field) => ({ label: `Every ${nameOf(field)} in the group`, item: { collect: field.id } as RowItem })) : []),
          ]}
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
  const saved = listViews(doc)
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
        screen.kind === 'text' ? <TextCard key={id} doc={doc} id={id} screen={screen} start={id === lens.start} /> : <ViewCard key={id} doc={doc} id={id} screen={screen} start={id === lens.start} lens={lens.id} />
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
      {saved.length > 0 && (
        <section className="shape__level">
          <h3>Saved table views</h3>
          <p className="shape__hint">A table's saved filters, sorting and grouping are edited from the bar above the table.</p>
          <ul className="shape__fields">
            {saved.map((view) => (
              <li key={view.id} className="shape__field is-lit">
                <ShapeMark at={viewKey(view.id)} />
                <InlineText value={view.name} onChange={(name) => renameView(doc, view.id, name)} placeholder="Untitled" ariaLabel="Saved view name" />
                <button
                  type="button"
                  className="shape__tool is-danger"
                  onClick={() => {
                    if (window.confirm(`Delete “${view.name || 'Untitled'}”? The records stay.`)) deleteView(doc, view.id)
                  }}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
