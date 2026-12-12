import type * as Y from 'yjs'
import { FIELD_KINDS, canBeUnique, canChangeKind, CHANGEABLE_KINDS, type Value, type Field, type Table } from '@mind-meld/document/collab/records'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { changeAsking, channelOf, type Change, type Channel } from '@mind-meld/document/collab/channel'
import { NoRoom, OperationError } from '@mind-meld/document/collab/operations'
import { calculationSources } from '@mind-meld/document/collab/outline'
import type { Reading } from '@mind-meld/document/collab/reading'
import { KIND_LABELS, StructureMark, UnsettledMark, structureNote, useReading, useWas } from './RecordsView'
import { UNSETTLED_WORDS, isUnsettled } from '@mind-meld/document/lib/unsettled'
import { levelKey, tableKey } from '@mind-meld/document/collab/structure-diff'
import { BlocksEditor } from './BlocksEditor'
import { contextFor, type DocHandle } from '../collab/docs'
import { useRefusing } from '../collab/fullness'
import { addable } from '../lib/fullness'
import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { DRAG_SENSORS } from '../lib/drag'
import { question } from '@mind-meld/document/lib/delete-prompt'
import { DEFAULTABLE, REQUIRABLE, summarise, type Limits } from '@mind-meld/document/lib/rules'
import { Expandable, InlineText, Menu, RenameInput } from './ui'

// Stands for the document's own records in the target chooser, where an empty value means nothing is chosen yet.

// What a chooser shows while what it configures is in conflict, which no option it offers can be.
const UNSET = '\u0000unsettled'

/** The choice a chooser offers nothing for while what it configures is in conflict: it is shown and cannot be picked. */
function Unset() {
  return (
    <option value={UNSET} disabled>
      {UNSETTLED_WORDS}
    </option>
  )
}

/**
 * The box for configuration in conflict: neither ticked nor unticked, since
 * neither candidate takes effect. Ticking or unticking it sets it, which
 * settles it.
 */
function UnsettledBox({ label, onChange }: { label: string; onChange: (on: boolean) => void }) {
  const box = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (box.current) box.current.indeterminate = true
  })
  return <input ref={box} type="checkbox" checked={false} aria-label={`${label}: ${UNSETTLED_WORDS}`} onChange={(event) => onChange(event.target.checked)} />
}

type ConfigPart = NonNullable<Field['unsettled']>[number]

// The words for each part of a field's configuration that can be in conflict, where its row sums them up.
const CONFIG_PART_WORDS: Record<ConfigPart, string> = {
  hidden: 'hidden',
  required: 'required',
  unique: 'unique',
  limits: 'limits',
  default: 'default',
  description: 'description',
  listed: 'listed',
  owned: 'deleted with it',
  calc: 'what it works out',
}

/** The text field a level's records are called by, wherever one of them is named. */
function NamedBy({ shown, data, list }: { shown: Reading; data: Channel; list: string }) {
  const chosen = shown.nameField(list)
  const named = isUnsettled(chosen) ? undefined : chosen
  return (
    <label>
      Name records by
      <select value={isUnsettled(chosen) ? UNSET : (named?.id ?? '')} onChange={(event) => event.target.value && data.change([{ op: 'name_records_by', of: list, field: event.target.value }])}>
        {isUnsettled(chosen) ? <Unset /> : !named && <option value="">No text field</option>}
        {shown
          .fields(list, { includeHidden: true })
          .filter((field) => field.kind === 'text')
          .map((field) => (
            <option key={field.id} value={field.id}>
              {field.name || 'Untitled'}
            </option>
          ))}
      </select>
      {isUnsettled(chosen) && <UnsettledMark places={[`tables|${list}|nameBy`]} />}
    </label>
  )
}

/**
 * A document's whole structure: its data, which says what it holds, and its
 * blocks, which say what is shown of that.
 */
