import { useMemo, useState, type ReactNode } from 'react'
import type * as Y from 'yjs'
import {
  blockText,
  blocksIn,
  countInside,
  fitsIn,
  handedIn,
  holdersFor,
  listBlocks,
  many,
  offers,
  openingBlocks,
  openingName,
  outlineBlocks,
  opensTargets,
  recordBlockOf,
  rewiring,
  throughFields,
  type Block,
  type BlockKind,
  type BlockProps,
  type Offer,
} from '../collab/blocks'
import { channelOf } from '../collab/channel'
import type { DocHandle } from '../collab/docs'
import { OperationError } from '../collab/operations'
import { blockKey } from '../collab/shape-diff'
import { useVersion } from '../collab/version'
import { SchemaError, getField, listChoices, listFields, listTables, nests, type Field } from '../collab/records'
import { HOLDERS, UPCOMING_DAYS } from '../lib/block'
import { summarisePage } from '../lib/properties'
import { AGGREGATES, type Aggregate, type Filter, type Sort } from '../lib/view'
import { CodedSource, CodedWiring } from './CodedSetup'
import { FILTERABLE, FilterValue, GROUPABLE, NUMERIC, TESTS, blank, type Test } from './Filters'
import { NumberingForm } from './NumberingForm'
import { Ordered } from './Ordered'
import { AGGREGATE_LABELS, ShapeMark } from './RecordsView'
import { RichTextEditor } from './RichTextEditor'
import { Expandable, InlineText, Menu } from './ui'
import { CodeNotice, LackingNotice, NewerNotice, PlaceAsked, SaveActions, SavedOffers } from './SavedBlocks'

export const KIND_NAMES: Record<BlockKind, string> = { table: 'Table', list: 'List', upcoming: 'Upcoming', record: 'Record', field: 'Field', text: 'Text', stack: 'Stack', tabs: 'Tabs', columns: 'Columns', code: 'Coded' }

const KIND_HINTS: Record<BlockKind, string> = {
  table: 'Records as rows of cells, edited in place',
  list: 'A line for each record, or for each group of them',
  upcoming: 'What is coming for a table’s records by a schedule field, soonest first',
  record: 'One record, laid out by the blocks inside it',
  field: 'One field of the record it is handed',
  text: 'Words of its own',
  stack: 'Blocks one under another',
  tabs: 'Blocks one at a time, as tabs',
  columns: 'Blocks side by side, each as wide as the others',
  code: 'Markup and a script of its own, run apart from the app and handed only the tables it is wired to',
}

// How far ahead an upcoming block can be set to look, in days.
const AHEAD = [7, 14, 30, 60, 90, 180, 365]

// Kinds whose values have an order to sort by.
const SORTABLE = ['text', 'number', 'checkbox', 'date', 'choice', 'link']

const nameOf = (field: Field | undefined | null) => field?.name || 'Untitled'
const tableName = (doc: Y.Doc, id: string) => listTables(doc).find((each) => each.id === id)?.name || 'Untitled'

/** What a block is called in this list: its name, and without one what it is and what it is wired to. */
export function called(doc: Y.Doc, block: Block): string {
  if (block.name !== '') return block.name
  if (block.kind === 'field') return nameOf(getField(doc, block.field))
  return 'of' in block ? `${KIND_NAMES[block.kind]} of ${tableName(doc, block.of)}` : KIND_NAMES[block.kind]
}

// A change the rules refuse is said to whoever tried it, and nothing is changed.
function attempt(change: () => void): void {
  try {
    change()
  } catch (err) {
    if (err instanceof OperationError) window.alert(`That cannot be done: ${err.reason}.`)
    else if (err instanceof SchemaError) window.alert(`That cannot be done: ${err.message}.`)
    else throw err
  }
}

function describeFilter(doc: Y.Doc, field: Field | undefined, filter: Filter): string {
  const test = (field && TESTS[field.kind]?.find(([each]) => each === filter.test)?.[1]) ?? filter.test
  if (!('value' in filter)) return `${nameOf(field)} ${test}`
  const value = filter.test === 'is' || filter.test === 'isNot' ? (field ? listChoices(doc, field.id).find((choice) => choice.id === filter.value)?.name || 'Untitled' : String(filter.value)) : String(filter.value)
  return `${nameOf(field)} ${test} ${value}`
}

