import { Fragment, createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ChangeEvent, type KeyboardEvent } from 'react'
import type * as Y from 'yjs'
import { updateItem } from '../collab/collection-index'
import { fragmentText } from '../collab/rich-text'
import { recordTitle, rowFrames, tickField } from '../collab/rows'
import type { DocHandle } from '../collab/docs'
import { GLOW_MS, hueOf, showIn, type Glow } from '../collab/highlights'
import { useGlows } from '../collab/hooks'
import { useLastEdit } from '../collab/last-edit'
import { useReadOnly } from '../collab/read-only'
import {
  addChoice,
  addLink,
  addRecord,
  countBy,
  deleteChoice,
  deleteRecord,
  duplicates,
  getField,
  getLevel,
  getRecord,
  inTable,
  levelRecords,
  listChoices,
  listFields,
  listLinks,
  listOutcomes,
  listRecords,
  listTables,
  listViews,
  moveRecord,
  referringFields,
  moveUnder,
  rememberedName,
  removeLink,
  renameChoice,
  richText,
  setCalculation,
  setOutcome,
  setPerson,
  setValue,
  tableOf,
  valuesOf,
  type Choice,
  type Field,
  type Link,
  type FieldKind,
  type RecordItem,
  type Value,
} from '../collab/records'
import { TEMPLATES, applyTemplate, iconAfter, type Template } from '../collab/templates'
import { listPeople, type Member } from '../lib/collections'
import { titleField, type LevelLayout } from '../lib/level'
import { useRoute } from '../lib/router'
import { setShaping, useShaping } from '../lib/shaping'
import type { CollectionItem } from '../lib/types'
import { addDays, parseSchedule, todayFor, upcoming } from '../lib/schedule'
import { NO_SETTINGS, filtered, grouped, sorter, total, type ViewSettings } from '../lib/view'
import { toWebAddress } from '../lib/web-address'
import { DocMeta } from './DocMeta'
import { DocumentLinkCell } from './DocumentLinkCell'
import { RichTextEditor } from './RichTextEditor'
import { ScheduleCell, whenLabel } from './ScheduleCell'
import { InlineText, Menu } from './ui'
import { ShapePanel } from './ShapePanel'
import { ViewBar } from './ViewBar'

interface Props {
  collectionId: string
  item: CollectionItem
  handle: DocHandle
  indexDoc: Y.Doc
}

export const KIND_LABELS: Record<FieldKind, string> = {
  text: 'Short text',
  number: 'Number',
  checkbox: 'Checkbox',
  date: 'Date',
  choice: 'Choice',
  richtext: 'Text',
  link: 'Web link',
  document: 'Document link',
  schedule: 'Schedule',
  relation: 'Relation',
  list: 'List',
  counter: 'Counter',
  calculated: 'Calculated',
  person: 'Collection member',
  reference: 'Reference',
}

/** Who can open the collection this document is in: the people a person field picks from. */
const Members = createContext<Member[]>([])

/** Open a record as a page, or with null go back to the document's own records. */
const OpenRecord = createContext<(record: string | null) => void>(() => {})

/** Where a level is listed: under a record through a list or reference field, or on its own, where `via` names the level. */
interface Place {
  record: string | null
  via: string
}

/** Open one group of the records listed at a place, as a page. */
const OpenGroup = createContext<(place: Place, value: string) => void>(() => {})

// Names the document's own records as a place, as their level has no id.
const OWN_PLACE = '$top'

function personName(doc: Y.Doc, members: Member[], id: string): string {
  return members.find((member) => member.userId === id)?.name ?? rememberedName(doc, id) ?? 'Former member'
}

export function RecordsView({ collectionId, item, handle, indexDoc }: Props) {
  const [members, setMembers] = useState<Member[]>([])
  useEffect(() => {
    let current = true
    setMembers([])
    // Offline the list stays empty and a person field shows remembered names.
    listPeople(collectionId).then(
      (people) => {
        if (current) setMembers(people.members)
      },
      () => {},
    )
    return () => {
      current = false
    }
  }, [collectionId])

  // The start screen offers templates for an empty document, and the local
  // cache is empty on a device that has never opened this one.
  const [synced, setSynced] = useState(false)
  useEffect(() => {
    let current = true
    setSynced(false)
    void handle.whenSynced.then(() => {
      if (current) setSynced(true)
    })
    return () => {
      current = false
    }
  }, [handle])

  const doc = handle.doc
  useDocVersion(doc)
  const readOnly = useReadOnly()
  const editedAt = useLastEdit(handle, indexDoc, item.id, item.updatedAt, readOnly)
  const [route, navigate] = useRoute()
  const open = useCallback(
    (record: string | null) => navigate({ collectionId, type: item.type, id: item.id, ...(record ? { record } : {}) }),
    [navigate, collectionId, item.type, item.id],
  )
  // Several documents can be on screen at once, and the address names a record of only one of them.
  const here = route.collectionId === collectionId && route.id === item.id
  const routed = here ? route.record : undefined
  const opened = routed ? getRecord(doc, routed) : null
  const group = here && route.group && (opened || !routed) ? { place: { record: opened?.id ?? null, via: route.group.via }, value: route.group.value } : null
  const openGroup = useCallback(
    (place: Place, value: string) => navigate({ collectionId, type: item.type, id: item.id, ...(place.record ? { record: place.record } : {}), group: { via: place.via, value } }),
    [navigate, collectionId, item.type, item.id],
  )
  const every = listTables(doc)
  // A document that keeps everything in tables has no use for an empty set of records of its own.
  const own = hasOwnRecords(doc)
  // Only the tables given a tab are listed here. With none given one, the first is shown, so the document is never blank.
  const tables = every.some((each) => each.shown) || own ? every.filter((each) => each.shown) : every.slice(0, 1)
  const [tableId, setTableId] = useState<string | null>(null)
  const table = tables.find((each) => each.id === tableId) ?? (own ? null : tables[0]!)
  // Going back from a record lands on the records it is one of, however it was reached.
  const home = opened ? homeOf(doc, opened) : group ? (tables.find((each) => each.id === group.place.via)?.id ?? null) : undefined
  useEffect(() => {
    if (home !== undefined) setTableId(home)
  }, [home])
  const parent = table ? inTable(table.id) : null
  const level = getLevel(doc, table?.id ?? null)
  const shaped = every.length > 0 || listFields(doc, null, { includeHidden: true }).length > 0
  const shaping = useShaping(item.id)

  return (
    <div className="doc">
      <div className="doc__body doc__body--table">
        <div className="table__scroll">
          <DocMeta editedAt={editedAt} handle={handle}>
            {shaping && shaped && !readOnly && (
              <button type="button" className="button button--ghost" onClick={() => setShaping(item.id, false)}>
                Done editing shape
              </button>
            )}
          </DocMeta>
          <Members.Provider value={members}>
            <OpenRecord.Provider value={open}>
            <OpenGroup.Provider value={openGroup}>
              {shaping && shaped && !readOnly ? (
                <ShapePanel doc={doc} />
              ) : group ? (
                <GroupPage handle={handle} place={group.place} value={group.value} documentTitle={item.title || 'Untitled'} />
              ) : opened ? (
                <RecordPage handle={handle} record={opened} documentTitle={item.title || 'Untitled'} />
              ) : (
                <>
                  {tables.length + (own ? 1 : 0) > 1 && (
                    <div className="records__tables" role="tablist" aria-label="What this document holds">
                      {[...(own ? [null] : []), ...tables].map((each) => (
                        <button
                          key={each?.id ?? ''}
                          type="button"
                          role="tab"
                          aria-selected={(each?.id ?? null) === (table?.id ?? null)}
                          className={(each?.id ?? null) === (table?.id ?? null) ? 'is-active' : ''}
                          onClick={() => setTableId(each?.id ?? null)}
                        >
                          {each ? each.name || 'Untitled' : OWN_RECORDS_NAME}
                        </button>
                      ))}
                    </div>
                  )}
                  {level.layout !== 'table' && shaped ? (
                    <LevelBody key={table?.id} handle={handle} layout={level.layout} parent={parent} place={{ record: null, via: table?.id ?? OWN_PLACE }} />
                  ) : (
                    <RecordsTable
                      key={table?.id}
                      handle={handle}
                      parent={parent}
                      synced={synced}
                      onTemplate={(template) => updateItem(indexDoc, item.id, { icon: iconAfter(item.icon, template) })}
                    />
                  )}
                </>
              )}
            </OpenGroup.Provider>
            </OpenRecord.Provider>
          </Members.Provider>
          {!opened && !group && !shaping && <UpcomingList doc={doc} />}
        </div>
      </div>
    </div>
  )
}