export function StructurePanel({ doc, handle }: { doc: Y.Doc; handle?: DocHandle }) {
  const data = useMemo(() => channelOf(doc, () => contextFor(doc)), [doc])
  const shown = useReading(data)
  const tables = shown.tables()
  const was = useWas()
  const full = useRefusing()
  if (was) {
    // A version shows every part at once, so each change to the structure is on the one page.
    const removed = was.tables().filter((table) => !tables.some((each) => each.id === table.id))
    return (
      <div className="structure structure--version">
        <h2 className="structure__part">Structure</h2>
        {tables.map((table) => (
          <StructureLevel key={table.id} shown={shown} data={data} table={table} />
        ))}
        {removed.map((table) => (
          <section key={table.id} className="structure__level is-lit is-gone">
            <StructureMark at={tableKey(table.id)} gone note="removed" />
            <h3>{table.name || 'Untitled'}</h3>
          </section>
        ))}
        <h2 className="structure__part">Blocks</h2>
        <BlocksEditor reach={{ doc, data, shown }} handle={handle} />
      </div>
    )
  }
  return (
    <div className="structure">
      <p className="structure__hint">What this document holds. Changes apply at once, for every user, and never remove what is stored unless a field or a table is deleted.</p>
      {tables.map((table) => (
        <StructureLevel key={table.id} shown={shown} data={data} table={table} />
      ))}
      <button type="button" className="records__new" {...addable(full)} onClick={() => data.change([{ op: 'add_table', name: 'New table' }])}>
        + Table
      </button>
    </div>
  )
}

function StructureLevel({ shown, data, table }: { shown: Reading; data: Channel; table: Table }) {
  const list = table.id
  const fields = shown.fields(list, { includeHidden: true })
  const was = useWas()
  const removed = was ? was.fields(list, { includeHidden: true }).filter((field) => shown.field(field.id) === null) : []
  const [renaming, setRenaming] = useState(false)
  const full = useRefusing()
  return (
    <section className="structure__level">
        <h3 className="structure__field is-lit">
          <StructureMark at={tableKey(table.id)} note={was && !was.tables().some((each) => each.id === table.id) ? 'added' : 'renamed'} />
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
                    asking(data, [{ op: 'delete_table', table: table.id }])
                    close()
                  }}
                >
                  Delete
                </button>
              </>
            )}
          </Menu>
        </h3>
      <div className="structure__configuration is-lit">
        <StructureMark at={levelKey(list)} />
        <div className="structure__label">Configuration</div>
        <div className="level">
          <NamedBy shown={shown} data={data} list={list} />
        </div>
      </div>
      <div>
          {fields.length === 0 && removed.length === 0 ? (
            <p className="structure__hint">No fields yet.</p>
          ) : (
            <DragDropProvider
              sensors={DRAG_SENSORS}
              onDragEnd={(event) => {
                const source = event.operation.source
                if (event.canceled || !isSortable(source) || source.sortable.index === source.sortable.initialIndex) return
                data.change([{ op: 'change_field', field: String(source.id), index: source.sortable.index }])
              }}
            >
              <div className="structure__scroll">
              <table className="structure__table">
                <thead>
                  <tr>
                    <th aria-label="Reorder" />
                    <th>Field</th>
                    <th>Configuration</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                {fields.map((field, index) => (
                  <StructureField key={field.id} shown={shown} data={data} field={field} index={index} />
                ))}
                {removed.map((field) => (
                  <tbody key={field.id} className="structure__item is-gone">
                    <tr className="structure__row">
                      <td className="structure__grip is-lit">
                        <StructureMark at={field.id} gone part="start" />
                      </td>
                      <td className="structure__name is-lit">
                        <StructureMark at={field.id} gone part="middle" />
                        {field.name || 'Untitled'}
                      </td>
                      <td className="structure__kind is-lit">
                        <StructureMark at={field.id} gone part="middle" />
                        {KIND_LABELS[field.kind]}
                      </td>
                      <td className="structure__tools is-lit">
                        <StructureMark at={field.id} gone note="removed" part="end" />
                      </td>
                    </tr>
                  </tbody>
                ))}
              </table>
              </div>
            </DragDropProvider>
          )}
          <Menu label="+ Field" title={full ?? 'Add a field'} disabled={full !== null} align="left" className="records__add">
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
      <details className="blocks__stored">
        <summary>As stored</summary>
        <pre>{JSON.stringify(shown.structure().tables.find((each) => each.id === table.id), null, 2)}</pre>
      </details>
    </section>
  )
}

