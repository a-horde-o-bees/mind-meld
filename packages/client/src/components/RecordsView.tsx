import { Fragment, createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import type * as Y from 'yjs'
import { updateItem } from '../collab/collection-index'
import { fragmentText } from '../collab/rich-text'
import { frameOf, recordTitle, type RowFrame } from '../collab/rows'
import { choicePrompt, deletePrompt } from '../lib/delete-prompt'
import { nest, type Nested } from '../lib/nest'
import { foldSavedViews, getScreen, hasShape, lensOn, recordScreenOf } from '../collab/screens'
import { blockText, blocksIn, getBlock, listBlocks, openingOn, recordBlockOf } from '../collab/blocks'
import { handedOn, refined, rowMatches, type ListScreen, type Passed, type RecordScreen } from '../lib/screen'
import { paint } from '../collab/colours'
import type { DocHandle } from '../collab/docs'
import { GLOW_MS, showIn, type Glow } from '../collab/highlights'
import { useGlows } from '../collab/hooks'
import { useLastEdit } from '../collab/last-edit'
import { ReadOnlyProvider, useReadOnly } from '../collab/read-only'
import { sameValue, useVersion, withGone } from '../collab/version'
import { diffWords } from '../lib/text-diff'
import {
  addChoice,
  addLink,
  addRecord,
  countBy,
  deleteChoice,
  lossOf,
  holds,
  calculationSources,
  deleteRecord,
  duplicates,
  getField,
  nameField,
  getRecord,
  inTable,
  levelRecords,
  listChoices,
  listFields,
  listOutcomes,
  listRecords,
  listTables,
  moveInOutline,
  moveShown,
  nests,
  rememberedName,
  removeLink,
  renameChoice,
  richText,
  setCalculation,
  setOutcome,
  setPerson,
  setValue,
  valuesOf,
  type Candidate,
  type Choice,
  type Field,
  type FieldKind,
  type RecordItem,
  type Value,
} from '../collab/records'
import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { DRAG_SENSORS } from '../lib/drag'
import { numberOf, type Numbering } from '../lib/numbering'
import { broken } from '../lib/rules'
import { BASIC, applyTemplate, iconAfter, type Template } from '../collab/templates'
import { listPeople, type Member } from '../lib/collections'
import { useChosenView } from '../lib/chosen-view'
import { useRoute } from '../lib/router'
import { useShaping } from '../lib/shaping'
import type { CollectionItem } from '../lib/types'
import { addDays, parseSchedule, todayFor, upcoming } from '../lib/schedule'
import { NO_SETTINGS, aggregate, filtered, nested, sorter, type Aggregate, type AggregateKind, type Filter, type Sort, type ViewSettings } from '../lib/view'
import { toWebAddress } from '../lib/web-address'
import { ConflictsBadge } from './ConflictsPanel'
import { DocMeta } from './DocMeta'
import { DocumentLinkCell } from './DocumentLinkCell'
import { RichTextEditor } from './RichTextEditor'
import { ScheduleCell, whenLabel } from './ScheduleCell'
import { InlineText, Menu, Sized } from './ui'
import { chosenLabel } from '../lib/sizing'
import { ShapePanel } from './ShapePanel'
import { ViewMenu } from './ViewMenu'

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
  link: 'URL',
  document: 'Document link',
  schedule: 'Schedule',
  counter: 'Counter',
  calculated: 'Calculated',
  person: 'Collection member',
  reference: 'Reference',
}

export const AGGREGATE_LABELS: Record<AggregateKind, string> = { sum: 'Total', count: 'Count', average: 'Average', min: 'Lowest', max: 'Highest' }

/** Who can open the collection this document is in: the people a person field picks from. */
const Members = createContext<Member[]>([])

/** Open a record as a page, or with null go back to the document's own records. */
const OpenRecord = createContext<(record: string | null) => void>(() => {})

/** Where a screen is opened: on a record, or narrowed to the records that hold these values. */
interface At {
  record?: string
  where?: Record<string, Value>
}

/** Open one of the document's screens as a page. */
const OpenScreen = createContext<(screen: string, at: At) => void>(() => {})

/** Delete a record, asking first when it takes with it something anyone filled in. Says whether it went. */
function removeRecord(doc: Y.Doc, record: RecordItem): boolean {
  const ask = deletePrompt(recordTitle(doc, record), lossOf(doc, { record: record.id }))
  if (ask !== null && !window.confirm(ask)) return false
  deleteRecord(doc, record.id)
  return true
}

function personName(doc: Y.Doc, members: Member[], id: string): string {
  return members.find((member) => member.userId === id)?.name ?? rememberedName(doc, id) ?? 'Former member'
}

export function RecordsView({ collectionId, item, handle, indexDoc }: Props) {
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
  const canShape = hasShape(doc) && !readOnly
  // Saved filters from before views held them become views of their own, once this device knows it has the whole document.
  const version = useDocVersion(doc)
  useEffect(() => {
    if (synced && !readOnly) foldSavedViews(doc)
  }, [synced, readOnly, doc, version])
  const [, navigate] = useRoute()
  const shaping = useShaping(item.id) && canShape

  return (
    <div className="doc">
      <div className="doc__body doc__body--table">
        <DocMeta editedAt={editedAt} handle={handle}>
          <ConflictsBadge doc={doc} readOnly={readOnly} />
          <ViewMenu doc={doc} documentId={item.id} canShape={canShape} onHome={() => navigate({ collectionId, type: item.type, id: item.id })} />
        </DocMeta>
        <div className="table__scroll">
          {shaping ? (
            <ShapePanel doc={doc} documentId={item.id} handle={handle} />
          ) : (
            <DocumentBody
              collectionId={collectionId}
              item={item}
              handle={handle}
              first={{ synced, onTemplate: (template) => updateItem(indexDoc, item.id, { icon: iconAfter(item.icon, template), base: template.base }) }}
            />
          )}
        </div>
      </div>
    </div>
  )
}