/** The tables whose records the blocks inside a block show, at every depth. */
function tablesInside(doc: Y.Doc, id: string): string[] {
  return blocksIn(doc, id).flatMap((each) => (many(each) ? [each.of] : HOLDERS.includes(each.kind) ? tablesInside(doc, each.id) : []))
}

/** The menu that adds a block where it is: only the kinds that fit there, and under each what it could be wired to. */
export function AddBlock({ doc, holder }: { doc: Y.Doc; holder: string | null }) {
  const [expanded, setExpanded] = useState<BlockKind | null>(null)
  const [asking, setAsking] = useState<Parameters<typeof PlaceAsked>[0]['asking']>(null)
  const data = useMemo(() => channelOf(doc), [doc])
  const offered = offers(doc, holder)
  const kinds = [...new Set(offered.map((offer) => offer.kind))]
  const add = (offer: Offer, close: () => void) => {
    attempt(() => data.change([{ op: 'add_block', block: offer.block, in: holder }]))
    setExpanded(null)
    close()
  }
  return (
    <>
      <Menu label="+ Block" title={holder === null ? 'Add a block at the top of the document' : 'Add a block inside this one'} align="left" className="records__add">
        {(close) => (
          <>
            {kinds.map((kind) => {
              const of = offered.filter((offer) => offer.kind === kind)
              if (of.length === 1 && of[0]!.label === '') {
                return (
                  <button key={kind} type="button" title={KIND_HINTS[kind]} onClick={() => add(of[0]!, close)}>
                    {KIND_NAMES[kind]}
                  </button>
                )
              }
              return (
                <span key={kind} className="menu__group">
                  <button type="button" title={KIND_HINTS[kind]} aria-expanded={expanded === kind} onClick={() => setExpanded(expanded === kind ? null : kind)}>
                    {KIND_NAMES[kind]} <span aria-hidden="true">{expanded === kind ? '▾' : '▸'}</span>
                  </button>
                  {expanded === kind &&
                    of.map((offer, at) => (
                      <button key={at} type="button" className="menu__nested" onClick={() => add(offer, close)}>
                        {offer.label}
                      </button>
                    ))}
                </span>
              )
            })}
            <SavedOffers doc={doc} holder={holder} close={close} onAsk={setAsking} />
          </>
        )}
      </Menu>
      <PlaceAsked doc={doc} holder={holder} asking={asking} onDone={() => setAsking(null)} />
    </>
  )
}