// What a field's kind needs said before it does anything, in a few words for its row.
function setup(shown: Reading, field: Field): string[] {
  if (field.kind === 'reference') {
    if (!field.target) return ['Points nowhere yet']
    const level = field.target.level
    return [`Points at ${shown.tables().find((table) => table.id === level)?.name || 'a deleted table'}`, ...(field.several ? ['Holds several'] : []), ...(field.owned ? ['Deleted with what it points at'] : [])]
  }
  if (field.kind === 'calculated') {
    if (field.unsettled?.includes('calc')) return []
    if (!field.calc) return ['Not set up yet']
    return [`${field.calc.sum ? 'Adds up' : 'Counts'} the records that point here`]
  }
  return []
}

// A rule typed half-way is not yet one the field can take, so it is left as it was until it reads. Says whether it was made.
function attempt(change: () => boolean): boolean {
  try {
    return change()
  } catch (error) {
    if (!(error instanceof OperationError) || error instanceof NoRoom) throw error
    return false
  }
}

/** Make a change, and where the channel answers with what it would do beyond itself, ask about that first. Says whether it was made. */
function asking(data: Channel, changes: Change[]): boolean {
  return changeAsking(data, changes, (consequences) => window.confirm(question(consequences))) !== null
}

// An input typed into and then not made keeps showing what was stored.
const kept = (made: boolean, input: HTMLInputElement, stored: unknown) => {
  if (!made) input.value = stored === undefined || stored === null ? '' : String(stored)
}

const numberOr = (raw: string): number | undefined => (raw.trim() === '' || !Number.isFinite(Number(raw)) ? undefined : Number(raw))