/** What the document's own records are called beside its tables. */
export const OWN_RECORDS_NAME = 'Records'

/** Whether the document's own records are in use, or it holds nothing but tables. */
export function hasOwnRecords(doc: Y.Doc): boolean {
  return listTables(doc).length === 0 || listFields(doc, null, { includeHidden: true }).length > 0 || listRecords(doc).length > 0
}

/** The table whose records lead down to this one, or null when the document's own do. */
function homeOf(doc: Y.Doc, record: RecordItem): string | null {
  let top = record
  for (let above = top.parent && getRecord(doc, top.parent.record); above; above = top.parent && getRecord(doc, top.parent.record)) top = above
  return tableOf(top)
}

/** The fading mark over something another person just changed, in their colour and, where asked, under their name. */
function Lit({ glow, named = false }: { glow: Glow | undefined; named?: boolean }) {
  if (!glow) return null
  return (
    <span
      // A further change starts the fade again.
      key={glow.at}
      className={glow.author ? 'lit' : 'lit lit--unnamed'}
      style={{ '--lit-hue': hueOf(glow.author), animationDuration: `${GLOW_MS}ms`, animationDelay: `${glow.at - Date.now()}ms` } as CSSProperties}
    >
      {named && glow.author && <span className="lit__tag">{glow.author.name}</span>}
    </span>
  )
}

function groupLabel(doc: Y.Doc, field: Field, value: Value, members: Member[]): string {
  if (value === null) return field.kind === 'checkbox' ? 'Not ticked' : 'None'
  if (field.kind === 'checkbox') return 'Ticked'
  if (field.kind === 'person') return personName(doc, members, String(value))
  if (field.kind === 'choice') return listChoices(doc, field.id).find((choice) => choice.id === value)?.name || 'Untitled'
  if (field.kind === 'reference') {
    const target = getRecord(doc, String(value))
    return target ? recordTitle(doc, target) : 'None'
  }
  return String(value)
}

function preview(fragment: Y.XmlFragment): string {
  const text = fragmentText(fragment).replace(/\s+/g, ' ').trim()
  return text.length > 60 ? `${text.slice(0, 60)}…` : text
}

const FLAG_TITLES = {
  loop: 'Two people moved records under each other at the same time, so this one was placed here. Move it where it belongs, or keep it here.',
  orphan: 'The record this one was moved under has been deleted, so it was placed here. Move it where it belongs, or keep it here.',
}

interface OutlineRow {
  record: RecordItem
  depth: number
  /** Position among the records under the same one. */
  index: number
  siblings: RecordItem[]
}

/** The list's tree, flattened top to bottom for rendering as rows. */
function outline(records: RecordItem[], compare?: (a: RecordItem, b: RecordItem) => number): OutlineRow[] {
  const under = new Map<string | null, RecordItem[]>()
  const known = new Set(records.map((record) => record.id))
  for (const record of records) {
    // A group holds only some of the list, so a record whose parent sits elsewhere starts a branch here.
    const key = record.under !== null && known.has(record.under) ? record.under : null
    under.set(key, [...(under.get(key) ?? []), record])
  }
  if (compare) for (const siblings of under.values()) siblings.sort(compare)
  const rows: OutlineRow[] = []
  const walk = (parent: string | null, depth: number) => {
    const siblings = under.get(parent) ?? []
    siblings.forEach((record, index) => {
      rows.push({ record, depth, index, siblings })
      walk(record.id, depth + 1)
    })
  }
  walk(null, 0)
  return rows
}