/** A block's name and kind, where it stands in the document, and under its ⋯ what can be done to it as a whole. */
function BlockHead({ doc, block, index, count, standing }: { doc: Y.Doc; block: Block; index: number; count: number; standing: string | null }) {
  const [moving, setMoving] = useState(false)
  const data = useMemo(() => channelOf(doc), [doc])
  const { id: _id, in: _in, order: _order, ...props } = block
  const into = holdersFor(doc, block.id)
  const shown = called(doc, block)
  const inside = countInside(doc, block.id)
  const version = useVersion()
  return (
    <h3 className="shape__field is-lit">
      <ShapeMark at={blockKey(block.id)} note={version && !listBlocks(version.before).some((each) => each.id === block.id) ? 'added' : 'changed'} />
      <InlineText value={block.name} onChange={(name) => attempt(() => data.change([{ op: 'change_block', block: block.id, set: { name } }]))} placeholder={shown} ariaLabel="Block name" />
      <span className="shape__kind" title={KIND_HINTS[block.kind]}>
        {KIND_NAMES[block.kind]}
      </span>
      {standing && <span className="shape__kind">{standing}</span>}
      <Menu label="⋯" title={`${shown} actions`} align="left">
        {(close) => {
          const act = (label: string, run: () => void, more: { disabled?: boolean; danger?: boolean; nested?: boolean } = {}) => (
            <button
              type="button"
              className={[more.danger ? 'is-danger' : '', more.nested ? 'menu__nested' : ''].join(' ').trim()}
              disabled={more.disabled}
              onClick={() => {
                attempt(run)
                setMoving(false)
                close()
              }}
            >
              {label}
            </button>
          )
          return (
            <>
              {act('Move up', () => data.change([{ op: 'move_block', block: block.id, index: index - 1 }]), { disabled: index === 0 })}
              {act('Move down', () => data.change([{ op: 'move_block', block: block.id, index: index + 1 }]), { disabled: index === count - 1 })}
              <button type="button" aria-expanded={moving} disabled={into.length === 0 && (block.in === null || !fitsIn(doc, props as BlockProps, null))} onClick={() => setMoving(!moving)}>
                Move into <span aria-hidden="true">{moving ? '▾' : '▸'}</span>
              </button>
              {moving && block.in !== null && fitsIn(doc, props as BlockProps, null) && act('The top of the document', () => data.change([{ op: 'move_block', block: block.id, in: null }]), { nested: true })}
              {moving && into.map((holder) => <span key={holder.id} className="menu__group">{act(called(doc, holder), () => data.change([{ op: 'move_block', block: block.id, in: holder.id }]), { nested: true })}</span>)}
              <SaveActions doc={doc} block={block} shown={shown} index={index} close={close} />
              {act(
                'Delete',
                () => {
                  const more = inside === 0 ? '' : inside === 1 ? ' and the block inside it' : ` and the ${inside} blocks inside it`
                  if (window.confirm(`Delete the block “${shown}”${more}? The records stay.`)) data.change([{ op: 'delete_block', block: block.id }])
                },
                { danger: true },
              )}
            </>
          )
        }}
      </Menu>
    </h3>
  )
}

/**
 * How a block narrows, orders and gathers records, closed to a summary and
 * opened in place to change. A block that holds others says it for every table
 * and list inside it, before each says its own. An upcoming block is in date
 * order and only narrows.
 */