/** What a field is set up with, then the conditions its values are flagged against, gathered under one heading because none of them is ever enforced on a write. */
function FieldConfiguration({ shown, data, field }: { shown: Reading; data: Channel; field: Field }) {
  const limits = field.limits ?? {}
  const unsettled = (part: ConfigPart) => field.unsettled?.includes(part) ?? false
  const mark = (...keys: string[]) => <UnsettledMark places={keys.map((key) => `fields|${field.id}|${key}`)} />
  // An input left empty over configuration in conflict changes nothing: only something written settles it.
  const written = (part: ConfigPart, raw: string) => !(unsettled(part) && raw.trim() === '')
  // An input not typed into is drawn afresh once what it configures is settled, so it shows what was kept.
  const drawn = (part: ConfigPart) => (unsettled(part) ? 'unsettled' : 'set')
  const set = (configuration: Omit<Extract<Change, { op: 'change_field' }>, 'op' | 'field'>) => asking(data, [{ op: 'change_field', field: field.id, ...configuration }])
  const limit = (patch: Limits) => attempt(() => set({ limits: { ...limits, ...patch } }))
  const preset = (value: Value) => attempt(() => set({ default: value }))
  const held = field.defaultValue
  const validated = REQUIRABLE.includes(field.kind) || canBeUnique(field) || field.kind === 'number' || field.kind === 'text'
  const unfit = canChangeKind(field) ? shown.unfit(field.id) : 0
  return (
    <div className="level structure__config-panel">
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
          <span className="structure__fixed" title="This type holds more than a single value, so it cannot be changed to another.">
            {KIND_LABELS[field.kind]}
          </span>
        )}
        {unfit > 0 && <small className="structure__unfit">These kept what they held before the type changed. They are flagged in the table until a user enters a value that fits or discards them.</small>}
      </label>
      {DEFAULTABLE.includes(field.kind) &&
        (field.kind === 'checkbox' ? (
          <label className="structure__check">
            {unsettled('default') ? <UnsettledBox label="Ticked by default" onChange={(on) => preset(on ? true : null)} /> : <input type="checkbox" checked={held === true} onChange={(event) => preset(event.target.checked ? true : null)} />}
            <span>
              Ticked by default
              <small>A new record starts ticked.</small>
            </span>
            {unsettled('default') && mark('default')}
          </label>
        ) : (
          <label>
            Default value
            {field.kind === 'choice' ? (
              <select value={unsettled('default') ? UNSET : typeof held === 'string' ? held : ''} onChange={(event) => preset(event.target.value || null)}>
                {unsettled('default') && <Unset />}
                <option value="">None</option>
                {shown.choices(field.id).map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.name || 'Untitled'}
                  </option>
                ))}
              </select>
            ) : (
              <input
                key={drawn('default')}
                type={field.kind === 'number' ? 'number' : field.kind === 'date' ? 'date' : field.kind === 'link' ? 'url' : 'text'}
                defaultValue={held === null ? '' : String(held)}
                placeholder={unsettled('default') ? UNSETTLED_WORDS : 'None'}
                onBlur={(event) => {
                  const raw = event.target.value.trim()
                  if (written('default', raw)) preset(raw === '' ? null : field.kind === 'number' ? (numberOr(raw) ?? null) : raw)
                }}
              />
            )}
            {unsettled('default') && mark('default')}
          </label>
        ))}
      <label>
        Description
        <input
          key={drawn('description')}
          type="text"
          defaultValue={field.description}
          placeholder={unsettled('description') ? UNSETTLED_WORDS : 'What this field is for'}
          onBlur={(event) => written('description', event.target.value) && set({ description: event.target.value.trim() })}
        />
        {unsettled('description') && mark('description')}
      </label>
      {field.kind === 'reference' && (
        <label>
          Points at
          <select value={field.target?.level ?? ''} onChange={(event) => event.target.value && set({ target: event.target.value })}>
            {!field.target?.level && <option value="">Choose a table</option>}
            {shown.tables().map((table) => (
              <option key={table.id} value={table.id}>
                {table.name || 'Untitled'}
              </option>
            ))}
            {field.target?.level && !shown.tables().some((table) => table.id === field.target!.level) && <option value={field.target.level}>A deleted table</option>}
          </select>
        </label>
      )}
      {field.kind === 'reference' && (
        <label>
          Holds
          <select
            value={field.several ? 'several' : 'one'}
            onChange={(event) => {
              set({ several: event.target.value === 'several' })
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
          <select value={unsettled('owned') ? UNSET : field.owned ? 'owned' : 'related'} onChange={(event) => set({ owned: event.target.value === 'owned' })}>
            {unsettled('owned') && <Unset />}
            <option value="related">{field.several ? 'Keep this one, without them' : 'Keep this one, with the field left empty'}</option>
            <option value="owned">{field.several ? 'Delete this one too, once the last of them is gone' : 'Delete this one too, since it belongs to it'}</option>
          </select>
          {unsettled('owned') && mark('owned')}
        </label>
      )}
      {field.kind === 'reference' && unsettled('listed') && (
        <label className="structure__check">
          <UnsettledBox label="Listed on the page of what it points at" onChange={(listed) => set({ listed })} />
          <span>
            Listed on the page of what it points at
            <small>Until one is kept, it is listed there.</small>
          </span>
          {mark('unlisted')}
        </label>
      )}
      {field.kind === 'calculated' && (
        <label>
          Works out
          <CalculationEditor shown={shown} data={data} field={field} />
          {unsettled('calc') && mark('over', 'sum')}
        </label>
      )}
      {validated && (
        <fieldset className="structure__validation">
          <legend>Data validation</legend>
          <small>Flag values that do not meet the following conditions</small>
          {REQUIRABLE.includes(field.kind) && (
            <label className="structure__check">
              {unsettled('required') ? <UnsettledBox label="Required" onChange={(required) => set({ required })} /> : <input type="checkbox" checked={field.required} onChange={(event) => set({ required: event.target.checked })} />}
              <span>
                Required <small>not blank</small>
              </span>
              {unsettled('required') && mark('required')}
            </label>
          )}
          {canBeUnique(field) && (
            <label className="structure__check">
              {unsettled('unique') ? <UnsettledBox label="Unique" onChange={(unique) => set({ unique })} /> : <input type="checkbox" checked={field.unique} onChange={(event) => set({ unique: event.target.checked })} />}
              <span>
                Unique <small>no duplicates</small>
              </span>
              {unsettled('unique') && mark('unique')}
            </label>
          )}
          {field.kind === 'number' && (
            <>
              <label>
                Min value
                <input key={drawn('limits')} type="number" defaultValue={limits.min ?? ''} placeholder={unsettled('limits') ? UNSETTLED_WORDS : undefined} onBlur={(event) => written('limits', event.target.value) && kept(limit({ min: numberOr(event.target.value) }), event.target, limits.min)} />
              </label>
              <label>
                Max value
                <input key={drawn('limits')} type="number" defaultValue={limits.max ?? ''} placeholder={unsettled('limits') ? UNSETTLED_WORDS : undefined} onBlur={(event) => written('limits', event.target.value) && kept(limit({ max: numberOr(event.target.value) }), event.target, limits.max)} />
              </label>
            </>
          )}
          {field.kind === 'text' && (
            <>
              <label>
                Min length
                <input key={drawn('limits')} type="number" min={0} defaultValue={limits.minLength ?? ''} placeholder={unsettled('limits') ? UNSETTLED_WORDS : 'characters'} onBlur={(event) => written('limits', event.target.value) && kept(limit({ minLength: numberOr(event.target.value) }), event.target, limits.minLength)} />
              </label>
              <label>
                Max length
                <input key={drawn('limits')} type="number" min={0} defaultValue={limits.maxLength ?? ''} placeholder={unsettled('limits') ? UNSETTLED_WORDS : 'characters'} onBlur={(event) => written('limits', event.target.value) && kept(limit({ maxLength: numberOr(event.target.value) }), event.target, limits.maxLength)} />
              </label>
              <label title="A regular expression the whole value must match, such as [A-Z]{2}-\d+">
                Pattern
                <input key={drawn('limits')} type="text" defaultValue={limits.pattern ?? ''} placeholder={unsettled('limits') ? UNSETTLED_WORDS : '[A-Z]{2}-\\d+'} onBlur={(event) => written('limits', event.target.value) && kept(limit({ pattern: event.target.value.trim() || undefined }), event.target, limits.pattern)} />
              </label>
            </>
          )}
          {(field.kind === 'number' || field.kind === 'text') && unsettled('limits') && <div className="structure__check">Limits {mark('limits')}</div>}
        </fieldset>
      )}
    </div>
  )
}