/** Re-render on any change to the document; the lists below are rebuilt from it. */
export function useDocVersion(doc: Y.Doc): number {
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

/** The order a field's values come in where it is not their own: a choice field's choices, and the records a reference picks from. */
function valueOrder(doc: Y.Doc, field: Field): string[] | undefined {
  if (field.kind === 'choice') return listChoices(doc, field.id).map((choice) => choice.id)
  if (field.kind === 'reference' && field.target) return levelRecords(doc, field.target.level).map((record) => record.id)
  return undefined
}

/**
 * Narrows a level to the records that hold these values, by field id: the
 * record a reference points at, the name a group gathers under. What is added
 * there holds them too, and they are left off the rows that all share them.
 */
type Through = Record<string, Value>

const pointing = (records: RecordItem[], through?: Through) =>
  through ? records.filter((record) => Object.entries(through).every(([field, value]) => (record.values[field] ?? null) === value)) : records
const pointed = (through?: Through): Record<string, Value> => through ?? {}
const fixed = (through: Through | undefined, field: string | null) => field !== null && through !== undefined && field in through

function RecordsTable({
  handle,
  parent,
  through,
  synced = true,
  onTemplate,
}: {
  handle: DocHandle
  parent: RecordItem['parent']
  through?: Through
  synced?: boolean
  onTemplate?: (template: Template) => void
}) {
  const doc = handle.doc
  useDocVersion(doc)
  const readOnly = useReadOnly()
  const members = useContext(Members)
  const open = useContext(OpenRecord)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())

  const fieldParent = parent?.field ?? null
  const every = listFields(doc, fieldParent, { includeHidden: true })
  const records = pointing(listRecords(doc, parent), through)
  const views = parent === null && !through ? listViews(doc) : []
  const [viewId, setViewId] = useState<string | null>(null)
  const view = views.find((each) => each.id === viewId) ?? null
  const level = getLevel(doc, fieldParent)
  // Under the record they all point at, gathering by that reference or showing it would say the same thing on every row.
  const settings: ViewSettings | null = view?.settings ?? (level.group && !fixed(through, level.group) ? { ...NO_SETTINGS, group: level.group } : null)
  const fields = every.filter((field) => !field.hidden && !settings?.hide.includes(field.id) && !fixed(through, field.id))
  const totalled = (settings?.totals ?? []).flatMap((id) => every.filter((field) => field.id === id))
  const totals = (rows: OutlineRow[]) =>
    totalled.map((field) => `${field.name || 'Untitled'} ${total(rows.map((row) => row.record), field.id)}`).join(' · ')
  const choiceOrder = Object.fromEntries(every.flatMap((field) => (valueOrder(doc, field) ? [[field.id, valueOrder(doc, field)!]] : [])))
  const shown = settings ? filtered(records, settings.filters, every) : records
  const compare = settings && settings.sorts.length > 0 ? sorter(settings.sorts, choiceOrder) : undefined
  const groupField = settings?.group ? every.find((field) => field.id === settings.group) : undefined
  const sections = groupField
    ? grouped(shown, groupField.id, choiceOrder[groupField.id]).map((group) => ({
        label: groupLabel(doc, groupField, group.value, members),
        value: group.value,
        rows: outline(group.records, compare),
      }))
    : [{ label: null, value: null, rows: outline(shown, compare) }]
  // Names already typed for the field the records are gathered by, so one person's orders stay in one group.
  const suggested = groupField?.kind === 'text' ? { field: groupField.id, values: valuesOf(doc, groupField.id) } : null
  const rows = sections.flatMap((section) => section.rows)
  const repeated = new Map(fields.filter((field) => field.unique).map((field) => [field.id, duplicates(records, field.id)]))
  const lit = showIn(useGlows(handle), {
    parent,
    parentOf: (id) => getRecord(doc, id)?.parent ?? null,
    showsField: (id) => fields.some((field) => field.id === id),
    isOpen: (record, field) => expanded.has(`${record}:${field}`),
  })

  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })

  if (parent === null && !through && every.length === 0 && records.length === 0 && !readOnly) {
    if (!synced) return <div className="records__start">Checking for the latest version…</div>
    return (
      <div className="records__start">
        <p>Start from a shape. Everything can be changed afterwards.</p>
        <div className="records__templates">
          {TEMPLATES.map((template) => (
            <button
              key={template.key}
              type="button"
              onClick={() => {
                applyTemplate(doc, template)
                onTemplate?.(template)
              }}
            >
              <strong>
                <span aria-hidden="true">{template.icon}</span> {template.label}
              </strong>
              <span>{template.hint}</span>
            </button>
          ))}
        </div>
      </div>
    )
  }

  return (
    <>
    {parent === null && !through && (
      <ViewBar doc={doc} fields={every} views={views} active={view} readOnly={readOnly} onSelect={setViewId} />
    )}
    <table className={`table records ${parent ? 'records--nested' : ''}`}>
      <thead>
        <tr>
          {fields.map((field) => (
            <th key={field.id}>
              <Lit glow={lit.headings.get(field.id)} named />
              <span className="table__header-name">{field.name || 'Untitled'}</span>
            </th>
          ))}
          <th className="records__tools" />
        </tr>
      </thead>
      <tbody>
        {sections.map((section, at) => (
          <Fragment key={at}>
            {section.label !== null && (
              <tr className="table__group">
                <th colSpan={fields.length + 1}>
                  {section.label} <span className="records__count">{section.rows.length}</span>
                  {totalled.length > 0 && <span className="records__totals">{totals(section.rows)}</span>}
                  {!readOnly && groupField && section.value !== null && ['text', 'choice'].includes(groupField.kind) && (
                    <button
                      type="button"
                      className="records__new"
                      title={`Add to ${section.label}`}
                      onClick={() => addRecord(doc, { parent, values: { ...pointed(through), [groupField.id]: section.value } })}
                    >
                      + Add
                    </button>
                  )}
                </th>
              </tr>
            )}
        {section.rows.map(({ record, depth, index, siblings }) => (
          <Fragment key={record.id}>
            <tr className="table__row">
              {fields.map((field, column) => (
                <td
                  key={field.id}
                  className={
                    [
                      column === 0 && record.flag ? 'is-flagged' : '',
                      repeated.get(field.id)?.has(record.id) ? 'is-duplicate' : '',
                      lit.rows.has(record.id) || lit.cells.has(`${record.id}:${field.id}`) ? 'is-lit' : '',
                    ]
                      .join(' ')
                      .trim() || undefined
                  }
                  title={repeated.get(field.id)?.has(record.id) ? 'Another record has this value' : undefined}
                  style={column === 0 ? { paddingLeft: 8 + depth * 20 } : undefined}
                >
                  <Lit glow={lit.rows.get(record.id)} named={column === 0} />
                  <Lit glow={lit.cells.get(`${record.id}:${field.id}`)} named />
                  {column === 0 && record.flag && (
                    <span className="records__flag" title={FLAG_TITLES[record.flag]}>
                      ⚠
                    </span>
                  )}
                  {field.kind === 'richtext' ? (
                    <button
                      type="button"
                      className="records__list-toggle records__preview"
                      aria-expanded={expanded.has(`${record.id}:${field.id}`)}
                      onClick={() => toggle(`${record.id}:${field.id}`)}
                    >
                      {expanded.has(`${record.id}:${field.id}`) ? '▾' : '▸'}{' '}
                      {preview(richText(doc, record.id, field.id)) || 'Empty'}
                    </button>
                  ) : field.kind === 'list' ? (
                    <ListCell
                      count={listRecords(doc, { record: record.id, field: field.id }).length}
                      open={expanded.has(`${record.id}:${field.id}`)}
                      onToggle={() => toggle(`${record.id}:${field.id}`)}
                    />
                  ) : (
                    <ValueCell
                      doc={doc}
                      field={field}
                      record={record}
                      records={records}
                      readOnly={readOnly}
                      suggestions={suggested?.field === field.id ? suggested.values : undefined}
                    />
                  )}
                </td>
              ))}
              <td className={lit.rows.has(record.id) ? 'records__tools is-lit' : 'records__tools'}>
                <Lit glow={lit.rows.get(record.id)} />
                {!readOnly && (
                  <Menu label="⋯" title="Record actions" align="right">
                    {(close) => (
                      <>
                        <button type="button" onClick={() => { open(record.id); close() }}>
                          Open as a page
                        </button>
                        <button type="button" onClick={() => { addRecord(doc, { parent, under: record.id, values: pointed(through) }); close() }}>
                          Add under
                        </button>
                        <button type="button" disabled={index === 0 || compare !== undefined} onClick={() => { moveRecord(doc, record.id, index - 1); close() }}>
                          Move up
                        </button>
                        <button
                          type="button"
                          disabled={index === siblings.length - 1 || compare !== undefined}
                          onClick={() => { moveRecord(doc, record.id, index + 1); close() }}
                        >
                          Move down
                        </button>
                        <button
                          type="button"
                          disabled={index === 0}
                          onClick={() => { moveUnder(doc, record.id, siblings[index - 1]!.id); close() }}
                        >
                          Indent
                        </button>
                        <button
                          type="button"
                          disabled={record.under === null && record.flag === null}
                          onClick={() => {
                            const above = rows.find((row) => row.record.id === record.under)
                            moveUnder(doc, record.id, above?.record.under ?? null)
                            close()
                          }}
                        >
                          {record.flag ? 'Keep here' : 'Outdent'}
                        </button>
                        <button type="button" className="is-danger" onClick={() => { deleteRecord(doc, record.id); close() }}>
                          Delete
                        </button>
                      </>
                    )}
                  </Menu>
                )}
              </td>
            </tr>
            {fields
              .filter((field) => ['list', 'richtext'].includes(field.kind) && expanded.has(`${record.id}:${field.id}`))
              .map((field) => (
                <tr key={field.id} className="records__nested-row">
                  <td colSpan={fields.length + 1}>
                    <div className="records__nested-label">{field.name || 'Untitled'}</div>
                    {field.kind === 'richtext' ? (
                      <div className="records__rich">
                        <RichTextEditor
                          fragment={richText(doc, record.id, field.id)}
                          handle={handle}
                          placeholder={field.name || 'Write here'}
                          compact
                        />
                      </div>
                    ) : (
                      <RecordsTable handle={handle} parent={{ record: record.id, field: field.id }} />
                    )}
                  </td>
                </tr>
              ))}
          </Fragment>
        ))}
          </Fragment>
        ))}
        {totalled.length > 0 && (
          <tr className="table__group">
            <th colSpan={fields.length + 1}>
              Total <span className="records__totals">{totals(rows)}</span>
            </th>
          </tr>
        )}
        {!readOnly && (
          <tr>
            <td colSpan={fields.length + 1}>
              <button type="button" className="records__new" onClick={() => addRecord(doc, { parent, values: pointed(through) })}>
                + New
              </button>
            </td>
          </tr>
        )}
        {readOnly && rows.length === 0 && (
          <tr>
            <td colSpan={fields.length + 1} className="records__empty">
              Nothing here yet.
            </td>
          </tr>
        )}
      </tbody>
    </table>
    </>
  )
}