function BlockProperties({ doc, block, set }: { doc: Y.Doc; block: Exclude<Block, { kind: 'field' | 'text' | 'code' }>; set: (patch: Record<string, unknown>) => void }) {
  const over = block.kind === 'table' || block.kind === 'list' ? block : null
  const rows = many(block) ? block : null
  const fields = rows ? listFields(doc, rows.of, { includeHidden: true }) : [...new Set(block.kind === 'record' ? [block.of, ...tablesInside(doc, block.id)] : tablesInside(doc, block.id))].flatMap((table) => listFields(doc, table, { includeHidden: true }))
  const fieldOf = (id: string) => fields.find((field) => field.id === id)
  const groups = block.kind === 'upcoming' ? [] : (block.groupBy ?? [])
  const sorts = block.kind === 'upcoming' ? [] : (block.sort ?? [])
  const filters = block.filters ?? []
  const targets = rows ? opensTargets(doc, block.id) : []
  const blockName = (id: string) => {
    const found = listBlocks(doc).find((each) => each.id === id)
    return found ? called(doc, found) : `${id} (missing)`
  }
  const nesting = fields.filter(nests)
  const groupable = (field: Field) => GROUPABLE.includes(field.kind) && !field.several && !groups.includes(field.id)
  const sortable = (field: Field) => SORTABLE.includes(field.kind) && !sorts.some((sort) => sort.field === field.id)
  const filterable = (field: Field) => FILTERABLE.includes(field.kind) && TESTS[field.kind] !== undefined
  const flag = (key: 'readOnly' | 'search', label: string, hint: string) => (
    <label className="shape__check">
      <input type="checkbox" checked={(key === 'readOnly' ? rows?.readOnly : over?.search) === true} onChange={(event) => set({ [key]: event.target.checked ? true : undefined })} />
      <span>
        {label}
        <small>{hint}</small>
      </span>
    </label>
  )
  const fieldSelect = (value: string, allowed: (field: Field) => boolean, onPick: (fieldId: string) => void, label: string) => (
    <select aria-label={label} value={value} onChange={(event) => onPick(event.target.value)}>
      {!fields.some((field) => field.id === value) && <option value={value}>{nameOf(getField(doc, value))}</option>}
      {fields
        .filter((field) => field.id === value || allowed(field))
        .map((field) => (
          <option key={field.id} value={field.id}>
            {nameOf(field)}
          </option>
        ))}
    </select>
  )
  const summary = summarisePage({
    readOnly: rows?.readOnly === true,
    search: over?.search === true,
    groups: groups.map((id) => nameOf(fieldOf(id))),
    emptyGroups: block.kind === 'list' && block.emptyGroups === true,
    sorts: sorts.map((sort) => `${nameOf(fieldOf(sort.field))}${sort.descending ? ', Z to A' : ''}`),
    filters: filters.map((filter) => describeFilter(doc, fieldOf(filter.field), filter)),
    opens: rows?.opens ? blockName(rows.opens) : null,
    nestBy: over?.nestBy ? nameOf(fieldOf(over.nestBy) ?? getField(doc, over.nestBy)) : undefined,
    numbered: block.kind === 'list' && block.numbering !== undefined,
    children: block.kind === 'table' && block.nestBy ? block.children : undefined,
  })
  return (
    <div className="views__props">
      <div className="shape__label">Properties</div>
      <Expandable summary={summary} of={called(doc, block)}>
        {() => (
          <div className="level shape__props-panel views__props-panel">
            {!rows && <p className="shape__hint">These reach every table and list inside this block. Each can add its own, which apply within these.</p>}
            {rows && flag('readOnly', 'Read only', over ? 'Nothing in this block can be changed, and no record added.' : 'Nothing can be marked done from this block.')}
            {over && flag('search', 'Search box', 'A box above the records narrows them to what is typed.')}
            {block.kind !== 'upcoming' && (
              <Ordered<string>
                bare
                label="Group by"
                items={groups}
                describe={(id) => nameOf(fieldOf(id))}
                detail={(id, replace) => fieldSelect(id, groupable, replace, 'Field to group by')}
                options={fields.filter(groupable).map((field) => ({ label: nameOf(field), item: field.id }))}
                onChange={(next) => {
                  // What a row opens depends on whether a row stands for a record or for a group of them.
                  const turned = block.kind === 'list' && (next.length === 0) !== (groups.length === 0) ? { opens: undefined } : {}
                  set({ groupBy: next.length > 0 ? next : undefined, ...turned, ...(next.length === 0 && block.kind === 'list' ? { emptyGroups: undefined } : {}) })
                }}
              />
            )}
            {block.kind === 'list' && groups.length > 0 && (
              <label className="shape__check">
                <input type="checkbox" checked={block.emptyGroups === true} onChange={(event) => set({ emptyGroups: event.target.checked ? true : undefined })} />
                <span>
                  Show groups with nothing to show
                  <small>A group keeps its line when the filters leave none of its records. The filters then decide what each line shows.</small>
                </span>
              </label>
            )}
            {block.kind !== 'upcoming' && (
              <Ordered<Sort>
                bare
                label="Sort by"
                items={sorts}
                describe={(sort) => nameOf(fieldOf(sort.field))}
                detail={(sort, replace) => (
                  <span className="views__rule">
                    {fieldSelect(sort.field, sortable, (field) => replace({ ...sort, field }), 'Field to sort by')}
                    <select aria-label="Order" value={sort.descending ? 'down' : 'up'} onChange={(event) => replace({ ...sort, descending: event.target.value === 'down' })}>
                      <option value="up">A to Z, lowest first</option>
                      <option value="down">Z to A, highest first</option>
                    </select>
                  </span>
                )}
                options={fields.filter(sortable).map((field) => ({ label: nameOf(field), item: { field: field.id, descending: false } }))}
                onChange={(next) => set({ sort: next.length > 0 ? next : undefined })}
              />
            )}
            <Ordered<Filter>
              bare
              label="Filter where"
              items={filters}
              describe={(filter) => nameOf(fieldOf(filter.field))}
              detail={(filter, replace) => {
                const field = fieldOf(filter.field)
                if (!field) return null
                return (
                  <span className="views__rule">
                    {fieldSelect(filter.field, filterable, (next) => replace(blank(fieldOf(next)!, TESTS[fieldOf(next)!.kind]![0]![0], doc)), 'Field to test')}
                    <select aria-label="Condition" value={filter.test} onChange={(event) => replace(blank(field, event.target.value as Test, doc))}>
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
              options={fields.filter(filterable).map((field) => ({ label: nameOf(field), item: blank(field, TESTS[field.kind]![0]![0], doc) }))}
              onChange={(next) => set({ filters: next.length > 0 ? next : undefined })}
            />
            {rows && (
              <div className="views__ordered">
                <div className="shape__label">Row opens</div>
                <div className="shape__field">
                  <select aria-label="Block a row opens" value={rows.opens ?? ''} onChange={(event) => set({ opens: event.target.value || undefined })}>
                    <option value="">Nothing</option>
                    {rows.opens && !targets.some((each) => each.id === rows.opens) && <option value={rows.opens}>{blockName(rows.opens)}</option>}
                    {targets.map((each) => (
                      <option key={each.id} value={each.id}>
                        {called(doc, each)}
                      </option>
                    ))}
                  </select>
                </div>
                {targets.length === 0 && (
                  <p className="shape__hint">
                    {groups.length > 0 && block.kind === 'list'
                      ? 'A line for a group opens a table or list of the same table at the top of the document. There is none yet.'
                      : 'A row opens a record block of the same table at the top of the document. There is none yet.'}
                  </p>
                )}
              </div>
            )}
            {over && (
              <div className="views__ordered">
                <div className="shape__label">Nest by</div>
                <div className="shape__field">
                  <select aria-label="Field to nest by" value={over.nestBy ?? ''} onChange={(event) => set({ nestBy: event.target.value || undefined })}>
                    <option value="">Nothing</option>
                    {over.nestBy && !nesting.some((field) => field.id === over.nestBy) && <option value={over.nestBy}>{nameOf(getField(doc, over.nestBy))}</option>}
                    {nesting.map((field) => (
                      <option key={field.id} value={field.id}>
                        {nameOf(field)}
                      </option>
                    ))}
                  </select>
                </div>
                {nesting.length === 0 && <p className="shape__hint">Records nest by a reference field that points at their own table and holds one record. This table has none yet.</p>}
              </div>
            )}
            {block.kind === 'table' && block.nestBy && (
              <div className="views__ordered">
                <div className="shape__label">Children column</div>
                <div className="shape__field">
                  <InlineText value={block.children ?? ''} onChange={(children) => set({ children: children.trim() === '' ? undefined : children.trim() })} placeholder="None" ariaLabel="Children column" />
                </div>
                <p className="shape__hint">A table shows one level at a time, and each row has a button that shows the records under it. Named, this column takes the button's place and counts them.</p>
              </div>
            )}
            {block.kind === 'list' && (
              <div className="views__ordered">
                <div className="shape__label">Numbering</div>
                <NumberingForm value={block.numbering} onChange={(numbering) => set({ numbering })} />
              </div>
            )}
          </div>
        )}
      </Expandable>
    </div>
  )
}

/** One block: what it is wired to, how it is set up, and the blocks inside it, each a card of its own within this one. */
function BlockCard({ doc, handle, block, index, count, standing, alone = false }: { doc: Y.Doc; handle?: DocHandle; block: Block; index: number; count: number; standing: string | null; /** Without the blocks inside it, which are set up where they stand. */ alone?: boolean }) {
  const data = useMemo(() => channelOf(doc), [doc])
  // Leaving a key out where it is cleared: a property given as null is removed from what is stored.
  const set = (patch: Record<string, unknown>) => attempt(() => data.change([{ op: 'change_block', block: block.id, set: Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, value === undefined ? null : value])) }]))
  const tables = listTables(doc)
  const held = HOLDERS.includes(block.kind) ? blocksIn(doc, block.id) : null
  const check = (checked: boolean, onChange: (next: boolean) => void, label: string, hint: string) => (
    <label className="shape__check">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>
        {label}
        <small>{hint}</small>
      </span>
    </label>
  )
  let wiring: ReactNode = null
  let shows: ReactNode = null
  if (block.kind === 'upcoming') {
    const schedules = tables.flatMap((table) => listFields(doc, table.id, { includeHidden: true }).filter((field) => field.kind === 'schedule').map((field) => ({ table, field })))
    const through = throughFields(doc, block.id)
    const days = block.days ?? UPCOMING_DAYS
    wiring = (
      <>
        <label>
          Of
          <select
            value={block.field}
            onChange={(event) => {
              const next = schedules.find((each) => each.field.id === event.target.value)
              // What it said in terms of another table's fields and blocks goes with that table.
              if (next) set(next.table.id === block.of ? { field: next.field.id } : { of: next.table.id, field: next.field.id, through: undefined, filters: undefined, opens: undefined })
            }}
          >
            {!schedules.some((each) => each.field.id === block.field) && <option value={block.field}>{nameOf(getField(doc, block.field))}</option>}
            {schedules.map(({ table, field }) => (
              <option key={field.id} value={field.id}>
                {table.name || 'Untitled'}, by {nameOf(field)}
              </option>
            ))}
          </select>
        </label>
        {(through.length > 0 || block.through) && (
          <label>
            Shows
            <select value={block.through ?? ''} onChange={(event) => set({ through: event.target.value || undefined })}>
              <option value="">Every record</option>
              {block.through && !through.includes(block.through) && <option value={block.through}>Records whose {nameOf(getField(doc, block.through))} is this record</option>}
              {through.map((id) => (
                <option key={id} value={id}>
                  Records whose {nameOf(getField(doc, id))} is this record
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Looks ahead
          <select value={days} onChange={(event) => set({ days: Number(event.target.value) === UPCOMING_DAYS ? undefined : Number(event.target.value) })}>
            {[...new Set([...AHEAD, days])]
              .sort((a, b) => a - b)
              .map((each) => (
                <option key={each} value={each}>
                  {each} days
                </option>
              ))}
          </select>
        </label>
      </>
    )
  } else if (block.kind === 'table' || block.kind === 'list' || block.kind === 'record') {
    const fields = listFields(doc, block.of, { includeHidden: true })
    const fixed = block.kind === 'record' && (held?.length ?? 0) > 0
    const through = block.kind === 'record' ? [] : throughFields(doc, block.id)
    wiring = (
      <>
        <label>
          Of
          <select value={block.of} disabled={fixed} title={fixed ? 'The blocks inside it are wired to this table’s fields' : undefined} onChange={(event) =>
              attempt(() => {
                const patch = rewiring(doc, block.id, event.target.value)
                if (patch) data.change([{ op: 'change_block', block: block.id, set: patch }])
              })
            }>
            {!tables.some((table) => table.id === block.of) && <option value={block.of}>Missing table</option>}
            {tables.map((table) => (
              <option key={table.id} value={table.id}>
                {table.name || 'Untitled'}
              </option>
            ))}
          </select>
        </label>
        {block.kind !== 'record' && (through.length > 0 || block.through) && (
          <label>
            Shows
            <select value={block.through ?? ''} onChange={(event) => set({ through: event.target.value || undefined })}>
              <option value="">Every record</option>
              {block.through && !through.includes(block.through) && <option value={block.through}>Records whose {nameOf(getField(doc, block.through))} is this record</option>}
              {through.map((id) => (
                <option key={id} value={id}>
                  Records whose {nameOf(getField(doc, id))} is this record
                </option>
              ))}
            </select>
          </label>
        )}
        {block.kind === 'list' && (
          <label>
            Leading checkbox
            <select value={block.tick ?? ''} onChange={(event) => set({ tick: event.target.value || undefined })}>
              <option value="">None</option>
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
      </>
    )
    if (block.kind !== 'record') {
      const all = block.fields === 'all'
      const listed = block.fields === 'all' ? fields.filter((field) => !field.hidden).map((field) => field.id) : block.fields
      const aggregates = block.kind === 'table' ? (block.aggregates ?? []) : []
      const workable = fields.flatMap((field) => AGGREGATES.filter((kind) => kind === 'count' || NUMERIC.includes(field.kind)).map((kind): Aggregate => ({ field: field.id, kind })))
      shows = (
        <>
          {check(all, (next) => set({ fields: next ? 'all' : listed }), 'Show all fields', 'Every field of the table as the data model has them, new ones included. Unticked, the block keeps the fields it has.')}
          {!all && (
            <Ordered<string>
              label={block.kind === 'table' ? 'Columns' : 'Each line shows'}
              items={listed}
              describe={(id) => nameOf(fields.find((field) => field.id === id) ?? getField(doc, id))}
              options={fields.filter((field) => !field.hidden && !listed.includes(field.id)).map((field) => ({ label: nameOf(field), item: field.id }))}
              onChange={(next) => set({ fields: next })}
            />
          )}
          {block.kind === 'table' && (
            <Ordered<Aggregate>
              bare
              label="Under each group and under the table, show"
              items={aggregates}
              describe={(each) => `${AGGREGATE_LABELS[each.kind]} of ${nameOf(fields.find((field) => field.id === each.field))}`}
              detail={(each) => (
                <span className="views__item">
                  {AGGREGATE_LABELS[each.kind]} of {nameOf(fields.find((field) => field.id === each.field))}
                </span>
              )}
              options={workable.filter((each) => !aggregates.some((on) => on.field === each.field && on.kind === each.kind)).map((each) => ({ label: `${AGGREGATE_LABELS[each.kind]} of ${nameOf(fields.find((field) => field.id === each.field))}`, item: each }))}
              onChange={(next) => set({ aggregates: next.length > 0 ? next : undefined })}
            />
          )}
        </>
      )
    }
  } else if (block.kind === 'field') {
    const handed = handedIn(doc, block.in)
    const fields = handed === null ? [] : listFields(doc, handed, { includeHidden: true })
    wiring = (
      <>
        <label>
          Field
          <select value={block.field} onChange={(event) => set({ field: event.target.value })}>
            {!fields.some((field) => field.id === block.field) && <option value={block.field}>{nameOf(getField(doc, block.field))}</option>}
            {fields.map((field) => (
              <option key={field.id} value={field.id}>
                {nameOf(field)}
              </option>
            ))}
          </select>
        </label>
        {check(block.readOnly === true, (next) => set({ readOnly: next ? true : undefined }), 'Read only', 'The value is shown and cannot be changed here.')}
      </>
    )
  } else if (block.kind === 'text') {
    wiring = (
      <>
        {check(block.editable === true, (next) => set({ editable: next ? true : undefined }), 'Editable in use', 'People type into it while using the document. Unticked, it is fixed wording, written here.')}
        {check(block.plain === true, (next) => set({ plain: next ? true : undefined }), 'Plain text', 'Typed and shown without formatting.')}
      </>
    )
    shows = handle ? (
      <div className="views__ordered">
        <div className="shape__label">Its words</div>
        <div className="records__rich">
          <RichTextEditor fragment={blockText(doc, block.id)} handle={handle} placeholder="Write here" plain={block.plain} compact />
        </div>
      </div>
    ) : null
  } else if (block.kind === 'code') {
    wiring = (
      <>
        <CodedWiring doc={doc} block={block} set={set} />
        {check(block.readOnly === true, (next) => set({ readOnly: next ? true : undefined }), 'Read only', 'Its script reads its tables and changes nothing in them.')}
      </>
    )
    shows = <CodedSource block={block} set={set} />
  } else {
    wiring = (
      <label>
        Heading
        <InlineText value={block.heading ?? ''} onChange={(heading) => set({ heading: heading.trim() === '' ? undefined : heading })} placeholder="None" ariaLabel="Heading" />
      </label>
    )
  }
  const { id, in: within, order: _order, ...stored } = block
  return (
    <section className="shape__level views__card blocks__card">
      <BlockHead doc={doc} block={block} index={index} count={count} standing={standing} />
      <NewerNotice doc={doc} block={block} />
      <LackingNotice doc={doc} block={block} />
      <CodeNotice doc={doc} block={block} />
      <div className="level">{wiring}</div>
      {block.kind !== 'field' && block.kind !== 'text' && block.kind !== 'code' && <BlockProperties doc={doc} block={block} set={set} />}
      {shows}
      {held && !alone && (
        <div className="blocks__inside">
          <div className="shape__label">{block.kind === 'tabs' ? 'Tabs' : block.kind === 'columns' ? 'Side by side' : 'Inside it'}</div>
          {held.map((each, at) => (
            <BlockCard key={each.id} doc={doc} handle={handle} block={each} index={at} count={held.length} standing={null} />
          ))}
          <AddBlock doc={doc} holder={block.id} />
        </div>
      )}
      <details className="views__stored">
        <summary>As stored</summary>
        <pre>{JSON.stringify({ id, in: within, ...stored }, null, 2)}</pre>
      </details>
    </section>
  )
}

/**
 * Every block the document holds, from the top down, each a card that holds
 * the cards of the blocks inside it.
 */
/** How each block at the top of the document is reached, in a few words. */
function standings(doc: Y.Doc): (block: Block) => string {
  const opening = openingBlocks(doc)
  const opened = new Set(listBlocks(doc).flatMap((block) => (many(block) && block.opens ? [block.opens] : [])))
  return (block) => {
    const at = opening.findIndex((each) => each.id === block.id)
    if (at === 0) return `The document opens here, as “${openingName(block, 0)}”`
    if (at > 0) return `In the menu, as “${openingName(block, at)}”`
    if (opened.has(block.id)) return 'A row opens this'
    return block.kind === 'record' && recordBlockOf(doc, block.of)?.id === block.id ? 'Shown for a record reached through a reference' : 'Nothing opens this yet'
  }
}

/** One block's name, wiring and properties, opened where the block stands on the page. The blocks inside it are set up where they stand. */
export function BlockSetup({ doc, handle, block }: { doc: Y.Doc; handle?: DocHandle; block: Block }) {
  const beside = blocksIn(doc, block.in)
  return <BlockCard doc={doc} handle={handle} block={block} index={beside.findIndex((each) => each.id === block.id)} count={beside.length} standing={block.in === null ? standings(doc)(block) : null} alone />
}

/**
 * Every block the document holds, from the top down, each leading to where it
 * is shown: a block that nothing opens cannot be reached by moving through
 * the document.
 */
export function AllBlocks({ doc, onOpen }: { doc: Y.Doc; onOpen: (block: string) => void }) {
  const all = outlineBlocks(doc)
  const byId = new Map(all.map((block) => [block.id, block]))
  const depth = (block: Block): number => (block.in !== null && byId.has(block.in) ? 1 + depth(byId.get(block.in)!) : 0)
  const standing = standings(doc)
  return (
    <div className="shape">
      <p className="shape__hint">Every block in this document. Choosing one shows it where it stands, ready to change. Changes apply at once, for everyone.</p>
      <ul className="blocks__all">
        {all.map((block) => (
          <li key={block.id} style={{ paddingLeft: depth(block) * 20 }}>
            <button type="button" onClick={() => onOpen(block.id)}>
              {called(doc, block)}
            </button>
            <span className="shape__kind">{KIND_NAMES[block.kind]}</span>
            {block.in === null && <span className="shape__kind">{standing(block)}</span>}
          </li>
        ))}
      </ul>
      <AddBlock doc={doc} holder={null} />
    </div>
  )
}

export function BlocksEditor({ doc, handle }: { doc: Y.Doc; handle?: DocHandle }) {
  const top = blocksIn(doc, null)
  const all = listBlocks(doc)
  const version = useVersion()
  const standing = standings(doc)
  return (
    <>
      <p className="shape__hint">Everything this document shows is a block. The document opens on the first block at its top that no row opens, and its menu offers the others like it. Changes apply at once, for everyone.</p>
      {top.map((block, at) => (
        <BlockCard key={block.id} doc={doc} handle={handle} block={block} index={at} count={top.length} standing={standing(block)} />
      ))}
      <AddBlock doc={doc} holder={null} />
      {version &&
        listBlocks(version.before)
          .filter((block) => !all.some((each) => each.id === block.id))
          .map((block) => (
            <section key={block.id} className="shape__level is-lit is-gone">
              <ShapeMark at={blockKey(block.id)} gone note="removed" />
              <h3>{called(version.before, block)}</h3>
            </section>
          ))}
    </>
  )
}