/** One field as a row of the fields table, dragged to a new place by its grip: its name, then everything set on it, type first, summed up and opened in place to change. Whatever more its kind holds sits on a row beneath. */
function StructureField({ shown, data, field, index }: { shown: Reading; data: Channel; field: Field; index: number }) {
  const name = field.name || 'Untitled'
  const { ref, handleRef, isDragSource } = useSortable({ id: field.id, index })
  const unfit = canChangeKind(field) ? shown.unfit(field.id) : 0
  const detailed = field.kind === 'choice'
  const earlier = useWas()
  const was = earlier ? earlier.field(field.id) : null
  const note = earlier ? structureNote(was, field) : undefined
  return (
    <tbody ref={ref} className={`structure__item${field.hidden ? ' is-hidden' : ''}${isDragSource ? ' is-dragging' : ''}`}>
      <tr className="structure__row">
        <td className="structure__grip is-lit">
          <StructureMark at={field.id} part="start" />
          <button type="button" className="checklist__grip" ref={handleRef} title="Drag to reorder" aria-label={`Drag ${name} to reorder`}>
            ⠿
          </button>
        </td>
        <td className="structure__name is-lit">
          <StructureMark at={field.id} part="middle" />
          {was && was.name !== field.name && <span className="was">{was.name || 'Untitled'} </span>}
          <InlineText value={field.name} onChange={(next) => data.change([{ op: 'change_field', field: field.id, name: next }])} placeholder="Untitled" ariaLabel="Field name" />
          {field.description !== '' && <div className="structure__described">{field.description}</div>}
          {field.unsettled?.includes('description') && (
            <div className="structure__described">
              Description <UnsettledMark places={[`fields|${field.id}|description`]} />
            </div>
          )}
        </td>
        <td className="structure__config is-lit">
          <StructureMark at={field.id} part="middle" />
          <Expandable
            of={name}
            summary={[
              KIND_LABELS[field.kind],
              ...(unfit > 0 ? [unfit === 1 ? '⚠ 1 value does not fit' : `⚠ ${unfit} values do not fit`] : []),
              ...setup(shown, field),
              ...summarise({ ...field, unique: field.unique && canBeUnique(field) }),
              ...(field.unsettled ? [`⚠ ${UNSETTLED_WORDS}: ${field.unsettled.map((part) => CONFIG_PART_WORDS[part]).join(', ')}`] : []),
            ]}
          >
            {() => <FieldConfiguration shown={shown} data={data} field={field} />}
          </Expandable>
        </td>
        <td className="structure__tools is-lit">
          <StructureMark at={field.id} note={note} part="end" />
          {/* Which fields a block shows is the block's to say. This only brings back a field hidden before that was so. */}
          {field.unsettled?.includes('hidden') ? (
            <>
              <label className="structure__check">
                <UnsettledBox label="Hidden" onChange={(hidden) => data.change([{ op: 'change_field', field: field.id, hidden }])} />
                <span>Hidden</span>
              </label>
              <UnsettledMark places={[`fields|${field.id}|hidden`]} />
            </>
          ) : (
            field.hidden && (
              <button type="button" className="structure__tool" onClick={() => data.change([{ op: 'change_field', field: field.id, hidden: false }])}>
                Show
              </button>
            )
          )}
          <button
            type="button"
            className="structure__tool is-danger"
            onClick={() => asking(data, [{ op: 'delete_field', field: field.id }])}
          >
            Delete
          </button>
        </td>
      </tr>
      {detailed && (
        <tr>
          <td />
          <td colSpan={3} className="structure__detail">
            <ChoiceEditor shown={shown} data={data} field={field} />
          </td>
        </tr>
      )}
    </tbody>
  )
}