/** One record's value in a field whose kind is edited in place: everything but formatted text and lists. */
function ValueCell({
  doc,
  field,
  record,
  records,
  readOnly,
  suggestions,
}: {
  doc: Y.Doc
  field: Field
  record: RecordItem
  /** The records beside this one, which a relation picks from. */
  records: RecordItem[]
  readOnly: boolean
  suggestions?: string[]
}) {
  switch (field.kind) {
    case 'document':
      return (
        <DocumentLinkCell
          value={(record.values[field.id] as string | undefined) ?? null}
          readOnly={readOnly}
          onChange={(value) => setValue(doc, record.id, field.id, value)}
        />
      )
    case 'schedule':
      return (
        <ScheduleCell
          value={(record.values[field.id] as string | undefined) ?? null}
          outcomes={listOutcomes(doc, field.id, record.id)}
          readOnly={readOnly}
          onChange={(value) => setValue(doc, record.id, field.id, value)}
          onOutcome={(outcome) => setOutcome(doc, field.id, record.id, outcome)}
        />
      )
    case 'relation': {
      const title = listFields(doc, field.parent).find((each) => each.kind === 'text')
      const labelOf = (id: string) => {
        const value = title && records.find((each) => each.id === id)?.values[title.id]
        return typeof value === 'string' && value !== '' ? value : 'Untitled'
      }
      return (
        <RelationCell
          links={listLinks(doc, field.id).filter((link) => link.from === record.id)}
          records={records}
          labelOf={labelOf}
          readOnly={readOnly}
          onAdd={(to) => addLink(doc, field.id, record.id, to)}
          onRemove={(to) => removeLink(doc, field.id, record.id, to)}
        />
      )
    }
    case 'person':
      return (
        <PersonCell
          doc={doc}
          name={field.name}
          value={(record.values[field.id] as string | undefined) ?? null}
          readOnly={readOnly}
          onChange={(person) => setPerson(doc, record.id, field.id, person)}
        />
      )
    case 'reference':
      return (
        <ReferenceCell
          doc={doc}
          field={field}
          value={(record.values[field.id] as string | undefined) ?? null}
          readOnly={readOnly}
          onChange={(value) => setValue(doc, record.id, field.id, value)}
        />
      )
    case 'counter':
      return (
        <CounterCell
          name={field.name}
          value={(record.values[field.id] as number | undefined) ?? 0}
          readOnly={readOnly}
          onStep={(by) => countBy(doc, record.id, field.id, by)}
        />
      )
    case 'calculated':
      return <span className="records__calculated">{field.id in record.values ? String(record.values[field.id]) : 'Not set up'}</span>
    default:
      return (
        <Cell
          field={field}
          choices={field.kind === 'choice' ? listChoices(doc, field.id) : []}
          value={record.values[field.id] ?? null}
          readOnly={readOnly}
          suggestions={suggestions}
          onChange={(value) => setValue(doc, record.id, field.id, value)}
        />
      )
  }
}