/** What a document that holds nothing yet shows: the starting shapes to choose from, once this device knows it has the whole document. */
function StartChooser({ doc, synced, onTemplate }: { doc: Y.Doc; synced: boolean; onTemplate: (template: Template) => void }) {
  if (!synced) return <div className="records__start">Checking for the latest version…</div>
  return (
    <div className="records__start">
      <p>Choose what this document is. Everything can be changed afterwards.</p>
      <div className="records__templates">
        {BASIC.map((template) => (
          <button
            key={template.key}
            type="button"
            onClick={() => {
              applyTemplate(doc, template)
              onTemplate(template)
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

/**
 * A document's screens, drawn from whichever copy of it the handle holds: the
 * live one, or one standing at an earlier version.
 */
export function DocumentBody({
  collectionId,
  item,
  handle,
  first,
}: {
  collectionId: string
  item: CollectionItem
  handle: DocHandle
  /** What an empty document needs to offer its starting shapes; left out where it must not offer them. */
  first?: { synced: boolean; onTemplate: (template: Template) => void }
}) {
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

  const doc = handle.doc
  useDocVersion(doc)
  const [route, navigate] = useRoute()
  const open = useCallback(
    (record: string | null) => navigate({ collectionId, type: item.type, id: item.id, ...(record ? { record } : {}) }),
    [navigate, collectionId, item.type, item.id],
  )
  const openScreen = useCallback(
    (screen: string, at: At) => navigate({ collectionId, type: item.type, id: item.id, screen, ...(at.record ? { record: at.record } : {}), ...(at.where ? { where: at.where } : {}) }),
    [navigate, collectionId, item.type, item.id],
  )
  // Several documents can be on screen at once, and the address names a record or a screen of only one of them.
  const here = route.collectionId === collectionId && route.id === item.id
  const opened = here && route.record ? getRecord(doc, route.record) : null
  // The view this device has chosen, read from whichever copy of the document is drawn: a version that lacks it shows its first.
  const chosen = useChosenView(item.id)
  const lens = lensOn(doc, chosen)
  const documentTitle = item.title || 'Untitled'
  // A document that holds blocks is drawn from them, and its screens are not.
  const drawn = listBlocks(doc).length > 0
  const opening = openingOn(doc, chosen)
  const readOnly = useReadOnly()
  // A document nobody has given a shape or a record offers its starting shapes, where it may: never on a copy standing at an earlier version.
  const blank = first !== undefined && !readOnly && !hasShape(doc) && listRecords(doc, null).length === 0
  const page = here && route.screen ? { screen: route.screen, where: route.where } : opened ? { screen: recordScreenOf(doc, opened.parent?.field ?? null, lens.id), where: undefined } : null
  const start = lens.start
  const named = here && route.record ? opened : undefined

  return (
    <Members.Provider value={members}>
      <OpenRecord.Provider value={open}>
        <OpenScreen.Provider value={openScreen}>
          {blank ? (
            <StartChooser doc={doc} synced={first.synced} onTemplate={first.onTemplate} />
          ) : drawn ? (
            page ? (
              <BlockPage handle={handle} id={here && route.screen ? route.screen : null} record={named} where={page.where} documentTitle={documentTitle} />
            ) : opening ? (
              <BlockBody key={opening.id} handle={handle} id={opening.id} />
            ) : (
              <p className="records__empty">This document opens on nothing yet: every block at its top is one a row opens.</p>
            )
          ) : page ? (
            <ScreenPage handle={handle} id={page.screen} record={named} where={page.where} documentTitle={documentTitle} />
          ) : start ? (
            <ScreenBody handle={handle} id={start} />
          ) : (
            <p className="records__empty">This view shows nothing yet. Add a page to it under Edit data model and views.</p>
          )}
        </OpenScreen.Provider>
      </OpenRecord.Provider>
      {!page && <UpcomingList doc={doc} />}
    </Members.Provider>
  )
}

/** What the document's own records are called beside its tables. */
export const OWN_RECORDS_NAME = 'Records'

/**
 * The fading mark over something another person just changed, in their colour
 * and, where asked, under their name. `exact` is false where the mark sits on
 * the nearest thing shown and not on what changed itself.
 */
function Lit({
  glow,
  named = false,
  exact = true,
  note,
  gone = false,
  part,
}: {
  glow: Glow | undefined
  named?: boolean
  exact?: boolean
  note?: string
  gone?: boolean
  /** Set where several marks side by side frame one thing, such as a table row across its cells: which part of the frame this one is. */
  part?: 'start' | 'middle' | 'end'
}) {
  const version = useVersion()
  if (!glow) return null
  const label = glow.author ? (note ? `${glow.author.name} · ${note}` : glow.author.name) : ''
  // At a version, the name on a changed field, or on a record or a field the changeset took away, opens the restoring of that change.
  const pick = version?.pick && exact && (gone || (glow.record !== null && glow.field !== null)) ? version.pick : null
  return (
    <span
      // A further change starts the fade again.
      key={glow.at}
      className={`lit${glow.author ? '' : ' lit--unnamed'}${part ? ` lit--part lit--${part}` : ''}`}
      // What a version's steps through its changes find them by.
      data-change={`${glow.record ?? ''}|${glow.field ?? ''}`}
      data-exact={exact ? '' : undefined}
      style={{ ...paint(glow.hue), animationDuration: `${GLOW_MS}ms`, animationDelay: `${glow.at - Date.now()}ms` } as CSSProperties}
    >
      {named && glow.author && pick ? (
        <button type="button" className="lit__tag lit__tag--pick" title="Restore change" onClick={() => pick(glow.record, glow.field)}>
          {label}
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1 3.5V1h2.5M6.5 1H9v2.5M9 6.5V9H6.5M3.5 9H1V6.5M1 1l2.6 2.6M9 1L6.4 3.6M9 9L6.4 6.4M1 9l2.6-2.6" />
          </svg>
        </button>
      ) : (
        named && glow.author && <span className="lit__tag">{label}</span>
      )}
    </span>
  )
}

/**
 * The mark on a part of the shape the version's changeset changed, or took away:
 * a field by its id, anything else by its key from `shape-diff.ts`. Draws
 * nothing on the live document.
 */
export function ShapeMark({ at, gone = false, note, part }: { at: string; gone?: boolean; note?: string; part?: 'start' | 'middle' | 'end' }) {
  const version = useVersion()
  if (!version || !(gone || version.changed.has(`|${at}`))) return null
  // Only a field that was removed can be put back from here.
  return <Lit glow={{ record: null, field: at, author: version.author, hue: version.hue, at: version.at }} named={part !== 'start' && part !== 'middle'} note={note} gone={gone && !at.includes('/')} part={part} />
}

/** What a changeset did to a field's shape, in a word or two for the name on its heading. */
export function shapeNote(was: Field | null, now: Field): string | undefined {
  if (!was) return 'added'
  if (was.kind !== now.kind) return `${KIND_LABELS[was.kind]} to ${KIND_LABELS[now.kind]}`
  if (was.name !== now.name) return 'renamed'
  return undefined
}

/** The mark a record's row carries: for a change to the record itself, or failing that to something in it. */
function glowOn(glows: ReadonlyMap<string, Glow>, record: string): Glow | undefined {
  return glows.get(`${record}|`) ?? [...glows.values()].find((glow) => glow.record === record)
}

/**
 * A record's value in one field. At a version, a value the changeset changed
 * shows what it was too: a text with its words marked, anything else with the
 * old value struck through above the new.
 */
function FieldValue({
  handle,
  field,
  record,
  readOnly,
  suggestions,
  gone = false,
}: {
  handle: DocHandle
  field: Field
  record: RecordItem
  readOnly: boolean
  suggestions?: string[]
  /** The record is one the version's changeset deleted, drawn from the copy that still holds it. */
  gone?: boolean
}) {
  const version = useVersion()
  const glows = useGlows(handle)
  const doc = handle.doc
  const rivals = gone ? undefined : record.conflicts?.[field.id]
  if (rivals) return <ConflictCell doc={doc} field={field} record={record} rivals={rivals} readOnly={readOnly} />
  const was = version && !gone && glows.has(`${record.id}|${field.id}`) ? getRecord(version.before, record.id) : null
  const changed = version && was && !sameValue(field, record.id, { doc: version.before, record: was }, { doc, record })
  if (changed && field.kind === 'text') {
    return <TextDiff before={String(was.values[field.id] ?? '')} after={String(record.values[field.id] ?? '')} />
  }
  return (
    <>
      {changed && (
        <span className="was">
          <ValueCell doc={version.before} field={field} record={was} readOnly />
        </span>
      )}
      <ValueCell doc={gone && version ? version.before : doc} field={field} record={record} readOnly={readOnly || gone} suggestions={suggestions} />
    </>
  )
}

/**
 * A field two or more people set without seeing each other's value. Every
 * value is shown and none stands as the record's until someone keeps one.
 */
function ConflictCell({ doc, field, record, rivals, readOnly }: { doc: Y.Doc; field: Field; record: RecordItem; rivals: Candidate[]; readOnly: boolean }) {
  return (
    <div className="records__conflict" role="group" aria-label={`${field.name}: edits in conflict`}>
      <span className="records__conflict-note" title="These were entered at the same time, each without seeing the other. Neither counts until one is kept.">
        ⚠ Edited at the same time{readOnly ? '' : '. Keep one:'}
      </span>
      {rivals.map((each, at) => (
        <div className="records__candidate" key={at}>
          <div className="records__candidate-value">
            {each.value === null ? <em>Empty</em> : <ValueCell doc={doc} field={field} record={{ ...record, values: { ...record.values, [field.id]: each.value } }} readOnly />}
          </div>
          {each.by !== null && <span className="records__candidate-by">{each.by}</span>}
          {!readOnly && (
            <button type="button" className="records__candidate-keep" aria-label={`Keep ${each.value === null ? 'it empty' : String(each.value)}`} onClick={() => setValue(doc, record.id, field.id, each.value)}>
              Keep
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

/**
 * A record's formatted text as a version's changeset left it, when it changed
 * it: the words it took out and put in, without their formatting. Anywhere
 * else, the text as its editor or preview draws it.
 */
function RichChange({ handle, record, field, children }: { handle: DocHandle; record: string; field: string; children: ReactNode }) {
  const version = useVersion()
  const glows = useGlows(handle)
  if (!version || !glows.has(`${record}|${field}`) || !getRecord(version.before, record)) return <>{children}</>
  return <TextDiff before={fragmentText(richText(version.before, record, field))} after={fragmentText(richText(handle.doc, record, field))} />
}

/** A text as a changeset left it, with what it took out struck through and what it put in highlighted. */
function TextDiff({ before, after }: { before: string; after: string }) {
  return (
    <div className="diff">
      {diffWords(before, after).map((stretch, index) =>
        stretch.kind === 'same' ? <Fragment key={index}>{stretch.text}</Fragment> : stretch.kind === 'added' ? <ins key={index}>{stretch.text}</ins> : <del key={index}>{stretch.text}</del>,
      )}
    </div>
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

const BACK_TITLE = 'These records point at each other in a circle, so it is drawn once and closes here.'

interface OutlineRow {
  record: Nested<RecordItem>
  depth: number
  /** Position among the records under the same one. */
  index: number
  /** Its place among its siblings at each depth, counted from 1 and ending with its own. */
  path: number[]
  siblings: Nested<RecordItem>[]
  /** The records already above this one that point at it: where a circle closes, each is named and not drawn again. */
  closing: Nested<RecordItem>[]
}

/** The records a block nests, flattened top to bottom for rendering as rows. */
function outline(records: Nested<RecordItem>[], compare?: (a: RecordItem, b: RecordItem) => number): OutlineRow[] {
  const under = new Map<string | null, Nested<RecordItem>[]>()
  const closing = new Map<string, Nested<RecordItem>[]>()
  const known = new Set(records.map((record) => record.id))
  for (const record of records) {
    // A group holds only some of the list, so a record whose parent sits elsewhere starts a branch here.
    const key = record.under !== null && known.has(record.under) ? record.under : null
    under.set(key, [...(under.get(key) ?? []), record])
    if (record.closes !== null) closing.set(record.closes, [...(closing.get(record.closes) ?? []), record])
  }
  if (compare) for (const siblings of under.values()) siblings.sort(compare)
  const rows: OutlineRow[] = []
  const walk = (parent: string | null, above: number[]) => {
    const siblings = under.get(parent) ?? []
    siblings.forEach((record, index) => {
      const path = [...above, index + 1]
      rows.push({ record, depth: above.length, index, path, siblings, closing: closing.get(record.id) ?? [] })
      walk(record.id, path)
    })
  }
  walk(null, [])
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

const NO_RECORDS: ReadonlySet<string> = new Set()

/** The comparison a view's own sort amounts to, or none where it has no sort. */
function sortOf(doc: Y.Doc, fields: Field[], sort: Sort[] | undefined): ((a: RecordItem, b: RecordItem) => number) | undefined {
  if (!sort || sort.length === 0) return undefined
  return sorter(sort, Object.fromEntries(fields.flatMap((field) => (valueOrder(doc, field) ? [[field.id, valueOrder(doc, field)!]] : []))))
}

const pointing = (records: RecordItem[], through?: Through) =>
  through ? records.filter((record) => Object.entries(through).every(([field, value]) => holds(record, field, value))) : records
const pointed = (through?: Through): Record<string, Value> => through ?? {}
const fixed = (through: Through | undefined, field: string | null) => field !== null && through !== undefined && field in through

function RecordsTable({
  handle,
  parent,
  through,
  columns,
  groupBy,
  sort,
  filters,
  aggregates,
  numbering,
  nestBy,
  search = false,
  opens,
  canAdd = true,
}: {
  handle: DocHandle
  parent: RecordItem['parent']
  through?: Through
  /** The fields shown, in this order. Left out, every field that is not hidden. */
  columns?: string[]
  /** The fields whose values gather the records, outermost first. */
  groupBy?: string[]
  /** Whether a box above the table narrows its rows to those that hold what is typed. */
  search?: boolean
  /** The record screen a row opens, in place of the first one of its table. */
  opens?: string
  /** The order the records are always drawn in. */
  sort?: Sort[]
  /** Tests the records shown must pass. */
  filters?: Filter[]
  /** What is worked out from a field under each group and under everything shown. */
  aggregates?: Aggregate[]
  numbering?: Numbering
  /** The reference field each record is drawn under the one it points at by. */
  nestBy?: string
  canAdd?: boolean
}) {
  const doc = handle.doc
  useDocVersion(doc)
  const readOnly = useReadOnly()
  const members = useContext(Members)
  const open = useContext(OpenRecord)
  const openScreen = useContext(OpenScreen)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [typed, setTyped] = useState('')

  const fieldParent = parent?.field ?? null
  const every = listFields(doc, fieldParent, { includeHidden: true })
  const records = pointing(listRecords(doc, parent), through)
  const version = useVersion()
  const listed = version ? withGone(records, pointing(listRecords(version.before, parent), through), (id) => getRecord(doc, id) !== null) : { records, gone: NO_RECORDS }
  // Under the record they all point at, gathering by that reference or showing it would say the same thing on every row.
  const groupFields = (groupBy ?? []).flatMap((id) => every.filter((field) => field.id === id && !fixed(through, id)))
  const own = { sorts: sort ?? [], filters: filters ?? [] }
  const settings: ViewSettings | null = own.sorts.length + own.filters.length > 0 ? { ...NO_SETTINGS, ...own } : null
  const visible = every.filter((field) => !field.hidden && !settings?.hide.includes(field.id) && !fixed(through, field.id))
  const fields = columns ? columns.flatMap((id) => visible.filter((field) => field.id === id)) : visible
  // Fields the version's changeset removed stand after those still here, drawn from the copy that holds them.
  const removed = version ? listFields(version.before, fieldParent).filter((field) => getField(doc, field.id) === null && !fixed(through, field.id)) : []
  const span = fields.length + removed.length + 1
  // Each field once, with everything worked out from it: "Cost: total 12, average 4".
  const totalled = every.filter((field) => (aggregates ?? []).some((each) => each.field === field.id))
  const totals = (rows: OutlineRow[]) =>
    totalled
      .map((field) => {
        const worked = (aggregates ?? []).filter((each) => each.field === field.id).map((each) => `${AGGREGATE_LABELS[each.kind].toLowerCase()} ${aggregate(rows.map((row) => row.record), field.id, each.kind) ?? '—'}`)
        return `${field.name || 'Untitled'}: ${worked.join(', ')}`
      })
      .join(' · ')
  const choiceOrder = Object.fromEntries(every.flatMap((field) => (valueOrder(doc, field) ? [[field.id, valueOrder(doc, field)!]] : [])))
  const nestField = every.find((field) => field.id === nestBy && nests(field) && !fixed(through, field.id))
  const tree = nest(listed.records, nestField?.id)
  const passing = settings ? filtered(tree, settings.filters, every) : tree
  const shown = search && typed.trim() !== '' ? passing.filter((record) => rowMatches(fields.flatMap((field) => frameOf(doc, field, record, (id) => personName(doc, members, id))?.parts ?? []), typed)) : passing
  const compare = settings && settings.sorts.length > 0 ? sorter(settings.sorts, choiceOrder) : undefined
  const sections: { label: string | null; values: Value[]; rows: OutlineRow[] }[] =
    groupFields.length > 0
      ? nested(shown, groupFields.map((field) => field.id), choiceOrder).map((group) => ({
          label: group.values.map((value, at) => groupLabel(doc, groupFields[at]!, value, members)).join(' › '),
          values: group.values,
          rows: outline(group.records, compare),
        }))
      : [{ label: null, values: [], rows: outline(shown, compare) }]
  // A record added under a heading takes what the heading stands for, where every part of it is something a record can simply be given.
  const startsWith = (values: Value[]) => (groupFields.every((field, at) => values[at] !== null && ['text', 'choice'].includes(field.kind)) ? Object.fromEntries(groupFields.map((field, at) => [field.id, values[at]!])) : null)
  // Names already typed for the field the records are gathered by, so one person's orders stay in one group.
  const named = groupFields.find((field) => field.kind === 'text')
  const suggested = named ? { field: named.id, values: valuesOf(doc, named.id) } : null
  const rows = sections.flatMap((section) => section.rows)
  const repeated = new Map(fields.filter((field) => field.unique).map((field) => [field.id, duplicates(records, field.id)]))
  const glows = useGlows(handle)
  const lit = showIn(glows, {
    holds: (id) => listed.records.some((record) => record.id === id),
    showsField: (id) => fields.some((field) => field.id === id),
    isOpen: (record, field) => expanded.has(`${record}:${field}`),
  })

  // Where the rows are sorted, gathered or searched, the order drawn is not the order stored, so there is no place to drop on.
  const draggable = !readOnly && !version && !compare && groupFields.length === 0 && !(search && typed.trim() !== '')

  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })

  return (
    <>
    {search && <SearchBox value={typed} onChange={setTyped} />}
    <DragDropProvider
      sensors={DRAG_SENSORS}
      onDragEnd={(event) => {
        const source = event.operation.source
        if (event.canceled || !isSortable(source) || source.sortable.index === source.sortable.initialIndex) return
        const shownIds = rows.map((row) => row.record.id)
        if (nestField) moveInOutline(doc, String(source.id), shownIds, source.sortable.index, nestField.id)
        else moveShown(doc, String(source.id), shownIds, source.sortable.index)
      }}
    >
    <table className={`table records ${parent ? 'records--nested' : ''}`}>
      <thead>
        <tr>
          {fields.map((field) => (
            <th key={field.id}>
              <Lit glow={lit.headings.get(field.id)} named note={version ? shapeNote(getField(version.before, field.id), field) : undefined} />
              <span className="table__header-name" title={field.description || undefined}>
                {field.name || 'Untitled'}
              </span>
            </th>
          ))}
          {version &&
            removed.map((field) => (
              <th key={field.id} className="is-lit is-gone">
                <Lit glow={{ record: null, field: field.id, author: version.author, hue: version.hue, at: version.at }} named gone />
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
                <th colSpan={span}>
                  {section.label} <span className="records__count">{section.rows.length}</span>
                  {totalled.length > 0 && <span className="records__totals">{totals(section.rows)}</span>}
                  {!readOnly && canAdd && startsWith(section.values) && (
                    <button
                      type="button"
                      className="records__new"
                      title={`Add to ${section.label}`}
                      onClick={() => addRecord(doc, { parent, values: { ...pointed(through), ...startsWith(section.values) } })}
                    >
                      + Add
                    </button>
                  )}
                </th>
              </tr>
            )}
        {section.rows.map(({ record, depth, index, path, siblings, closing }) => {
          // A record the changeset deleted is drawn from the copy that still holds it.
          const gone = version && listed.gone.has(record.id) ? version : null
          const source = gone ? gone.before : doc
          const rowGlow = gone ? { record: record.id, field: null, author: gone.author, hue: gone.hue, at: gone.at } : lit.rows.get(record.id)
          const rowExact = rowGlow?.record === record.id && rowGlow.field === null
          const was = version && !gone && rowExact ? getRecord(version.before, record.id) : null
          const moved = was && was.order !== record.order ? 'moved' : undefined
          return (
          <Fragment key={record.id}>
            <SortableTr id={record.id} index={rows.findIndex((row) => row.record.id === record.id)} fixed={!draggable} className={gone ? 'table__row is-gone' : 'table__row'}>
              {fields.map((field, column) => {
                const cellGlow = lit.cells.get(`${record.id}:${field.id}`)
                const wrong = gone ? null : broken(field, record.links?.[field.id]?.[0] ?? record.values[field.id])
                const unfit = gone ? undefined : record.unfit?.[field.id]
                return (
                <td
                  key={field.id}
                  className={
                    [
                      repeated.get(field.id)?.has(record.id) || wrong !== null || unfit !== undefined || (!gone && record.conflicts?.[field.id]) ? 'is-duplicate' : '',
                      rowGlow || lit.cells.has(`${record.id}:${field.id}`) ? 'is-lit' : '',
                    ]
                      .join(' ')
                      .trim() || undefined
                  }
                  title={wrong ?? (repeated.get(field.id)?.has(record.id) ? 'Another record has this value' : undefined)}
                  style={column === 0 ? { paddingLeft: 12 + depth * 20 } : undefined}
                >
                  <Lit glow={rowGlow} named={column === 0} exact={rowExact} note={moved} gone={gone !== null} part={column === 0 ? 'start' : 'middle'} />
                  <Lit glow={cellGlow} named exact={cellGlow?.record === record.id && cellGlow.field === field.id} />
                  <div className={column === 0 ? 'records__numbered' : 'records__cell'}>
                  {column === 0 && <Grip />}
                  {column === 0 && numbering && <span className="records__number">{numberOf(path, numbering)}</span>}
                  {field.kind === 'richtext' ? (
                    <RichChange handle={handle} record={record.id} field={field.id}>
                      <button
                        type="button"
                        className="records__list-toggle records__preview"
                        aria-expanded={expanded.has(`${record.id}:${field.id}`)}
                        onClick={() => toggle(`${record.id}:${field.id}`)}
                      >
                        {expanded.has(`${record.id}:${field.id}`) ? '▾' : '▸'}{' '}
                        {preview(richText(source, record.id, field.id)) || 'Empty'}
                      </button>
                    </RichChange>
                  ) : (
                    <FieldValue
                      handle={handle}
                      field={field}
                      record={record}
                      readOnly={readOnly}
                      suggestions={suggested?.field === field.id ? suggested.values : undefined}
                      gone={gone !== null}
                    />
                  )}
                  </div>
                  {unfit !== undefined && (
                    <span className="records__unfit" title={`Left from before this field became ${KIND_LABELS[field.kind].toLowerCase()}. Enter a value that fits, or discard it.`}>
                      ⚠ {String(unfit)}
                      {!readOnly && (
                        <button type="button" aria-label="Discard what does not fit" onClick={() => setValue(doc, record.id, field.id, null)}>
                          ✕
                        </button>
                      )}
                    </span>
                  )}
                </td>
                )
              })}
              {version &&
                removed.map((field) => {
                  const held = getRecord(version.before, record.id)
                  return (
                    <td key={field.id} className="is-gone">
                      {held && (field.kind === 'richtext' ? preview(richText(version.before, record.id, field.id)) : <ValueCell doc={version.before} field={field} record={held} readOnly />)}
                    </td>
                  )
                })}
              <td className={rowGlow ? 'records__tools is-lit' : 'records__tools'}>
                <Lit glow={rowGlow} exact={rowExact} part="end" />
                {!readOnly && (
                  <Menu label="⋯" title="Record actions" align="right">
                    {(close) => (
                      <>
                        {opens && (
                          <button type="button" onClick={() => { openScreen(opens, { record: record.id }); close() }}>
                            Open as a page
                          </button>
                        )}
                        {canAdd && nestField && (
                          <button type="button" onClick={() => { addRecord(doc, { parent, values: { ...pointed(through), [nestField.id]: record.id } }); close() }}>
                            Add under
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={index === 0 || compare !== undefined}
                          onClick={() => { moveShown(doc, record.id, siblings.map((each) => each.id), index - 1); close() }}
                        >
                          Move up
                        </button>
                        <button
                          type="button"
                          disabled={index === siblings.length - 1 || compare !== undefined}
                          onClick={() => { moveShown(doc, record.id, siblings.map((each) => each.id), index + 1); close() }}
                        >
                          Move down
                        </button>
                        {nestField && (
                          <button type="button" disabled={index === 0} onClick={() => { setValue(doc, record.id, nestField.id, siblings[index - 1]!.id); close() }}>
                            Indent
                          </button>
                        )}
                        {nestField && (
                          <button
                            type="button"
                            disabled={record.under === null && record.closes === null}
                            onClick={() => {
                              // A record a circle is drawn from is taken out of it; any other moves beside the one it was under.
                              const above = rows.find((row) => row.record.id === record.under)
                              setValue(doc, record.id, nestField.id, above?.record.under ?? null)
                              close()
                            }}
                          >
                            Outdent
                          </button>
                        )}
                        <button type="button" className="is-danger" onClick={() => { close(); removeRecord(doc, record) }}>
                          Delete
                        </button>
                      </>
                    )}
                  </Menu>
                )}
              </td>
            </SortableTr>
            {closing.map((back) => (
              <tr key={`back:${back.id}`} className="records__back">
                <td colSpan={span} style={{ paddingLeft: 12 + (depth + 1) * 20 }} title={BACK_TITLE}>
                  ↩ {recordTitle(doc, back) || 'Untitled'}
                </td>
              </tr>
            ))}
            {fields
              .filter((field) => !gone && field.kind === 'richtext' && expanded.has(`${record.id}:${field.id}`))
              .map((field) => (
                <tr key={field.id} className="records__nested-row">
                  <td colSpan={span}>
                    <div className="records__nested-label">{field.name || 'Untitled'}</div>
                    <div className="records__rich">
                      <RichTextEditor
                        fragment={richText(doc, record.id, field.id)}
                        handle={handle}
                        placeholder={field.name || 'Write here'}
                        compact
                      />
                    </div>
                  </td>
                </tr>
              ))}
          </Fragment>
          )
        })}
          </Fragment>
        ))}
        {totalled.length > 0 && (
          <tr className="table__group">
            <th colSpan={span}>
              All <span className="records__totals">{totals(rows)}</span>
            </th>
          </tr>
        )}
        {!readOnly && canAdd && (
          <tr>
            <td colSpan={span}>
              <button type="button" className="records__new" onClick={() => addRecord(doc, { parent, values: pointed(through) })}>
                + New
              </button>
            </td>
          </tr>
        )}
        {(readOnly || !canAdd) && rows.length === 0 && (
          <tr>
            <td colSpan={span} className="records__empty">
              {typed.trim() === '' ? 'Nothing here yet.' : 'Nothing matches.'}
            </td>
          </tr>
        )}
      </tbody>
    </table>
    </DragDropProvider>
    </>
  )
}

/** One record's value in a field whose kind is edited in place: everything but formatted text. */
function ValueCell({
  doc,
  field,
  record,
  readOnly,
  suggestions,
}: {
  doc: Y.Doc
  field: Field
  record: RecordItem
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
      if (field.several) {
        return <LinksCell doc={doc} field={field} held={record.links?.[field.id] ?? []} readOnly={readOnly} onAdd={(to) => addLink(doc, field.id, record.id, to)} onRemove={(to) => removeLink(doc, field.id, record.id, to)} />
      }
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

/** Whose records a screen of many shows: a table's or the document's own. Null when its table is gone. */
function parentFor(doc: Y.Doc, of: string | null): { parent: RecordItem['parent'] } | null {
  if (of === null) return { parent: null }
  return listTables(doc).some((table) => table.id === of) ? { parent: inTable(of) } : null
}

// A screen can hold itself through its tabs. Past this many deep nothing more is drawn.
const DEEPEST = 4

// The tab each tabs screen was left on, so coming back from a record lands where the person was.
const lastTab = new Map<string, string>()

/**
 * One screen drawn where it stands: as the document's start, as a tab, or on
 * a record's screen. `where` narrows it further than it narrows itself, and
 * `passed` is what the pages it stands inside say of filtering, order and
 * grouping.
 */
function ScreenBody({
  handle,
  id,
  where,
  passed,
  depth = 0,
}: {
  handle: DocHandle
  id: string
  where?: Through
  passed?: Passed
  depth?: number
}) {
  const doc = handle.doc
  useDocVersion(doc)
  const screen = getScreen(doc, id)
  const [tab, setTab] = useState(() => lastTab.get(`${doc.guid}:${id}`) ?? null)
  if (!screen || depth > DEEPEST) return <p className="records__empty">This view no longer exists.</p>
  if (screen.kind === 'tabs') {
    const held = screen.views.flatMap((each) => {
      const found = getScreen(doc, each)
      return found ? [{ id: each, name: found.name || 'Untitled' }] : []
    })
    const active = held.find((each) => each.id === tab) ?? held[0]
    return (
      <>
        <div className="records__tables" role="tablist" aria-label={screen.name || 'Views'}>
          {held.map((each) => (
            <button
              key={each.id}
              type="button"
              role="tab"
              aria-selected={each.id === active?.id}
              className={each.id === active?.id ? 'is-active' : ''}
              onClick={() => {
                lastTab.set(`${doc.guid}:${id}`, each.id)
                setTab(each.id)
              }}
            >
              {each.name}
            </button>
          ))}
        </div>
        {active ? <ScreenBody key={active.id} handle={handle} id={active.id} where={where} passed={handedOn(passed, screen)} depth={depth + 1} /> : <p className="records__empty">These tabs hold no views yet.</p>}
      </>
    )
  }
  // A record's screen is a page of its own; it has nothing to draw inside another.
  if (screen.kind === 'record') return null
  if (screen.kind === 'text') {
    if (!getRecord(doc, screen.record) || getField(doc, screen.field)?.kind !== 'richtext') return <p className="records__empty">This text no longer exists.</p>
    return (
      <div className="doc__text">
        <RichChange handle={handle} record={screen.record} field={screen.field}>
          <RichTextEditor fragment={richText(doc, screen.record, screen.field)} handle={handle} placeholder={screen.name || 'Write here'} plain={screen.plain} framed />
        </RichChange>
      </div>
    )
  }
  const found = parentFor(doc, screen.of)
  if (!found) return null
  const through = screen.where || where ? { ...screen.where, ...where } : undefined
  const carried = new Set(listFields(doc, found.parent?.field ?? null, { includeHidden: true }).map((field) => field.id))
  const { filters, sort, groupBy } = refined(passed, screen, (field) => carried.has(field))
  const body =
    screen.kind === 'table' ? (
      <RecordsTable handle={handle} parent={found.parent} through={through} columns={screen.columns} groupBy={groupBy} sort={sort} filters={filters} aggregates={screen.aggregates} numbering={screen.numbering} nestBy={screen.nestBy} search={screen.search} opens={screen.open} />
    ) : screen.kind === 'checklist' ? (
      <RecordChecklist handle={handle} parent={found.parent} through={through} tick={screen.tick} row={screen.row.map((item) => item.field)} sort={sort} filters={filters} search={screen.search} />
    ) : (
      <RecordList handle={handle} screen={{ ...screen, filters, sort, groupBy }} parent={found.parent} through={through} />
    )
  // A page set to only show is drawn as a document the reader cannot change is: every control that would change something is off.
  return screen.readOnly ? <ReadOnlyProvider value>{body}</ReadOnlyProvider> : body
}

/** The box above a page's records that narrows them to those holding what is typed. */
function SearchBox({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <label className="pages__search">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="M20 20l-3.5-3.5" />
      </svg>
      <input type="search" value={value} placeholder="Search" aria-label="Search this page" onChange={(event) => onChange(event.target.value)} />
    </label>
  )
}

/** What a row says in one field's room. */
function RowPart({ frame, title, gathered = false }: { frame: RowFrame | null; title: boolean; gathered?: boolean }) {
  if (title) return <span className="pages__title">{frame ? frame.parts.join(' ') : 'Untitled'}</span>
  return frame ? <Frame name={frame.name} parts={frame.parts} gathered={gathered} /> : null
}

/**
 * A list screen: one row for each record, or with `groupBy` one for each
 * value of that field, showing the fields the screen names and nothing else.
 * The first thing on a row is what it is called. A row opens the screen the
 * list names, and so does a new record, or a new name for a group, which
 * exists once it holds a record.
 */
function RecordList({ handle, screen, parent, through }: { handle: DocHandle; screen: ListScreen; parent: RecordItem['parent']; through?: Through }) {
  const doc = handle.doc
  useDocVersion(doc)
  const readOnly = useReadOnly()
  const members = useContext(Members)
  const open = useContext(OpenScreen)
  const fields = listFields(doc, parent?.field ?? null, { includeHidden: true })
  const fieldOf = (id: string) => fields.find((field) => field.id === id)
  const version = useVersion()
  const glows = useGlows(handle)
  const live = filtered(pointing(listRecords(doc, parent), through), screen.filters ?? [], fields)
  const { records, gone } = version ? withGone(live, pointing(listRecords(version.before, parent), through), (id) => getRecord(doc, id) !== null) : { records: live, gone: NO_RECORDS }
  const name = (id: string) => personName(doc, members, id)
  // Under what every record here already holds, a row for each of its values would be one row.
  const groupFields = (screen.groupBy ?? []).flatMap((id) => fields.filter((field) => field.id === id && !fixed(through, id)))
  const [draft, setDraft] = useState('')
  const target = screen.open
  const canAdd = !readOnly && target !== undefined
  const [typed, setTyped] = useState('')
  // What a row says of one record, for the search box to look through.
  const said = (record: RecordItem) =>
    screen.row.flatMap((item) => {
      const field = fieldOf(item.field)
      return field ? (frameOf(doc, field, record, name)?.parts ?? []) : []
    })
  const search = screen.search && <SearchBox value={typed} onChange={setTyped} />
  const nothing = typed.trim() === '' ? 'Nothing here yet.' : 'Nothing matches.'

  if (groupFields.length > 0) {
    const labels = (values: Value[]) => values.map((value, at) => groupLabel(doc, groupFields[at]!, value, members))
    const order = sortOf(doc, fields, screen.sort)
    // Kept empty, a group is there for every record the page could show, and the filters say only which of them its row shows.
    const passing = new Set(records.map((record) => record.id))
    const among = screen.emptyGroups ? pointing(listRecords(doc, parent), through) : records
    const groups = nested(order ? [...among].sort(order) : among, groupFields.map((field) => field.id), Object.fromEntries(groupFields.map((field) => [field.id, valueOrder(doc, field)])))
      .map((group) => (screen.emptyGroups ? { ...group, records: group.records.filter((record) => passing.has(record.id)) } : group))
      .filter(
      (group) => !screen.search || rowMatches([...labels(group.values), ...group.records.flatMap(said)], typed),
    )
    const openGroup = (values: Value[]) => target && open(target, { where: { ...through, ...Object.fromEntries(groupFields.map((field, at) => [field.id, values[at] ?? null])) } })
    // A group exists once it holds a record, so a new one is started by naming it, where one text field says what a group is.
    const groupField = groupFields[0]!
    const startable = canAdd && groupFields.length === 1 && groupField.kind === 'text'
    const startGroup = () => {
      const typed = draft.trim()
      setDraft('')
      if (typed !== '') openGroup([typed])
    }
    return (
      <div className="pages">
        {search}
        {groups.map((group) => {
          const parts = screen.row.map((item, at) => {
            const level = groupFields.findIndex((field) => field.id === item.field)
            if (level >= 0) {
              const by = groupFields[level]!
              return <RowPart key={at} title={at === 0} frame={{ field: by.id, name: by.name || 'Untitled', parts: [labels(group.values)[level]!] }} />
            }
            // A row stands for every record in its group, so a field the group is not gathered by is shown for each of them.
            const field = fieldOf(item.field)
            const gathered = field ? group.records.flatMap((record) => frameOf(doc, field, record, name)?.parts.join('\n') ?? []) : []
            return <RowPart key={at} title={at === 0} gathered frame={field && gathered.length > 0 ? { field: field.id, name: field.name || 'Untitled', parts: gathered } : null} />
          })
          return target ? (
            <button key={JSON.stringify(group.values)} type="button" className="pages__row" onClick={() => openGroup(group.values)}>
              {parts}
              <span className="pages__open" aria-hidden="true">
                ›
              </span>
            </button>
          ) : (
            <div key={JSON.stringify(group.values)} className="pages__row">
              {parts}
            </div>
          )
        })}
        {groups.length === 0 && (typed.trim() !== '' || !startable) && <p className="records__empty pages__empty">{nothing}</p>}
        {startable && (
          <input
            className="table__input pages__start"
            value={draft}
            placeholder={`Add ${(groupField.name || 'a group').toLowerCase()}`}
            aria-label={`Add ${groupField.name || 'a group'}`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                startGroup()
              }
            }}
          />
        )}
      </div>
    )
  }

  const found = screen.search ? records.filter((record) => rowMatches(said(record), typed)) : records
  return (
    <div className="pages">
      {search}
      {outline(nest(found, fields.find((field) => field.id === screen.nestBy && nests(field) && !fixed(through, field.id))?.id), sortOf(doc, fields, screen.sort)).map(({ record, depth, closing }) => {
        const left = version && gone.has(record.id) ? version : null
        const glow = left ? { record: record.id, field: null, author: left.author, hue: left.hue, at: left.at } : glowOn(glows, record.id)
        const parts = screen.row.map((item, at) => {
          const field = 'field' in item ? fieldOf(item.field) : undefined
          return <RowPart key={at} title={at === 0} frame={field && !fixed(through, field.id) ? frameOf(left ? left.before : doc, field, record, name) : null} />
        })
        const style = depth > 0 ? { paddingLeft: 12 + depth * 20 } : undefined
        // A row says what its record holds, but only the record's own screen shows a field itself.
        const mark = <Lit glow={glow} named exact={glow?.field === null} gone={left !== null} />
        const className = `pages__row${glow ? ' is-lit' : ''}${left ? ' is-gone' : ''}`
        const row =
          target && !left ? (
            <button type="button" className={className} style={style} onClick={() => open(target, { record: record.id })}>
              {mark}
              {parts}
              <span className="pages__open" aria-hidden="true">
                ›
              </span>
            </button>
          ) : (
            <div className={className} style={style}>
              {mark}
              {parts}
            </div>
          )
        return (
          <Fragment key={record.id}>
            {row}
            {closing.map((back) => (
              <div key={back.id} className="pages__row pages__back" style={{ paddingLeft: 12 + (depth + 1) * 20 }} title={BACK_TITLE}>
                ↩ {recordTitle(doc, back) || 'Untitled'}
              </div>
            ))}
          </Fragment>
        )
      })}
      {found.length === 0 && <p className="records__empty pages__empty">{nothing}</p>}
      {canAdd && (
        <button type="button" className="records__new" onClick={() => open(target, { record: addRecord(doc, { parent, values: pointed(through) }).id })}>
          + New
        </button>
      )}
    </div>
  )
}

/** A screen opened as a page of its own: one record on a record's screen, or a screen of many records under a heading that says which. */
function ScreenPage({
  handle,
  id,
  record,
  where,
  documentTitle,
}: {
  handle: DocHandle
  id: string
  /** The record the address names: undefined when it names none, null when it names one that is gone. */
  record: RecordItem | null | undefined
  where?: Through
  documentTitle: string
}) {
  const doc = handle.doc
  const members = useContext(Members)
  const open = useContext(OpenRecord)
  const screen = getScreen(doc, id)
  if (screen?.kind === 'record' && record) return <RecordPage handle={handle} record={record} screen={screen} documentTitle={documentTitle} />

  const narrowed = Object.entries(where ?? {}).flatMap(([fieldId, value]) => {
    const field = getField(doc, fieldId)
    return field ? [{ field, value }] : []
  })
  // What the records shown all point at leads back there; what else they share names the page.
  const pointedAt = narrowed.flatMap(({ field, value }) => (field.kind === 'reference' && typeof value === 'string' ? (getRecord(doc, value) ?? []) : []))
  const shared = narrowed.filter(({ field }) => field.kind !== 'reference').map(({ field, value }) => groupLabel(doc, field, value, members))
  const found = screen && screen.kind !== 'record' && record !== null
  const label = found ? shared.join(' · ') || screen.name || 'Untitled' : 'Not found'
  return (
    <article className="page">
      <nav className="page__crumbs" aria-label="Where this is">
        <button type="button" onClick={() => open(null)}>
          {documentTitle}
        </button>
        {[...pointedAt, ...(record ? [record] : [])].map((each) => (
          <Fragment key={each.id}>
            <span aria-hidden="true">›</span>
            <button type="button" onClick={() => open(each.id)}>
              {recordTitle(doc, each)}
            </button>
          </Fragment>
        ))}
        <span aria-hidden="true">›</span>
        <span aria-current="page">{label}</span>
      </nav>
      {found && (
        <>
          <h2 className="page__heading">{label}</h2>
          <ScreenBody handle={handle} id={id} where={where} />
        </>
      )}
    </article>
  )
}

/** A record opened as a page: where it is, what can be done with it, and under that whatever lays it out. */
function RecordFrame({ handle, record, documentTitle, children }: { handle: DocHandle; record: RecordItem; documentTitle: string; children: ReactNode }) {
  const doc = handle.doc
  const readOnly = useReadOnly()
  const glows = useGlows(handle)
  const open = useContext(OpenRecord)

  const above: RecordItem[] = []
  for (let at = record.parent && getRecord(doc, record.parent.record); at; at = at.parent && getRecord(doc, at.parent.record)) {
    above.unshift(at)
  }
  const back = above[above.length - 1]?.id ?? null

  return (
    <article className={glows.has(`${record.id}|`) ? 'page is-lit' : 'page'}>
      <Lit glow={glows.get(`${record.id}|`)} named />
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
                  if (removeRecord(doc, record)) open(back)
                }}
              >
                Delete
              </button>
            )}
          </Menu>
        )}
      </nav>
      {children}
    </article>
  )
}

/** One field of one record where a record is laid out: its name, and its value to read and change. The field the record is named by stands as the heading. */
function FieldRow({ handle, record, field }: { handle: DocHandle; record: RecordItem; field: Field }) {
  const doc = handle.doc
  const readOnly = useReadOnly()
  const version = useVersion()
  const glows = useGlows(handle)
  const title = nameField(doc, record.parent?.field ?? null)
  return (
    <div className={`page__field${field.id === title?.id ? ' page__field--title' : ''}${glows.has(`${record.id}|${field.id}`) ? ' is-lit' : ''}`}>
      <Lit glow={glows.get(`${record.id}|${field.id}`)} named />
      {field.id !== title?.id && <div className="page__label">{field.name || 'Untitled'}</div>}
      {field.kind === 'richtext' ? (
        <RichChange handle={handle} record={record.id} field={field.id}>
          <div className="records__rich">
            <RichTextEditor fragment={richText(doc, record.id, field.id)} handle={handle} placeholder={field.name || 'Write here'} compact />
          </div>
        </RichChange>
      ) : field.id === title?.id && !version ? (
        <Cell field={field} choices={[]} value={record.values[field.id] ?? null} readOnly={readOnly} naming onChange={(value) => setValue(doc, record.id, field.id, value)} />
      ) : (
        <FieldValue handle={handle} field={field} record={record} readOnly={readOnly} />
      )}
    </div>
  )
}

/** One record on a record screen: the fields and the other screens that screen names, in its order. */
function RecordPage({ handle, record, screen, documentTitle }: { handle: DocHandle; record: RecordItem; screen: RecordScreen; documentTitle: string }) {
  const doc = handle.doc
  const fields = listFields(doc, record.parent?.field ?? null, { includeHidden: true })
  return (
    <RecordFrame handle={handle} record={record} documentTitle={documentTitle}>
      {screen.show.map((item, at) => {
        if ('view' in item) {
          const where = Object.fromEntries(Object.entries(item.where ?? {}).map(([field, value]) => [field, typeof value === 'object' && value !== null ? record.id : value]))
          return (
            <section key={at} className="page__section">
              <h3>{getScreen(doc, item.view)?.name || 'Untitled'}</h3>
              <ScreenBody handle={handle} id={item.view} where={where} passed={screen} />
            </section>
          )
        }
        const field = fields.find((each) => each.id === item.field)
        return field ? <FieldRow key={at} handle={handle} record={record} field={field} /> : null
      })}
    </RecordFrame>
  )
}

/**
 * One block drawn where it stands: as what the document opens on, inside a
 * block that holds it, or as the page a row opened. `record` is the record the
 * nearest record block around it lays out, `passed` what the blocks around it
 * say of filtering, order and grouping, and `where` what the group whose row
 * opened it shares.
 */
function BlockBody({
  handle,
  id,
  record,
  where,
  passed,
  headed = false,
  depth = 0,
}: {
  handle: DocHandle
  id: string
  record?: RecordItem
  where?: Through
  passed?: Passed
  /** Inside a block that lays others out one under another: a block over records stands under its name. */
  headed?: boolean
  depth?: number
}) {
  const doc = handle.doc
  useDocVersion(doc)
  const block = getBlock(doc, id)
  const [tab, setTab] = useState(() => lastTab.get(`${doc.guid}:${id}`) ?? null)
  const version = useVersion()
  if (!block || depth > DEEPEST) return <p className="records__empty">This block no longer exists.</p>

  if (block.kind === 'field') {
    const field = getField(doc, block.field)
    if (!record || !field || field.parent !== (record.parent?.field ?? null)) return null
    const row = <FieldRow handle={handle} record={record} field={field} />
    return block.readOnly ? <ReadOnlyProvider value>{row}</ReadOnlyProvider> : row
  }

  if (block.kind === 'text') {
    const words = blockText(doc, id)
    // Fixed wording nobody has written yet leaves no gap where it will stand.
    if (!block.editable && words.length === 0) return null
    const frame = `${headed ? 'blocks__text' : 'doc__text'}${block.editable ? '' : ' blocks__text--fixed'}`
    // At a version, words the changeset changed are shown as what went and what came.
    const before = version && getBlock(version.before, id)?.kind === 'text' ? fragmentText(blockText(version.before, id)) : null
    if (before !== null && before !== fragmentText(words)) {
      return (
        <div className={frame}>
          <TextDiff before={before} after={fragmentText(words)} />
        </div>
      )
    }
    const editor = <RichTextEditor fragment={words} handle={handle} placeholder={block.name || 'Write here'} plain={block.plain} framed />
    // Wording that is not typed while the document is used reads as part of the page: no toolbar, no box, and nothing to type into.
    return <div className={frame}>{block.editable ? editor : <ReadOnlyProvider value>{editor}</ReadOnlyProvider>}</div>
  }

  if (block.kind === 'tabs' || block.kind === 'stack' || block.kind === 'record') {
    // A record block lays out the record it is handed, and without one has nothing to lay out.
    if (block.kind === 'record' && (!record || block.of !== record.parent?.field)) return null
    const held = blocksIn(doc, id)
    const inner = { handle, record, passed: handedOn(passed, block), depth: depth + 1 }
    const heading = block.kind !== 'record' && block.heading ? <h3 className="blocks__heading">{block.heading}</h3> : null
    if (block.kind !== 'tabs') {
      const stacked = held.map((each) => <BlockBody key={each.id} id={each.id} headed {...inner} />)
      // A record's blocks stand straight on its page; a stack keeps its own together under its heading.
      return block.kind === 'record' ? (
        <>{stacked}</>
      ) : (
        <div className="blocks__stack">
          {heading}
          {stacked}
        </div>
      )
    }
    const active = held.find((each) => each.id === tab) ?? held[0]
    return (
      <>
        {heading}
        <div className="records__tables" role="tablist" aria-label={block.name || 'Tabs'}>
          {held.map((each) => (
            <button
              key={each.id}
              type="button"
              role="tab"
              aria-selected={each.id === active?.id}
              className={each.id === active?.id ? 'is-active' : ''}
              onClick={() => {
                lastTab.set(`${doc.guid}:${id}`, each.id)
                setTab(each.id)
              }}
            >
              {each.name || 'Untitled'}
            </button>
          ))}
        </div>
        {active ? <BlockBody key={active.id} id={active.id} {...inner} /> : <p className="records__empty">These tabs hold no blocks yet.</p>}
      </>
    )
  }

  if (!listTables(doc).some((table) => table.id === block.of)) return null
  // Wired through a reference to the record it is handed, it shows nothing where it is handed none.
  if (block.through && !record) return null
  const parent = inTable(block.of)
  const narrowed = { ...where, ...(block.through && record ? { [block.through]: record.id } : {}) }
  const through = Object.keys(narrowed).length > 0 ? narrowed : undefined
  const every = listFields(doc, block.of, { includeHidden: true })
  const carried = new Set(every.map((field) => field.id))
  const { filters, sort, groupBy } = refined(passed, block, (field) => carried.has(field))
  const shown = block.fields === 'all' ? every.filter((field) => !field.hidden).map((field) => field.id) : block.fields
  const body =
    block.kind === 'table' ? (
      <RecordsTable handle={handle} parent={parent} through={through} columns={block.fields === 'all' ? undefined : block.fields} groupBy={groupBy} sort={sort} filters={filters} aggregates={block.aggregates} nestBy={block.nestBy} search={block.search} opens={block.opens} />
    ) : block.tick ? (
      <RecordChecklist handle={handle} parent={parent} through={through} tick={block.tick} row={shown} sort={sort} filters={filters} search={block.search} />
    ) : (
      <RecordList
        handle={handle}
        parent={parent}
        through={through}
        screen={{ kind: 'list', name: block.name, of: block.of, row: shown.map((field) => ({ field })), filters, sort, groupBy, ...(block.emptyGroups ? { emptyGroups: true } : {}), ...(block.opens ? { open: block.opens } : {}), ...(block.nestBy ? { nestBy: block.nestBy } : {}), ...(block.search ? { search: true } : {}) }}
      />
    )
  // A block set to only show is drawn as a document the reader cannot change is: every control that would change something is off.
  const guarded = block.readOnly ? <ReadOnlyProvider value>{body}</ReadOnlyProvider> : body
  return headed ? (
    <section className="page__section">
      {block.name !== '' && <h3>{block.name}</h3>}
      {guarded}
    </section>
  ) : (
    guarded
  )
}

/**
 * A block opened as a page of its own: the record block a row opened, laying
 * out that row's record, or a block of many records under a heading that says
 * which. A record that nothing says how to show, reached through a reference
 * to it, is laid out by the first record block of its table, and where its
 * table has none, as every field it has.
 */
function BlockPage({
  handle,
  id,
  record,
  where,
  documentTitle,
}: {
  handle: DocHandle
  /** The block the address names, or null when it names only a record. */
  id: string | null
  /** The record the address names: undefined when it names none, null when it names one that is gone. */
  record: RecordItem | null | undefined
  where?: Through
  documentTitle: string
}) {
  const doc = handle.doc
  const members = useContext(Members)
  const open = useContext(OpenRecord)
  const table = record?.parent?.field ?? null
  const block = id !== null ? getBlock(doc, id) : table !== null ? recordBlockOf(doc, table) : null
  if (record && block?.kind === 'record' && block.of === table) {
    return (
      <RecordFrame handle={handle} record={record} documentTitle={documentTitle}>
        <BlockBody handle={handle} id={block.id} record={record} />
      </RecordFrame>
    )
  }
  if (record && id === null) {
    return (
      <RecordFrame handle={handle} record={record} documentTitle={documentTitle}>
        {listFields(doc, table).map((field) => (
          <FieldRow key={field.id} handle={handle} record={record} field={field} />
        ))}
      </RecordFrame>
    )
  }

  const many = block && (block.kind === 'table' || block.kind === 'list') ? block : null
  // Opened from a row of the table it shows, a block that nests shows what stands under that row's record.
  const under = many?.nestBy && record ? { ...where, [many.nestBy]: record.id } : where
  const narrowed = Object.entries(where ?? {}).flatMap(([fieldId, value]) => {
    const field = getField(doc, fieldId)
    return field ? [{ field, value }] : []
  })
  // What the records shown all point at leads back there; what else they share names the page.
  const pointedAt = narrowed.flatMap(({ field, value }) => (field.kind === 'reference' && typeof value === 'string' ? (getRecord(doc, value) ?? []) : []))
  const shared = narrowed.filter(({ field }) => field.kind !== 'reference').map(({ field, value }) => groupLabel(doc, field, value, members))
  const found = many !== null && record !== null
  const label = found ? shared.join(' · ') || many.name || 'Untitled' : 'Not found'
  return (
    <article className="page">
      <nav className="page__crumbs" aria-label="Where this is">
        <button type="button" onClick={() => open(null)}>
          {documentTitle}
        </button>
        {[...pointedAt, ...(record ? [record] : [])].map((each) => (
          <Fragment key={each.id}>
            <span aria-hidden="true">›</span>
            <button type="button" onClick={() => open(each.id)}>
              {recordTitle(doc, each)}
            </button>
          </Fragment>
        ))}
        <span aria-hidden="true">›</span>
        <span aria-current="page">{label}</span>
      </nav>
      {found && (
        <>
          <h2 className="page__heading">{label}</h2>
          <BlockBody handle={handle} id={many.id} where={under} />
        </>
      )}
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

/** A checklist screen: each record as the fields the screen names, the first edited as its name, with the screen's checkbox to tick it off. */
// Where a row's grip attaches, handed down to wherever in the row the grip is drawn. Null where the row stays put.
const GripRef = createContext<((element: Element | null) => void) | null>(null)

function Grip() {
  const handleRef = useContext(GripRef)
  if (!handleRef) return null
  return (
    <button type="button" className="checklist__grip" ref={handleRef} title="Drag to reorder" aria-label="Drag to reorder">
      ⠿
    </button>
  )
}

/** A table row that is dragged to a new place by the grip in its first cell. */
function SortableTr({ id, index, fixed, className, children }: { id: string; index: number; fixed: boolean; className: string; children: ReactNode }) {
  const { ref, handleRef, isDragSource } = useSortable({ id, index, disabled: fixed })
  return (
    <GripRef.Provider value={fixed ? null : handleRef}>
      <tr ref={ref} className={isDragSource ? `${className} is-dragging` : className}>
        {children}
      </tr>
    </GripRef.Provider>
  )
}

/** A row that is dragged to a new place by its grip. `fixed` leaves it where it is, with no grip. */
function SortableRow({ id, index, fixed, className, children }: { id: string; index: number; fixed: boolean; className: string; children: ReactNode }) {
  const { ref, handleRef, isDragSource } = useSortable({ id, index, disabled: fixed })
  return (
    <div ref={ref} className={isDragSource ? `${className} is-dragging` : className}>
      {!fixed && (
        <button type="button" className="checklist__grip" ref={handleRef} title="Drag to reorder" aria-label="Drag to reorder">
          ⠿
        </button>
      )}
      {children}
    </div>
  )
}

function RecordChecklist({ handle, parent, through, tick: tickId, row, sort, filters, search = false }: { handle: DocHandle; parent: RecordItem['parent']; through?: Through; tick?: string; row: string[]; sort?: Sort[]; filters?: Filter[]; search?: boolean }) {
  const doc = handle.doc
  useDocVersion(doc)
  const readOnly = useReadOnly()
  const fields = listFields(doc, parent?.field ?? null, { includeHidden: true })
  const [title, ...rest] = row.flatMap((id) => fields.filter((field) => field.id === id && !fixed(through, id)))
  const tick = fields.find((field) => field.id === tickId && field.kind === 'checkbox')
  const version = useVersion()
  const glows = useGlows(handle)
  const sorted = sortOf(doc, fields, sort)
  const live = filtered(pointing(listRecords(doc, parent), through), filters ?? [], fields)
  const listed = version ? withGone(live, pointing(listRecords(version.before, parent), through), (id) => getRecord(doc, id) !== null) : { records: live, gone: NO_RECORDS }
  const gone = listed.gone
  const members = useContext(Members)
  const [sought, setSought] = useState('')
  const said = (record: RecordItem) => [title, ...rest].flatMap((field) => (field ? (frameOf(doc, field, record, (id) => personName(doc, members, id))?.parts ?? []) : []))
  const found = search && sought.trim() !== '' ? listed.records.filter((record) => rowMatches(said(record), sought)) : listed.records
  const records = sorted ? [...found].sort(sorted) : found
  const drawn = new Set([title, ...rest, tick].flatMap((field) => field?.id ?? []))
  const [draft, setDraft] = useState('')
  const typed = title?.kind === 'text' && !readOnly
  const add = () => {
    const text = draft.trim()
    if (text === '' || !title) return
    addRecord(doc, { parent, values: { ...pointed(through), [title.id]: text } })
    setDraft('')
  }

  return (
    <DragDropProvider
      sensors={DRAG_SENSORS}
      onDragEnd={(event) => {
        const source = event.operation.source
        if (event.canceled || !isSortable(source) || source.sortable.index === source.sortable.initialIndex) return
        moveShown(doc, String(source.id), records.map((record) => record.id), source.sortable.index)
      }}
    >
    <div className="checklist">
      {search && <SearchBox value={sought} onChange={setSought} />}
      {records.map((record, at) => {
        const left = version && gone.has(record.id) ? version : null
        const glow = left ? { record: record.id, field: null, author: left.author, hue: left.hue, at: left.at } : glowOn(glows, record.id)
        return (
        <SortableRow key={record.id} id={record.id} index={at} fixed={readOnly || version !== null || sorted !== undefined || sought.trim() !== ''} className={`checklist__row${tick && record.values[tick.id] === true ? ' is-ticked' : ''}${glow ? ' is-lit' : ''}${left ? ' is-gone' : ''}`}>
          <Lit glow={glow} named exact={glow?.field === null || (glow !== undefined && glow.field !== null && drawn.has(glow.field))} gone={left !== null} />
          {tick && (
            <input
              type="checkbox"
              checked={record.values[tick.id] === true}
              disabled={readOnly}
              aria-label={`${tick.name || 'Ticked'}: ${recordTitle(left ? left.before : doc, record)}`}
              onChange={(event) => setValue(doc, record.id, tick.id, event.target.checked ? true : null)}
            />
          )}
          {title ? <FieldValue handle={handle} field={title} record={record} readOnly={readOnly} gone={left !== null} /> : <span className="records__empty">Untitled</span>}
          {rest.map((field) => (
            <FieldValue key={field.id} handle={handle} field={field} record={record} readOnly={readOnly} gone={left !== null} />
          ))}
          {!readOnly && (
            <button type="button" className="checklist__remove" title="Remove" onClick={() => removeRecord(doc, record)}>
              ✕
            </button>
          )}
        </SortableRow>
        )
      })}
      {records.length === 0 && (!typed || sought.trim() !== '') && <p className="records__empty">{sought.trim() === '' ? 'Nothing here yet.' : 'Nothing matches.'}</p>}
      {typed && (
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
    </DragDropProvider>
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
          <button
            type="button"
            title="Remove choice"
            onClick={() => {
              const ask = choicePrompt(choice.name || 'Untitled', lossOf(doc, { choice: choice.id }))
              if (ask === null || window.confirm(ask)) deleteChoice(doc, choice.id)
            }}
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

/** Every record a reference field that holds several points at, each opened by its name and taken away by its ✕, with the rest of the table it points at to add from. */
function LinksCell({ doc, field, held, readOnly, onAdd, onRemove }: { doc: Y.Doc; field: Field; held: string[]; readOnly: boolean; onAdd: (to: string) => void; onRemove: (to: string) => void }) {
  const open = useContext(OpenRecord)
  if (!field.target) return <span className="records__calculated">Not set up</span>
  const targets = levelRecords(doc, field.target.level)
  const labelOf = (id: string) => {
    const target = targets.find((each) => each.id === id)
    return target ? recordTitle(doc, target) : 'Untitled'
  }
  return (
    <span className="records__links">
      {held.map((to) => (
        <span key={to} className="records__chip">
          <button type="button" title="Open it" onClick={() => open(to)}>
            {labelOf(to)}
          </button>
          {!readOnly && (
            <button type="button" title="Remove" aria-label={`Remove ${labelOf(to)}`} onClick={() => onRemove(to)}>
              ✕
            </button>
          )}
        </span>
      ))}
      {!readOnly && (
        <select value="" aria-label={`Add to ${field.name || 'Reference'}`} onChange={(event) => event.target.value !== '' && onAdd(event.target.value)}>
          <option value="">+</option>
          {targets
            .filter((target) => !held.includes(target.id))
            .map((target) => (
              <option key={target.id} value={target.id}>
                {recordTitle(doc, target)}
              </option>
            ))}
        </select>
      )}
    </span>
  )
}

/** Which records a calculated field reads, and whether it counts them or adds up one of their numbers. */
export function CalculationEditor({ doc, field }: { doc: Y.Doc; field: Field }) {
  const sources = calculationSources(doc, field.parent)
  const over = sources.find((source) => source.id === field.calc?.over)
  const numbers = over ? listFields(doc, over.parent, { includeHidden: true }).filter((other) => other.kind === 'number' || other.kind === 'counter') : []
  const label = (source: Field) => `${source.parent === null ? OWN_RECORDS_NAME : listTables(doc).find((table) => table.id === source.parent)?.name || 'Untitled'}, by ${source.name || 'Untitled'}`
  if (sources.length === 0) return <p className="records__hint">Nothing points at these records yet. Add a reference field to another table that points here; this field counts or adds up the records that do.</p>
  return (
    <div className="records__calculation">
      <select
        aria-label="Records to read"
        value={over?.id ?? ''}
        onChange={(event) => {
          if (event.target.value !== '') setCalculation(doc, field.id, { over: event.target.value, sum: null })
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
          onChange={(event) => setCalculation(doc, field.id, { over: over.id, sum: event.target.value === '' ? null : event.target.value })}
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
    <Sized kind="choice" text={value === null ? '—' : personName(doc, members, value)}>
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
    </Sized>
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
      <Sized kind="choice" text={chosenLabel(targets.map((target) => ({ value: target.id, label: recordTitle(doc, target) })), value, 'None')}>
        <select aria-label={field.name || 'Reference'} value={value ?? ''} disabled={readOnly} onChange={(event) => onChange(event.target.value || null)}>
          <option value="">None</option>
          {targets.map((target) => (
            <option key={target.id} value={target.id}>
              {recordTitle(doc, target)}
            </option>
          ))}
        </select>
      </Sized>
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
        <Sized kind="choice" text={chosenLabel(choices.map((choice) => ({ value: choice.id, label: choice.name || 'Untitled' })), value, '—')}>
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
        </Sized>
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
  const shown = draft === '' ? (placeholder ?? '') : draft
  if (lines)
    return (
      <Sized text={shown}>
        <textarea {...editing} ref={area} rows={1} />
      </Sized>
    )
  return (
    <>
      <Sized text={shown} kind={inputMode === 'decimal' ? 'number' : 'text'}>
        <input {...editing} inputMode={inputMode} list={suggestions ? listId : undefined} />
      </Sized>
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