function ChoiceEditor({ shown, data, field }: { shown: Reading; data: Channel; field: Field }) {
  const [draft, setDraft] = useState('')
  const full = useRefusing()
  const choices = shown.choices(field.id)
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
            onClick={() => asking(data, [{ op: 'delete_choice', choice: choice.id }])}
          >
            ✕
          </button>
        </div>
      ))}
      <input
        className="table__input"
        value={draft}
        {...addable(full)}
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
function CalculationEditor({ shown, data, field }: { shown: Reading; data: Channel; field: Field }) {
  const sources = calculationSources(shown, field.parent)
  const over = sources.find((source) => source.id === field.calc?.over)
  const numbers = over ? shown.fields(over.parent, { includeHidden: true }).filter((other) => other.kind === 'number' || other.kind === 'counter') : []
  const label = (source: Field) => `${shown.tables().find((table) => table.id === source.parent)?.name || 'Untitled'}, by ${source.name || 'Untitled'}`
  const unsettled = field.unsettled?.includes('calc') ?? false
  if (sources.length === 0) return <p className="records__hint">Nothing points at these records yet. Add a reference field to another table that points here; this field counts or adds up the records that do.</p>
  return (
    <div className="records__calculation">
      <select
        aria-label="Records to read"
        value={unsettled ? UNSET : (over?.id ?? '')}
        onChange={(event) => {
          if (event.target.value !== '') data.change([{ op: 'change_field', field: field.id, calc: { over: event.target.value, sum: null } }])
        }}
      >
        {unsettled ? <Unset /> : !over && <option value="">Pick what to read</option>}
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