/** A level shown as rows that open as pages. */
function RecordList({ handle, parent, through }: { handle: DocHandle; parent: RecordItem['parent']; through?: Through }) {
  const doc = handle.doc
  useDocVersion(doc)
  const readOnly = useReadOnly()
  const members = useContext(Members)
  const open = useContext(OpenRecord)
  const list = parent?.field ?? null
  const level = getLevel(doc, list)
  const fields = listFields(doc, list, { includeHidden: true })
  const records = pointing(listRecords(doc, parent), through)
  const groupField = fields.find((field) => field.id === level.group && !fixed(through, field.id))
  const sections = groupField
    ? grouped(records, groupField.id, valueOrder(doc, groupField)).map(
        (group) => ({ label: groupLabel(doc, groupField, group.value, members), rows: outline(group.records) }),
      )
    : [{ label: null, rows: outline(records) }]

  return (
    <div className="pages">
      {sections.map((section, at) => (
        <Fragment key={at}>
          {section.label !== null && (
            <div className="pages__group">
              {section.label} <span className="records__count">{section.rows.length}</span>
            </div>
          )}
          {section.rows.map(({ record, depth }) => (
            <button
              key={record.id}
              type="button"
              className="pages__row"
              style={depth > 0 ? { paddingLeft: 12 + depth * 20 } : undefined}
              onClick={() => open(record.id)}
            >
              <span className="pages__title">{recordTitle(doc, record)}</span>
              {rowFrames(doc, record, (id) => personName(doc, members, id), Object.keys(through ?? {})).map((frame) => (
                <Frame key={frame.field} name={frame.name} parts={frame.parts} gathered={frame.gathered} />
              ))}
              <span className="pages__open" aria-hidden="true">
                ›
              </span>
            </button>
          ))}
        </Fragment>
      ))}
      {records.length === 0 && <p className="records__empty pages__empty">Nothing here yet.</p>}
      {!readOnly && (
        <button type="button" className="records__new" onClick={() => open(addRecord(doc, { parent, values: pointed(through) }).id)}>
          + New
        </button>
      )}
    </div>
  )
}

/** What a page calls the records that point at it: their table, and the field too when the table points here more than once. */
function referringName(doc: Y.Doc, field: Field, level: string | null): string {
  const table = field.parent === null ? OWN_RECORDS_NAME : listTables(doc).find((each) => each.id === field.parent)?.name || 'Untitled'
  const same = referringFields(doc, level).filter((each) => each.parent === field.parent)
  return same.length > 1 ? `${table} · ${field.name || 'Untitled'}` : table
}

/** One record opened on its own: its fields in order, and each of its lists as a section. */
function RecordPage({ handle, record, documentTitle }: { handle: DocHandle; record: RecordItem; documentTitle: string }) {
  const doc = handle.doc
  const readOnly = useReadOnly()
  const open = useContext(OpenRecord)
  const list = record.parent?.field ?? null
  const fields = listFields(doc, list)
  const title = titleField(getLevel(doc, list), fields)

  const above: RecordItem[] = []
  for (let at = record.parent && getRecord(doc, record.parent.record); at; at = at.parent && getRecord(doc, at.parent.record)) {
    above.unshift(at)
  }
  const back = above[above.length - 1]?.id ?? null

  return (
    <article className="page">
      <nav className="page__crumbs" aria-label="Where this record is">
        <button type="button" onClick={() => open(null)}>
          {documentTitle}
        </button>
        {above.map((each) => (
          <Fragment key={each.id}>
            <span aria-hidden="true">›</span>
            <button type="button" onClick={() => open(each.id)}>
              {recordTitle(doc, each)}
            </button>
          </Fragment>
        ))}
        <span aria-hidden="true">›</span>
        <span aria-current="page">{recordTitle(doc, record)}</span>
        {!readOnly && (
          <Menu label="⋯" title="Record actions" align="right" className="page__actions">
            {(close) => (
              <button
                type="button"
                className="is-danger"
                onClick={() => {
                  close()
                  if (!window.confirm(`Delete “${recordTitle(doc, record)}” and everything in it?`)) return
                  deleteRecord(doc, record.id)
                  open(back)
                }}
              >
                Delete
              </button>
            )}
          </Menu>
        )}
      </nav>

      {fields.map((field) =>
        field.kind === 'list' ? (
          <section key={field.id} className="page__section">
            <h3>{field.name || 'Untitled'}</h3>
            <LevelBody handle={handle} layout={getLevel(doc, field.id).layout} parent={{ record: record.id, field: field.id }} place={{ record: record.id, via: field.id }} />
          </section>
        ) : (
          <div key={field.id} className={field.id === title?.id ? 'page__field page__field--title' : 'page__field'}>
            {field.id !== title?.id && <div className="page__label">{field.name || 'Untitled'}</div>}
            {field.kind === 'richtext' ? (
              <div className="records__rich">
                <RichTextEditor fragment={richText(doc, record.id, field.id)} handle={handle} placeholder={field.name || 'Write here'} compact />
              </div>
            ) : field.id === title?.id ? (
              <Cell field={field} choices={[]} value={record.values[field.id] ?? null} readOnly={readOnly} naming onChange={(value) => setValue(doc, record.id, field.id, value)} />
            ) : (
              <ValueCell doc={doc} field={field} record={record} records={listRecords(doc, record.parent)} readOnly={readOnly} />
            )}
          </div>
        ),
      )}
      {referringFields(doc, list).map((field) => {
        const from = field.parent === null ? null : inTable(field.parent)
        const through = { [field.id]: record.id }
        const layout = getLevel(doc, field.parent).layout
        return (
          <section key={field.id} className="page__section">
            <h3>{referringName(doc, field, list)}</h3>
            <LevelBody handle={handle} layout={layout} parent={from} through={through} place={{ record: record.id, via: field.id }} />
          </section>
        )
      })}
    </article>
  )
}

/** One field's room on a row. Records gathered into it each get a bubble, so where one ends and the next begins never depends on the line breaks inside them. */
function Frame({ name, parts, gathered }: { name: string; parts: string[]; gathered: boolean }) {
  return (
    <span className={gathered ? 'pages__frame pages__frame--gathered' : 'pages__frame'} title={name}>
      {gathered
        ? parts.map((part, at) => (
            <span key={at} className="pages__bubble">
              {part}
            </span>
          ))
        : parts.join('\n')}
    </span>
  )
}

/** A level's records, or those of them that hold `through`, in the level's layout. */
function LevelBody({ handle, layout, parent, through, place }: { handle: DocHandle; layout: LevelLayout; parent: RecordItem['parent']; through?: Through; place: Place }) {
  // Without a field to gather by there are no groups to give a row to.
  const gathers = layout === 'groups' && groupOf(handle.doc, parent, through) !== undefined
  if (gathers) return <RecordGroups handle={handle} parent={parent} through={through} place={place} />
  if (layout === 'pages') return <RecordList handle={handle} parent={parent} through={through} />
  if (layout === 'checklist' || layout === 'groups') return <RecordChecklist handle={handle} parent={parent} through={through} />
  return <RecordsTable handle={handle} parent={parent} through={through} />
}

/** The field a level gathers its records by, unless every record listed here already shares its value. */
function groupOf(doc: Y.Doc, parent: RecordItem['parent'], through?: Through): Field | undefined {
  const list = parent?.field ?? null
  const group = getLevel(doc, list).group
  return fixed(through, group) ? undefined : listFields(doc, list, { includeHidden: true }).find((field) => field.id === group)
}

/** The records listed at a place: which level's, and what they all hold by being listed there. */
function listedAt(doc: Y.Doc, place: Place): { parent: RecordItem['parent']; through?: Through } | null {
  if (place.record === null) {
    if (place.via === OWN_PLACE) return { parent: null }
    return listTables(doc).some((table) => table.id === place.via) ? { parent: inTable(place.via) } : null
  }
  const field = getField(doc, place.via)
  if (field?.kind === 'list') return { parent: { record: place.record, field: field.id } }
  if (field?.kind === 'reference') return { parent: field.parent === null ? null : inTable(field.parent), through: { [field.id]: place.record } }
  return null
}

/**
 * A level shown as one row for each group of its records: the group's name
 * and a bubble for each record ticked in it. A row opens the group as a page,
 * and so does a new name, whose group exists once it holds a record.
 */
function RecordGroups({ handle, parent, through, place }: { handle: DocHandle; parent: RecordItem['parent']; through?: Through; place: Place }) {
  const doc = handle.doc
  useDocVersion(doc)
  const readOnly = useReadOnly()
  const members = useContext(Members)
  const openGroup = useContext(OpenGroup)
  const list = parent?.field ?? null
  const groupField = groupOf(doc, parent, through)!
  const tick = tickField(doc, list)
  const groups = grouped(pointing(listRecords(doc, parent), through), groupField.id, valueOrder(doc, groupField))
  const [draft, setDraft] = useState('')
  const start = () => {
    const name = draft.trim()
    setDraft('')
    if (name !== '') openGroup(place, name)
  }

  return (
    <div className="pages">
      {groups.map((group) => (
        <button key={String(group.value)} type="button" className="pages__row" onClick={() => openGroup(place, String(group.value))}>
          <span className="pages__title">{groupLabel(doc, groupField, group.value, members)}</span>
          {tick ? (
            <Frame name={tick.name || 'Ticked'} gathered parts={group.records.filter((record) => record.values[tick.id] === true).map((record) => recordTitle(doc, record))} />
          ) : (
            <Frame name="Records" gathered={false} parts={[String(group.records.length)]} />
          )}
          <span className="pages__open" aria-hidden="true">
            ›
          </span>
        </button>
      ))}
      {groups.length === 0 && readOnly && <p className="records__empty pages__empty">Nothing here yet.</p>}
      {!readOnly && groupField.kind === 'text' && (
        <input
          className="table__input pages__start"
          value={draft}
          placeholder={`Add ${(groupField.name || 'a group').toLowerCase()}`}
          aria-label={`Add ${groupField.name || 'a group'}`}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              start()
            }
          }}
        />
      )}
    </div>
  )
}

/** One group of a level's records opened on its own: the group's name, and its records to tick off and add to. */
function GroupPage({ handle, place, value, documentTitle }: { handle: DocHandle; place: Place; value: string; documentTitle: string }) {
  const doc = handle.doc
  const members = useContext(Members)
  const open = useContext(OpenRecord)
  const listed = listedAt(doc, place)
  const groupField = listed && groupOf(doc, listed.parent, listed.through)
  const under = place.record === null ? null : getRecord(doc, place.record)
  const crumbs = (
    <>
      <button type="button" onClick={() => open(null)}>
        {documentTitle}
      </button>
      {under && (
        <>
          <span aria-hidden="true">›</span>
          <button type="button" onClick={() => open(under.id)}>
            {recordTitle(doc, under)}
          </button>
        </>
      )}
      <span aria-hidden="true">›</span>
    </>
  )
  if (!listed || !groupField) {
    return (
      <article className="page">
        <nav className="page__crumbs" aria-label="Where this is">
          {crumbs}
          <span aria-current="page">Not found</span>
        </nav>
      </article>
    )
  }
  // The address carries the group's value as text. A group that holds records is found by it; a name
  // that matches none is a group about to be started, which only a text field can name.
  const held = grouped(pointing(listRecords(doc, listed.parent), listed.through), groupField.id).find((group) => String(group.value) === value)
  const groupValue: Value = held ? held.value : groupField.kind === 'text' ? value : null
  const label = groupLabel(doc, groupField, groupValue, members)
  return (
    <article className="page">
      <nav className="page__crumbs" aria-label="Where this is">
        {crumbs}
        <span aria-current="page">{label}</span>
      </nav>
      <h2 className="page__heading">{label}</h2>
      <RecordChecklist handle={handle} parent={listed.parent} through={{ ...listed.through, [groupField.id]: groupValue }} />
    </article>
  )
}

/** A level shown as names to tick off, each edited where it stands. */
function RecordChecklist({ handle, parent, through }: { handle: DocHandle; parent: RecordItem['parent']; through?: Through }) {
  const doc = handle.doc
  useDocVersion(doc)
  const readOnly = useReadOnly()
  const list = parent?.field ?? null
  const fields = listFields(doc, list, { includeHidden: true })
  const title = titleField(getLevel(doc, list), fields)
  const tick = tickField(doc, list)
  const records = pointing(listRecords(doc, parent), through)
  const [draft, setDraft] = useState('')
  const add = () => {
    const text = draft.trim()
    if (text === '' || !title) return
    addRecord(doc, { parent, values: { ...pointed(through), [title.id]: text } })
    setDraft('')
  }

  return (
    <div className="checklist">
      {records.map((record) => (
        <div key={record.id} className={tick && record.values[tick.id] === true ? 'checklist__row is-ticked' : 'checklist__row'}>
          {tick && (
            <input
              type="checkbox"
              checked={record.values[tick.id] === true}
              disabled={readOnly}
              aria-label={`${tick.name || 'Ticked'}: ${recordTitle(doc, record)}`}
              onChange={(event) => setValue(doc, record.id, tick.id, event.target.checked ? true : null)}
            />
          )}
          {title ? (
            <Cell field={title} choices={[]} value={record.values[title.id] ?? null} readOnly={readOnly} onChange={(value) => setValue(doc, record.id, title.id, value)} />
          ) : (
            <span className="records__empty">Untitled</span>
          )}
          {!readOnly && (
            <button type="button" className="checklist__remove" title="Remove" onClick={() => deleteRecord(doc, record.id)}>
              ✕
            </button>
          )}
        </div>
      ))}
      {records.length === 0 && readOnly && <p className="records__empty">Nothing here yet.</p>}
      {!readOnly && title && (
        <div className="checklist__row checklist__row--new">
          <textarea
            className="table__input"
            rows={1}
            value={draft}
            placeholder={`Add ${(title.name || 'one').toLowerCase()}`}
            aria-label={`Add ${title.name || 'one'}`}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={add}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                add()
              }
            }}
          />
        </div>
      )}
    </div>
  )
}

const UPCOMING_DAYS = 60

/** Every scheduled record's coming occurrences, forecast from its pattern, soonest first. */
function UpcomingList({ doc }: { doc: Y.Doc }) {
  useDocVersion(doc)
  const readOnly = useReadOnly()
  const fields = listFields(doc)
  const schedules = fields.filter((field) => field.kind === 'schedule')
  if (schedules.length === 0) return null

  const title = fields.find((field) => field.kind === 'text')
  const items = listRecords(doc).flatMap((record) =>
    schedules.flatMap((field) => {
      const value = record.values[field.id]
      const schedule = typeof value === 'string' ? parseSchedule(value) : null
      if (!schedule) return []
      const label = title && typeof record.values[title.id] === 'string' ? (record.values[title.id] as string) : ''
      const today = todayFor(schedule)
      return upcoming(schedule, listOutcomes(doc, field.id, record.id), today, addDays(today, UPCOMING_DAYS)).map(
        (item, index) => ({
          ...item,
          ...whenLabel(schedule, item.date),
          today,
          record: record.id,
          field: field.id,
          label: label || 'Untitled',
          first: index === 0,
        }),
      )
    }),
  )
  items.sort((a, b) => a.at - b.at)

  return (
    <section className="upcoming">
      <h2>Upcoming, next {UPCOMING_DAYS} days</h2>
      {items.length === 0 && <p className="records__empty">Nothing scheduled.</p>}
      <ul>
        {items.map((item) => (
          <li key={`${item.field}:${item.record}:${item.scheduled}`} className={item.overdue ? 'is-overdue' : ''}>
            <span className="upcoming__date">{item.text}</span>
            <span className="upcoming__label">{item.label}</span>
            {item.overdue && <span className="upcoming__note">overdue</span>}
            {item.projected && <span className="upcoming__note" title="Assumes the earlier ones are completed on time">estimated</span>}
            {item.first && !readOnly && (
              <button
                type="button"
                title="Mark done"
                onClick={() => setOutcome(doc, item.field, item.record, { scheduled: item.scheduled, state: 'done', on: item.today })}
              >
                ✓
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function ChoiceEditor({ doc, field }: { doc: Y.Doc; field: Field }) {
  useDocVersion(doc)
  const [draft, setDraft] = useState('')
  const choices = listChoices(doc, field.id)
  const add = () => {
    const name = draft.trim()
    if (name === '') return
    addChoice(doc, field.id, name)
    setDraft('')
  }
  return (
    <div className="records__choices">
      {choices.map((choice) => (
        <div key={choice.id} className="records__choice">
          <InlineText value={choice.name} onChange={(name) => renameChoice(doc, choice.id, name)} ariaLabel="Choice name" />
          <button type="button" title="Remove choice" onClick={() => deleteChoice(doc, choice.id)}>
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

function RelationCell({
  links,
  records,
  labelOf,
  readOnly,
  onAdd,
  onRemove,
}: {
  links: Link[]
  records: RecordItem[]
  labelOf: (id: string) => string
  readOnly: boolean
  onAdd: (to: string) => void
  onRemove: (to: string) => void
}) {
  const linked = new Set(links.map((link) => link.to))
  return (
    <span className="records__links">
      {links.map((link) => (
        <span
          key={link.to}
          className={`records__chip ${link.looped ? 'is-looped' : ''}`}
          title={link.looped ? 'This link is part of a loop, and this field allows none. Remove one of the links in the loop.' : undefined}
        >
          {link.looped && '⚠ '}
          {labelOf(link.to)}
          {!readOnly && (
            <button type="button" title="Remove link" onClick={() => onRemove(link.to)}>
              ✕
            </button>
          )}
        </span>
      ))}
      {!readOnly && (
        <select
          value=""
          aria-label="Add a link"
          onChange={(event) => {
            if (event.target.value === '') return
            try {
              onAdd(event.target.value)
            } catch (error) {
              // The layer refuses a link that would close a loop on a field that allows none.
              window.alert(error instanceof Error ? error.message : String(error))
            }
          }}
        >
          <option value="">+</option>
          {records
            .filter((record) => !linked.has(record.id))
            .map((record) => (
              <option key={record.id} value={record.id}>
                {labelOf(record.id)}
              </option>
            ))}
        </select>
      )}
    </span>
  )
}

/** Which list a calculated field reads, and whether it counts the items or adds up one of their numbers. */
export function CalculationEditor({ doc, field }: { doc: Y.Doc; field: Field }) {
  const lists = listFields(doc, field.parent, { includeHidden: true }).filter((other) => other.kind === 'list')
  const over = lists.find((list) => list.id === field.calc?.over)
  const numbers = over
    ? listFields(doc, over.id, { includeHidden: true }).filter((other) => other.kind === 'number' || other.kind === 'counter')
    : []
  if (lists.length === 0) return <p className="records__hint">Add a List field first; this field counts or adds up its items.</p>
  return (
    <div className="records__calculation">
      <select
        aria-label="List to read"
        value={over?.id ?? ''}
        onChange={(event) => {
          if (event.target.value !== '') setCalculation(doc, field.id, { over: event.target.value, sum: null })
        }}
      >
        {!over && <option value="">Pick a list</option>}
        {lists.map((list) => (
          <option key={list.id} value={list.id}>
            {list.name || 'Untitled'}
          </option>
        ))}
      </select>
      {over && (
        <select
          aria-label="What to work out"
          value={numbers.some((number) => number.id === field.calc?.sum) ? field.calc!.sum! : ''}
          onChange={(event) => setCalculation(doc, field.id, { over: over.id, sum: event.target.value === '' ? null : event.target.value })}
        >
          <option value="">Count the items</option>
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

function PersonCell({
  doc,
  name,
  value,
  readOnly,
  onChange,
}: {
  doc: Y.Doc
  name: string
  value: string | null
  readOnly: boolean
  onChange: (person: { id: string; name: string } | null) => void
}) {
  const members = useContext(Members)
  const gone = value !== null && !members.some((member) => member.userId === value)
  return (
    <select
      value={value ?? ''}
      disabled={readOnly}
      aria-label={name}
      onChange={(event) => {
        const member = members.find((each) => each.userId === event.target.value)
        onChange(member ? { id: member.userId, name: member.name } : null)
      }}
    >
      <option value="">—</option>
      {gone && <option value={value}>{personName(doc, members, value)}</option>}
      {members.map((member) => (
        <option key={member.userId} value={member.userId}>
          {member.name}
        </option>
      ))}
    </select>
  )
}

/** One record of another table, picked by name, with a way through to it. */
function ReferenceCell({
  doc,
  field,
  value,
  readOnly,
  onChange,
}: {
  doc: Y.Doc
  field: Field
  value: string | null
  readOnly: boolean
  onChange: (value: string | null) => void
}) {
  const open = useContext(OpenRecord)
  if (!field.target) return <span className="records__calculated">Not set up</span>
  const targets = levelRecords(doc, field.target.level)
  return (
    <span className="records__reference">
      <select aria-label={field.name || 'Reference'} value={value ?? ''} disabled={readOnly} onChange={(event) => onChange(event.target.value || null)}>
        <option value="">None</option>
        {targets.map((target) => (
          <option key={target.id} value={target.id}>
            {recordTitle(doc, target)}
          </option>
        ))}
      </select>
      {value !== null && (
        <button type="button" className="records__through" title="Open it" onClick={() => open(value)}>
          ›
        </button>
      )}
    </span>
  )
}

function CounterCell({ name, value, readOnly, onStep }: { name: string; value: number; readOnly: boolean; onStep: (by: number) => void }) {
  return (
    <span className="records__counter">
      {!readOnly && (
        <button type="button" aria-label={`Take one from ${name}`} onClick={() => onStep(-1)}>
          −
        </button>
      )}
      <span className="records__counter-value">{value}</span>
      {!readOnly && (
        <button type="button" aria-label={`Add one to ${name}`} onClick={() => onStep(1)}>
          +
        </button>
      )}
    </span>
  )
}

function ListCell({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="records__list-toggle" aria-expanded={open} onClick={onToggle}>
      {open ? '▾' : '▸'} {count === 1 ? '1 item' : `${count} items`}
    </button>
  )
}

function Cell({
  field,
  choices,
  value,
  readOnly,
  suggestions,
  naming = false,
  onChange,
}: {
  field: Field
  choices: Choice[]
  value: Value
  readOnly: boolean
  /** The box is what names the record: it says so while empty, and a record not yet named is ready to be typed into. */
  naming?: boolean
  /** Values to offer while typing in a text field. */
  suggestions?: string[]
  onChange: (value: Value) => void
}) {
  switch (field.kind) {
    case 'checkbox':
      return (
        <input
          type="checkbox"
          checked={value === true}
          disabled={readOnly}
          aria-label={field.name}
          onChange={(event) => onChange(event.target.checked ? true : null)}
        />
      )
    case 'date':
      return (
        <input
          type="date"
          className="table__input"
          value={typeof value === 'string' ? value : ''}
          disabled={readOnly}
          aria-label={field.name}
          onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}
        />
      )
    case 'choice':
      return (
        <select
          value={typeof value === 'string' ? value : ''}
          disabled={readOnly}
          aria-label={field.name}
          onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}
        >
          <option value="">—</option>
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.name || 'Untitled'}
            </option>
          ))}
        </select>
      )
    case 'number':
      return (
        <DraftInput
          label={field.name}
          value={typeof value === 'number' ? String(value) : ''}
          readOnly={readOnly}
          inputMode="decimal"
          parse={(text) => {
            const number = Number(text)
            return text.trim() !== '' && Number.isFinite(number) ? number : undefined
          }}
          onChange={onChange}
        />
      )
    case 'link': {
      const href = typeof value === 'string' ? value : ''
      return (
        <span className="records__link">
          <DraftInput
            label={field.name}
            value={href}
            readOnly={readOnly}
            inputMode="url"
            parse={(text) => toWebAddress(text)}
            onChange={onChange}
          />
          {href && (
            <a href={href} target="_blank" rel="noopener noreferrer" title="Open link">
              ↗
            </a>
          )}
        </span>
      )
    }
    default:
      return (
        <DraftInput
          label={field.name}
          value={typeof value === 'string' ? value : ''}
          readOnly={readOnly}
          suggestions={suggestions}
          // A box that offers suggestions cannot hold more than one line.
          lines={field.kind === 'text' && !suggestions}
          placeholder={naming ? field.name || 'Name' : undefined}
          focus={naming && (value === null || value === '')}
          parse={(text) => text}
          onChange={onChange}
        />
      )
  }
}

/**
 * A text box that writes on blur or Enter, not per keystroke, so a half-typed
 * number or address is never stored. Text that does not parse is discarded.
 */
function DraftInput({
  label,
  value,
  readOnly,
  inputMode,
  suggestions,
  lines = false,
  placeholder,
  focus = false,
  parse,
  onChange,
}: {
  placeholder?: string
  /** Start with the cursor in the box. */
  focus?: boolean
  label: string
  value: string
  readOnly: boolean
  inputMode?: 'decimal' | 'url'
  suggestions?: string[]
  /** The text may run over several lines: Shift+Enter starts a new one. */
  lines?: boolean
  parse: (text: string) => Value | undefined
  onChange: (value: Value) => void
}) {
  const [draft, setDraft] = useState(value)
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) setDraft(value)
  }, [value, focused])

  const commit = () => {
    setFocused(false)
    if (draft === value) return
    const parsed = draft.trim() === '' ? null : parse(draft)
    if (parsed === undefined) setDraft(value)
    else onChange(parsed)
  }

  const listId = useId()
  const editing = {
    className: 'table__input',
    value: draft,
    disabled: readOnly,
    placeholder,
    autoFocus: focus && !readOnly,
    'aria-label': label,
    onFocus: () => setFocused(true),
    onBlur: commit,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value),
    onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (event.key === 'Enter' && !(lines && event.shiftKey)) {
        event.preventDefault()
        event.currentTarget.blur()
      }
      if (event.key === 'Escape') {
        setDraft(value)
        event.currentTarget.blur()
      }
    },
  }
  // A textarea does not grow with its text, wrapped lines included, so its height is set from what it holds.
  const area = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    if (!area.current) return
    area.current.style.height = 'auto'
    area.current.style.height = `${area.current.scrollHeight + 2}px`
  }, [draft, lines])
  if (lines) return <textarea {...editing} ref={area} rows={1} />
  return (
    <>
      <input {...editing} inputMode={inputMode} list={suggestions ? listId : undefined} />
      {suggestions && (
        <datalist id={listId}>
          {suggestions.map((each) => (
            <option key={each} value={each} />
          ))}
        </datalist>
      )}
    </>
  )
}
