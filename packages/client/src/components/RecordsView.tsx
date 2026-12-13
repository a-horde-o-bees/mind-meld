import { Fragment, createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import type * as Y from 'yjs'
import { contentsOf } from '../collab/contents'
import { fragmentText } from '@mind-meld/core/collab/rich-text'
import type { RowFrame } from '@mind-meld/core/collab/rows'
import { question } from '@mind-meld/core/lib/delete-prompt'
import { below, level, nest, outline, type OutlineRow } from '@mind-meld/core/lib/nest'
import { blockText, hasStructure, type Block } from '@mind-meld/core/collab/blocks'
import { blocksIn, openingBlocks, openingOn, recordBlockOf } from '@mind-meld/core/collab/structure-source'
import { HOLDERS, UPCOMING_DAYS, handedOn, refined, rowActions, rowMatches, topOf, type Passed } from '@mind-meld/core/lib/block'
import { changeAsking, channelOf, type Change, type Channel } from '@mind-meld/core/collab/channel'
import { OperationError, type ReadRecord } from '@mind-meld/core/collab/operations'
import { readingOf, type Reading } from '@mind-meld/core/collab/reading'
import { nobody, paint } from '../collab/colours'
import { UNKNOWN_NAME } from '@mind-meld/core/lib/writers'
import { contextFor, type DocHandle } from '../collab/docs'
import { GLOW_MS, showIn, type Glow } from '../collab/highlights'
import { useGlows } from '../collab/hooks'
import { useLastEdit } from '../collab/last-edit'
import { useRefusing } from '../collab/fullness'
import { ReadOnlyProvider, useReadOnly } from '../collab/read-only'
import { movedAmong, sameValue, useVersion, withGone, type Side, type Version } from '../collab/version'
import { addable } from '../lib/fullness'
import { diffWords } from '../lib/text-diff'
import {
  holds,
  duplicates,
  inTable,
  listRecords,
  nests,
  rememberedName,
  richText,
  type Candidate,
  type Choice,
  type Field,
  type FieldKind,
  type RecordItem,
  type Value,
} from '@mind-meld/core/collab/records'
import { DragDropProvider } from '@dnd-kit/react'
import { isSortable } from '@dnd-kit/react/sortable'
import { DRAG_SENSORS } from '../lib/drag'
import { numberOf, type Numbering } from '@mind-meld/core/lib/numbering'
import { broken, ruled } from '@mind-meld/core/lib/rules'
import { BASIC, iconAfter, type Template } from '@mind-meld/core/collab/templates'
import type { Member } from '../lib/collections'
import { onlineOf } from '../collab/online'
import { useWriterName, useWriterNames, WriterNames } from '../lib/writer-names'
import { chooseBlock, useChosenBlock } from '../lib/chosen-block'
import { readSeen, type Seen } from '@mind-meld/core/lib/seen'
import { setMode } from '../lib/doc-mode'
import { useRoute } from '../lib/router'
import { useEditing } from '../lib/editing'
import type { ListedDocument } from '@mind-meld/core/lib/types'
import { forecast, parseSchedule, withTaken, type Schedule } from '@mind-meld/core/lib/schedule'
import { aggregate, aggregateOver, arrange, counted, nested, sorter, type Aggregate, type AggregateKind, type Arranged, type Filter, type Sort } from '@mind-meld/core/lib/arrange'
import { UNSETTLED, UNSETTLED_WORDS, isUnsettled, unsettledIn, type Unsettled, type Verdict } from '@mind-meld/core/lib/unsettled'
import { toWebAddress } from '../lib/web-address'
import { CodedBlock } from './CodedBlock'
import { ConflictsBadge, OpenConflicts, type ConflictsOpen } from './ConflictsPanel'
import { DocMeta } from './DocMeta'
import { DocumentLinkCell } from './DocumentLinkCell'
import { useTypingRefused } from './RefusalNotice'
import { RichTextEditor } from './RichTextEditor'
import { ScheduleCell, whenLabel } from './ScheduleCell'
import { Menu, Sized } from './ui'
import { chosenLabel } from '../lib/sizing'
import { StructurePanel } from './StructurePanel'
import { AddBlock, AllBlocks, BlockSetup, KIND_NAMES, called } from './BlocksEditor'
import { ReachableSavedBlocks, lackingSaid, useCollectionSavedBlocks, type CollectionSavedBlocksSource } from './SavedBlocks'
import { Grip, SortableRow, SortableTr } from './SortableRows'
import { BlockMenu } from './BlockMenu'

interface Props {
  collectionId: string
  /** What the collection is called, for the way to free its storage when it is full. */
  collectionName: string
  listed: ListedDocument
  handle: DocHandle
  listDoc: Y.Doc
  /** Where this document's blocks can be saved to and placed from. */
  savedBlockSources?: CollectionSavedBlocksSource[]
}

const NO_SAVED_BLOCK_SOURCES: CollectionSavedBlocksSource[] = []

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

/** Where a block is opened: on a record, or narrowed to the records that hold these values. */
interface At {
  record?: string
  where?: Record<string, Value>
}

/** Open one of the document's blocks as a page. */
const OpenBlock = createContext<(block: string, at: At) => void>(() => {})

// Whether the document is being changed where it is used: each block then stands in its outline with its setup to hand, and no value in it can be changed.
const Editing = createContext(false)

// What every block of the document on show changes records through.
const Data = createContext<Channel | null>(null)

function useData(): Channel {
  const data = useContext(Data)
  if (!data) throw new Error('a block is drawn inside a document')
  return data
}

// What the blocks of the document on show read of it, all through that channel and each thing once until the document changes.
const Shown = createContext<Reading | null>(null)

function useShown(): Reading {
  const shown = useContext(Shown)
  if (!shown) throw new Error('a block is drawn inside a document')
  return shown
}

// The copy a version is told apart by stands still while that version is on show, and moves on to serve the next: what is read of it is kept by version.
const earlier = new WeakMap<Version, Reading>()

/** At a version, the document as it stood just before, read as a block reads the one on show. */
export function useWas(): Reading | null {
  const version = useVersion()
  if (!version) return null
  if (!earlier.has(version)) earlier.set(version, readingOf(channelOf(version.before)))
  return earlier.get(version)!
}

/** What a person is called, by account id: a member's name, or the one the document remembers of someone who left. */
const PersonNames = createContext<(id: string) => string>(() => 'Former member')

const sideOf = (from: Reading, record: RecordItem): Side => ({ record, outcomes: (field) => from.outcomes(field, record.id) })

// A block still holds a record's values as storage keeps them, and a change gives a value as the typed layer reads
// it back: a schedule as its pattern, and a reference that holds several as the list it points at.
function given(field: Field | null | undefined, value: Value): unknown {
  if (value === null || !field) return value
  if (field.kind === 'schedule') return typeof value === 'string' ? parseSchedule(value) : null
  return field.several ? [value] : value
}

const setting = (record: string, field: Field, value: Value): Change => ({ op: 'set_values', record, values: { [field.id]: given(field, value) } })

/** Draw again whenever the document a channel reaches has changed: what was read through it may no longer hold. Says how many changes there have been. */
function useChanges(data: Channel): number {
  const store = useMemo(() => {
    let version = 0
    return {
      subscribe: (changed: () => void) =>
        data.watch(() => {
          version += 1
          changed()
        }),
      read: () => version,
    }
  }, [data])
  return useSyncExternalStore(store.subscribe, store.read, store.read)
}

/** What is read of a document through its channel, read afresh after every change anyone makes to it. */
export function useReading(data: Channel): Reading {
  const changes = useChanges(data)
  return useMemo(() => readingOf(data), [data, changes])
}

/**
 * Who can open a collection: the people a person field picks from. Offline the
 * list stays empty and a person field shows remembered names. Null until the
 * list has been asked for, whether or not it came.
 */
function useMembers(collectionId: string): Member[] | null {
  const [members, setMembers] = useState<Member[] | null>(null)
  useEffect(() => {
    let current = true
    setMembers(null)
    onlineOf(collectionId).read({ of: 'members' }).then(
      (membership) => {
        if (current) setMembers(membership.members)
      },
      () => {
        if (current) setMembers([])
      },
    )
    return () => {
      current = false
    }
  }, [collectionId])
  return members
}

const NO_MEMBERS: Member[] = []

/** The channel onto a document, which asks at each change who is in the collection, so a person picked just after the list of members arrives is known by name. */
function useChannel(doc: Y.Doc, members: Member[]): Channel {
  const latestMembers = useRef(members)
  latestMembers.current = members
  return useMemo(() => channelOf(doc, () => ({ ...contextFor(doc), people: Object.fromEntries(latestMembers.current.map((member) => [member.userId, member.name])) })), [doc])
}

/**
 * What the views of a document reach it through: the channel, what was read
 * through it since the last change, and the document itself for what the
 * channel does not carry, which is a text block's words and where a block
 * was placed from.
 */
export interface Reach {
  doc: Y.Doc
  data: Channel
  shown: Reading
}

/** The reach of the document on show, for the views drawn inside it. */
export function useReach(doc: Y.Doc): Reach {
  const data = useData()
  const shown = useShown()
  return useMemo(() => ({ doc, data, shown }), [doc, data, shown])
}

/** Hand the views inside what they read a document through, who is in its collection, and what to call who wrote what it records, there and on what lights up as it changes. */
function Reads({ handle, data, shown, asked, children }: { handle: DocHandle; data: Channel; shown: Reading; asked: Member[] | null; children: ReactNode }) {
  const { room, doc, highlights } = handle
  const members = asked ?? NO_MEMBERS
  const personNames = useCallback((id: string) => personName(doc, members, id), [doc, members])
  const lighting = useSyncExternalStore(highlights.subscribe, highlights.writers, highlights.writers)
  const writers = useMemo(() => [...shown.conflicts().flatMap(({ candidates }) => candidates), ...shown.placeConflicts().flatMap(({ candidates }) => candidates)].map((each) => each.by).concat(lighting), [shown, lighting])
  const writerNames = useWriterNames(room, asked, writers)
  useEffect(() => highlights.nameWith(writerNames), [highlights, writerNames])
  return (
    <Members.Provider value={members}>
      <Data.Provider value={data}>
        <Shown.Provider value={shown}>
          <PersonNames.Provider value={personNames}>
            <WriterNames.Provider value={writerNames}>{children}</WriterNames.Provider>
          </PersonNames.Provider>
        </Shown.Provider>
      </Data.Provider>
    </Members.Provider>
  )
}

const adding = (shown: Reading, parent: NonNullable<RecordItem['parent']>, values: Record<string, Value> = {}): Change => ({
  op: 'add_record',
  table: parent.field,
  values: Object.fromEntries(Object.entries(values).map(([field, value]) => [field, given(shown.field(field), value)])),
})

/** Delete a record, asking first when it takes with it something anyone filled in. Says whether it went. */
function removeRecord(data: Channel, record: RecordItem): boolean {
  return changeAsking(data, [{ op: 'delete_record', record: record.id }], (consequences) => window.confirm(question(consequences))) !== null
}

function personName(doc: Y.Doc, members: Member[], id: string): string {
  return members.find((member) => member.userId === id)?.name ?? rememberedName(doc, id) ?? 'Former member'
}

export function RecordsView({ collectionId, collectionName, listed, handle, listDoc, savedBlockSources = NO_SAVED_BLOCK_SOURCES }: Props) {
  // An empty document offers its templates, and the local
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
  const members = useMembers(collectionId)
  const saved = useCollectionSavedBlocks(savedBlockSources, members)
  const data = useChannel(doc, members ?? NO_MEMBERS)
  const shown = useReading(data)
  const readOnly = useReadOnly()
  const editedAt = useLastEdit(handle, listDoc, listed.id, listed.updatedAt, readOnly)
  const canEdit = hasStructure(doc) && !readOnly
  const [, navigate] = useRoute()
  const editing = useEditing(listed.id) && canEdit
  // What edit mode has on screen: the document itself, every block it holds, or its structure.
  const [part, setPart] = useState<'page' | 'blocks' | 'structure'>('page')
  const [conflicts, setConflicts] = useState<ConflictsOpen | null>(null)
  const openConflicts = useCallback((records: string[] = [], places: string[] = []) => setConflicts({ records, places }), [])
  const home = () => navigate({ collectionId, type: listed.type, id: listed.id })
  const body = (
    <DocumentPage
      collectionId={collectionId}
      listed={listed}
      handle={handle}
      first={{
        synced,
        onTemplate: (template) =>
          void contentsOf(listDoc, { id: collectionId, role: readOnly ? 'reader' : 'editor' })
            .change([{ op: 'change_document', document: listed.id, icon: iconAfter(listed.icon, template), base: template.base }])
            .catch((err: unknown) => window.alert(err instanceof OperationError ? err.reason : String(err))),
      }}
    />
  )
  // A block is shown where it stands: through the menu when the document opens on the block at the top around it, and on a page of its own otherwise.
  const show = (block: string) => {
    const top = topOf(shown.blocks(), block)
    if (openingBlocks(shown).some((each) => each.id === top)) {
      chooseBlock(listed.id, top)
      home()
    } else navigate({ collectionId, type: listed.type, id: listed.id, block: top })
    setPart('page')
  }

  return (
    <Reads handle={handle} data={data} shown={shown} asked={members}>
      <div className="doc">
        <div className="document__body document__body--table">
          <DocMeta editedAt={editedAt} handle={handle} collection={{ id: collectionId, name: collectionName }}>
            <ConflictsBadge data={data} shown={shown} readOnly={readOnly} open={conflicts} onOpen={setConflicts} />
            {canEdit && (
              <button
                type="button"
                className={editing ? 'document__edit is-active' : 'document__edit'}
                aria-pressed={editing}
                title={editing ? 'Stop changing what this document shows' : 'Change what this document shows, where it shows it'}
                onClick={() => {
                  setPart('page')
                  setMode(listed.id, editing ? 'view' : 'edit')
                }}
              >
                {editing ? 'Done' : 'Edit'}
              </button>
            )}
            <BlockMenu
              shown={shown}
              documentId={listed.id}
              onHome={() => {
                setPart('page')
                home()
              }}
            />
          </DocMeta>
          {editing && (
            <div className="records__tables edit__bar" role="tablist" aria-label="What is being changed">
              {(
                [
                  ['page', 'This page'],
                  ['blocks', 'All blocks'],
                  ['structure', 'Structure'],
                ] as const
              ).map(([to, label]) => (
                <button key={to} type="button" role="tab" aria-selected={part === to} className={part === to ? 'is-active' : ''} onClick={() => setPart(to)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          <div className="table__scroll">
            <OpenConflicts.Provider value={openConflicts}>
              <ReachableSavedBlocks.Provider value={saved}>{!editing ? body : part === 'structure' ? <StructurePanel doc={doc} handle={handle} /> : part === 'blocks' ? <AllBlocks reach={{ doc, data, shown }} onOpen={show} /> : <Editing.Provider value>{body}</Editing.Provider>}</ReachableSavedBlocks.Provider>
            </OpenConflicts.Provider>
          </div>
        </div>
      </div>
    </Reads>
  )
}

/** What a document that holds nothing yet shows: the templates to choose from, once this device knows it has the whole document. */
function StartChooser({ data, synced, onTemplate }: { data: Channel; synced: boolean; onTemplate: (template: Template) => void }) {
  const full = useRefusing()
  if (!synced) return <div className="records__start">Checking for the latest version…</div>
  return (
    <div className="records__start">
      <p>Choose what this document is. Everything can be changed afterwards.</p>
      <div className="records__templates">
        {BASIC.map((template) => (
          <button
            key={template.key}
            type="button"
            {...addable(full)}
            onClick={() => {
              data.change([{ op: 'apply_template', template: template.key }])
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

interface BodyProps {
  collectionId: string
  listed: ListedDocument
  handle: DocHandle
  /** The block to open on in place of the one this device chose, where the document still opens through it. */
  openOn?: string
  /** What an empty document needs to offer its templates; left out where it must not offer them. */
  first?: { synced: boolean; onTemplate: (template: Template) => void }
}

/**
 * What a document shows, drawn from whichever copy of it the handle holds: the
 * live one, or one standing at an earlier version.
 */
export function DocumentBody(props: BodyProps) {
  const members = useMembers(props.collectionId)
  const data = useChannel(props.handle.doc, members ?? NO_MEMBERS)
  const shown = useReading(data)
  return (
    <Reads handle={props.handle} data={data} shown={shown} asked={members}>
      <DocumentPage {...props} />
    </Reads>
  )
}

/** What a document shows, read through what the views around it read the document through. */
function DocumentPage({ collectionId, listed, handle, first, openOn }: BodyProps) {
  const doc = handle.doc
  const shown = useShown()
  const data = useData()
  const [route, navigate] = useRoute()
  const open = useCallback(
    (record: string | null) => navigate({ collectionId, type: listed.type, id: listed.id, ...(record ? { record } : {}) }),
    [navigate, collectionId, listed.type, listed.id],
  )
  const openBlock = useCallback(
    (block: string, at: At) => navigate({ collectionId, type: listed.type, id: listed.id, block, ...(at.record ? { record: at.record } : {}), ...(at.where ? { where: at.where } : {}) }),
    [navigate, collectionId, listed.type, listed.id],
  )
  // Several documents can be on screen at once, and the address names a record or a block of only one of them.
  const here = route.collectionId === collectionId && route.id === listed.id
  const opened = here && route.record ? shown.record(route.record) : null
  // What this device has chosen to open the document on, read from whichever copy of it is drawn: a version that lacks it shows its first.
  const chosen = useChosenBlock(listed.id)
  const documentTitle = listed.title || 'Untitled'
  const opening = openingOn(shown, openOn ?? chosen)
  const readOnly = useReadOnly()
  // A document nobody has given a structure or a record offers its templates, where it may: never on a copy standing at an earlier version.
  const blank = first !== undefined && !readOnly && !hasStructure(doc) && listRecords(doc, null).length === 0
  const page = here && (route.block || opened) ? { block: route.block ?? null, where: route.block ? route.where : undefined } : null
  const named = here && route.record ? opened : undefined

  // The room keeps what is on screen with each change made here, which is how history shows a change where it was made.
  const seen = JSON.stringify(blank ? null : readSeen(page ? { block: page.block, record: named?.id, where: page.where } : { block: opening?.id }))
  useEffect(() => handle.showing(JSON.parse(seen) as Seen | null), [handle, seen])
  useEffect(() => () => handle.showing(null), [handle])

  return (
    <OpenRecord.Provider value={open}>
      <OpenBlock.Provider value={openBlock}>
        {blank ? (
          <StartChooser data={data} synced={first.synced} onTemplate={first.onTemplate} />
        ) : page ? (
          <BlockPage handle={handle} id={page.block} record={named} where={page.where} documentTitle={documentTitle} />
        ) : opening ? (
          <BlockBody key={opening.id} handle={handle} id={opening.id} />
        ) : shown.blocks().length > 0 ? (
          <p className="records__start">This document opens on nothing yet: every block at its top is one a row opens.</p>
        ) : (
          <p className="records__start">This document holds no blocks, so it shows nothing. Choose Edit, then add one under All blocks.</p>
        )}
      </OpenBlock.Provider>
    </OpenRecord.Provider>
  )
}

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
  const name = glow.writer?.name ?? UNKNOWN_NAME
  const label = note ? `${name} · ${note}` : name
  // At a version, the name on a changed field, or on a record or a field the changeset took away, opens the restoring of that change.
  const pick = version?.pick && exact && (gone || (glow.record !== null && glow.field !== null)) ? version.pick : null
  return (
    <span
      // A further change starts the fade again.
      key={glow.at}
      className={`lit${nobody(glow.writer) ? ' lit--unnamed' : ''}${part ? ` lit--part lit--${part}` : ''}`}
      // What a version's steps through its changes find them by.
      data-change={`${glow.record ?? ''}|${glow.field ?? ''}`}
      data-exact={exact ? '' : undefined}
      style={{ ...paint(glow.hue), animationDuration: `${GLOW_MS}ms`, animationDelay: `${glow.at - Date.now()}ms` } as CSSProperties}
    >
      {named && pick ? (
        <button type="button" className="lit__tag lit__tag--pick" title="Restore change" onClick={() => pick(glow.record, glow.field)}>
          {label}
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1 3.5V1h2.5M6.5 1H9v2.5M9 6.5V9H6.5M3.5 9H1V6.5M1 1l2.6 2.6M9 1L6.4 3.6M9 9L6.4 6.4M1 9l2.6-2.6" />
          </svg>
        </button>
      ) : (
        named && <span className="lit__tag">{label}</span>
      )}
    </span>
  )
}

/**
 * The mark on a part of the structure the version's changeset changed, or took away:
 * a field by its id, anything else by its key from `structure-diff.ts`. Draws
 * nothing on the live document.
 */
export function StructureMark({ at, gone = false, note, part }: { at: string; gone?: boolean; note?: string; part?: 'start' | 'middle' | 'end' }) {
  const version = useVersion()
  if (!version || !(gone || version.changed.has(`|${at}`))) return null
  // Only a field that was removed can be put back from here.
  return <Lit glow={{ record: null, field: at, writer: version.writer, hue: version.hue, at: version.at }} named={part !== 'start' && part !== 'middle'} note={note} gone={gone && !at.includes('/')} part={part} />
}

/** What a changeset did to a field's structure, in a word or two for the name on its heading. */
export function structureNote(was: Field | null, now: Field): string | undefined {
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
  const glows = useGlows(handle)
  const shown = useShown()
  const before = useWas()
  const rivals = gone ? undefined : record.conflicts?.[field.id]
  if (rivals) return <ConflictCell from={shown} field={field} record={record} rivals={rivals} readOnly={readOnly} />
  const was = before && !gone && glows.has(`${record.id}|${field.id}`) ? before.record(record.id) : null
  const changed = before && was && !sameValue(field, sideOf(before, was), sideOf(shown, record))
  if (changed && field.kind === 'text') {
    return <TextDiff before={String(was.values[field.id] ?? '')} after={String(record.values[field.id] ?? '')} />
  }
  return (
    <>
      {changed && (
        <span className="was">
          <ValueCell from={before} field={field} record={was} readOnly />
        </span>
      )}
      <ValueCell from={gone && before ? before : shown} field={field} record={record} readOnly={readOnly || gone} suggestions={suggestions} />
    </>
  )
}

/**
 * A field two or more people set without seeing each other's value. Every
 * value is shown and none stands as the record's until someone keeps one.
 */
function ConflictCell({ from, field, record, rivals, readOnly }: { from: Reading; field: Field; record: RecordItem; rivals: Candidate[]; readOnly: boolean }) {
  const data = useData()
  const nameOf = useWriterName()
  return (
    <div className="records__conflict" role="group" aria-label={`${field.name}: edits in conflict`}>
      <span className="records__conflict-note" title={CONFLICT_NOTE}>
        ⚠ Edited at the same time{readOnly ? '' : '. Keep one:'}
      </span>
      {rivals.map((each, at) => (
        <div className="records__candidate" key={at}>
          <div className="records__candidate-value">
            {each.value === null ? <em>Empty</em> : <ValueCell from={from} field={field} record={{ ...record, values: { ...record.values, [field.id]: each.value } }} readOnly />}
          </div>
          <span className="records__candidate-by">{nameOf(each.by)}</span>
          {!readOnly && (
            <button type="button" className="records__candidate-keep" aria-label={`Keep ${each.value === null ? 'it empty' : String(each.value)}`} onClick={() => data.change([setting(record.id, field, each.value)])}>
              Keep
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

const CONFLICT_NOTE = 'These were entered at the same time, each without seeing the other. Neither counts until one is kept.'
const CONFIGURATION_NOTE = 'This was set at the same time by different users, each without seeing the other. It takes no effect until one is kept.'

/**
 * What stands for something unsettled because it, or something it is worked
 * out from, is in conflict: the word, marked as a value in conflict is,
 * opening the list of conflicts at those of `records`, or at the
 * configuration `places` names as `map|id|key`, where the list is on screen.
 */
export function UnsettledMark({ records, places }: { records?: string[]; places?: string[] }) {
  const openConflicts = useContext(OpenConflicts)
  const note = places ? CONFIGURATION_NOTE : CONFLICT_NOTE
  const words = (
    <>
      <span aria-hidden="true">⚠</span> {UNSETTLED_WORDS}
    </>
  )
  return openConflicts ? (
    <button type="button" className="records__unsettled" title={note} aria-haspopup="dialog" onClick={() => openConflicts(records, places)}>
      {words}
    </button>
  ) : (
    <span className="records__unsettled" title={note}>
      {words}
    </span>
  )
}

/**
 * A checklist's box on a line whose tick is in conflict: neither ticked nor
 * unticked, and opening the list of conflicts at the line's rather than
 * ticking it, for anyone, a reader included. Where the list is not on screen
 * it only shows.
 */
function UnsettledTick({ label, record }: { label: string; record: string }) {
  const openConflicts = useContext(OpenConflicts)
  const box = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (box.current) box.current.indeterminate = true
  })
  return (
    <input
      ref={box}
      type="checkbox"
      className="checklist__unsettled"
      checked={false}
      disabled={!openConflicts}
      aria-label={`${label}: ${UNSETTLED_WORDS}`}
      title={CONFLICT_NOTE}
      aria-haspopup="dialog"
      onChange={() => {}}
      onClick={(event) => {
        event.preventDefault()
        openConflicts?.([record])
      }}
    />
  )
}

/** What a record is called, with what stands for its name while that is unsettled drawn as a placeholder. */
function Title({ from, record }: { from: Reading; record: RecordItem }) {
  return from.name(record) === UNSETTLED ? <UnsettledName /> : <>{from.title(record)}</>
}

function UnsettledName() {
  return (
    <span className="records__placeholder records__placeholder--unsettled" title={CONFLICT_NOTE}>
      <span aria-hidden="true">⚠</span> {UNSETTLED_WORDS}
    </span>
  )
}

/**
 * A record's formatted text as a version's changeset left it, when it changed
 * it: the words it took out and put in, without their formatting. Anywhere
 * else, the text as its editor or preview draws it.
 */
function RichChange({ handle, record, field, children }: { handle: DocHandle; record: string; field: string; children: ReactNode }) {
  const version = useVersion()
  const before = useWas()
  const glows = useGlows(handle)
  if (!version || !glows.has(`${record}|${field}`) || !before?.record(record)) return <>{children}</>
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

function groupLabel(shown: Reading, field: Field, value: Value, name: (id: string) => string): string {
  if (value === null) return field.kind === 'checkbox' ? 'Not ticked' : 'None'
  if (field.kind === 'checkbox') return 'Ticked'
  if (field.kind === 'person') return name(String(value))
  if (field.kind === 'choice') return shown.choices(field.id).find((choice) => choice.id === value)?.name || 'Untitled'
  if (field.kind === 'reference') {
    const target = shown.record(String(value))
    return target ? shown.title(target) : 'None'
  }
  return String(value)
}

function preview(fragment: Y.XmlFragment): string {
  const text = fragmentText(fragment).replace(/\s+/g, ' ').trim()
  return text.length > 60 ? `${text.slice(0, 60)}…` : text
}

const BACK_TITLE = 'These records point at each other in a circle, so it is drawn once and closes here.'

/** The order a field's values come in where it is not their own: a choice field's choices, and the records a reference picks from. */
function valueOrder(shown: Reading, field: Field): string[] | undefined {
  if (field.kind === 'choice') return shown.choices(field.id).map((choice) => choice.id)
  if (field.kind === 'reference' && field.target) return shown.records(field.target.level).map((record) => record.id)
  return undefined
}

/**
 * Narrows a level to the records that hold these values, by field id: the
 * record a reference points at, the name a group gathers under. What is added
 * there holds them too, and they are left off the rows that all share them.
 */
type Through = Record<string, Value>

const NO_RECORDS: ReadonlySet<string> = new Set()

/** The comparison a block's own sort amounts to, or none where it has no sort. */
function sortOf(shown: Reading, fields: Field[], sort: Sort[] | undefined): ((a: RecordItem, b: RecordItem) => number) | undefined {
  if (!sort || sort.length === 0) return undefined
  return sorter(sort, Object.fromEntries(fields.flatMap((field) => (valueOrder(shown, field) ? [[field.id, valueOrder(shown, field)!]] : []))))
}

/** Whether a record holds every value a level is narrowed to: yes, no, or unsettled while one it would be told apart by is. */
const pointer = (through?: Through): ((record: RecordItem) => Verdict) | undefined =>
  through &&
  ((record) => {
    const verdicts = Object.entries(through).map(([field, value]) => holds(record, field, value))
    return verdicts.includes(false) ? false : verdicts.includes(UNSETTLED) ? UNSETTLED : true
  })
/** The records that hold, or may hold, every value a level is narrowed to: those a block places, or sets apart. */
const pointing = (records: RecordItem[], through?: Through) => {
  const points = pointer(through)
  return points ? records.filter((record) => points(record) !== false) : records
}
/** The fields a block reads to place its records: what narrows them, filters, sorts, gathers or nests them. */
const placedBy = (through: Through | undefined, setup: { filters?: Filter[]; sort?: Sort[]; groupBy?: string[]; nestBy?: string }) => [
  ...Object.keys(through ?? {}),
  ...(setup.filters ?? []).map((each) => each.field),
  ...(setup.sort ?? []).map((each) => each.field),
  ...(setup.groupBy ?? []),
  ...(setup.nestBy ? [setup.nestBy] : []),
]
/** Whether a record set apart needs a mark of its own: what set it apart is no field drawn on its row, where its conflict is shown. */
const markedApart = (record: RecordItem, reads: string[], drawn: string[]) => {
  const why = reads.filter((field) => unsettledIn(record, field))
  return why.length > 0 && !why.some((field) => drawn.includes(field))
}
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
  nestBy,
  childrenColumn,
  levelKey,
  search = false,
  opens,
  canAdd = true,
}: {
  handle: DocHandle
  parent: NonNullable<RecordItem['parent']>
  through?: Through
  /** The fields shown, in this order. Left out, every field that is not hidden. */
  columns?: string[]
  /** The fields whose values gather the records, outermost first. */
  groupBy?: string[]
  /** Whether a box above the table narrows its rows to those that hold what is typed. */
  search?: boolean
  /** The block a row opens, by a button added to the row. */
  opens?: string
  /** The order the records are always drawn in. */
  sort?: Sort[]
  /** Tests the records shown must pass. */
  filters?: Filter[]
  /** What is worked out from a field under each group and under everything shown. */
  aggregates?: Aggregate[]
  /** The reference field the records nest by. With it the table shows one level at a time. */
  nestBy?: string
  /** The heading of the column that counts what is under each row and steps into it. */
  childrenColumn?: string
  /** What the level on show is remembered under, so coming back from a record lands on it. */
  levelKey?: string
  canAdd?: boolean
}) {
  const doc = handle.doc
  const data = useData()
  const shown = useShown()
  const before = useWas()
  const readOnly = useReadOnly()
  const name = useContext(PersonNames)
  const openBlock = useContext(OpenBlock)
  const full = useRefusing()
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [typed, setTyped] = useState('')
  const [stepped, setStepped] = useState<string | null>(() => (levelKey ? (lastLevel.get(levelKey) ?? null) : null))

  const fieldParent = parent.field
  const every = shown.fields(fieldParent, { includeHidden: true })
  const records = pointing(shown.records(fieldParent), through)
  const version = useVersion()
  const listed = before ? withGone(records, pointing(before.records(fieldParent), through), (id) => shown.record(id) !== null) : { records, gone: NO_RECORDS }
  // Under the record they all point at, gathering by that reference or showing it would say the same thing on every row.
  const groupFields = (groupBy ?? []).flatMap((id) => every.filter((field) => field.id === id && !fixed(through, id)))
  const visible = every.filter((field) => !field.hidden && !fixed(through, field.id))
  const fields = columns ? columns.flatMap((id) => visible.filter((field) => field.id === id)) : visible
  // Fields the version's changeset removed stand after those still here, drawn from the copy that holds them.
  const removed = before ? before.fields(fieldParent).filter((field) => shown.field(field.id) === null && !fixed(through, field.id)) : []
  // Each field once, with everything worked out from it: "Cost: total 12, average 4".
  const totalled = every.filter((field) => (aggregates ?? []).some((each) => each.field === field.id))
  const totals = (work: (field: string, kind: AggregateKind) => number | null | Unsettled) =>
    totalled.map((field, at) => (
      <Fragment key={field.id}>
        {at > 0 && ' · '}
        {field.name || 'Untitled'}:{' '}
        {(aggregates ?? [])
          .filter((each) => each.field === field.id)
          .map((each, count) => {
            const value = work(field.id, each.kind)
            return (
              <Fragment key={count}>
                {count > 0 && ', '}
                {AGGREGATE_LABELS[each.kind].toLowerCase()} {isUnsettled(value) ? <UnsettledMark /> : (value ?? '—')}
              </Fragment>
            )
          })}
      </Fragment>
    ))
  const choiceOrder = Object.fromEntries(every.flatMap((field) => (valueOrder(shown, field) ? [[field.id, valueOrder(shown, field)!]] : [])))
  const nestField = every.find((field) => field.id === nestBy && nests(field) && !fixed(through, field.id))
  const tree = nest(listed.records, nestField?.id)
  // Columns line up only among records at one depth, so a table that nests shows one level and steps between them.
  const here = level(tree, nestField ? stepped : null)
  const stepTo = (id: string | null) => {
    if (levelKey && id !== null) lastLevel.set(levelKey, id)
    else if (levelKey) lastLevel.delete(levelKey)
    setStepped(id)
  }
  const heading = nestField && childrenColumn ? childrenColumn : null
  const actions = rowActions({ kind: 'table', nests: nestField !== undefined, children: heading ?? undefined, opens })
  const span = fields.length + removed.length + (heading ? 2 : 1)
  // Filters, the order and what is worked out all apply to the level on show, and so does what a row counts under it.
  const how = { through: pointer(through), filters: filters ?? [], fields: every, sort, groupBy: groupFields.map((field) => field.id), nestBy: nestField?.id }
  const arranged = arrange(here.rows, how)
  const under = (id: string) => {
    const there = arrange(tree.filter((record) => record.under === id), how)
    return there.placed.length + there.unplaced.length + tree.filter((record) => record.closes === id).length
  }
  const placed = { ...pointed(through), ...(here.at && nestField ? { [nestField.id]: here.at.id } : {}) }
  const sought = <T extends RecordItem>(among: T[]) => (search && typed.trim() !== '' ? among.filter((record) => rowMatches(fields.flatMap((field) => shown.frame(field, record, name)?.parts ?? []), typed)) : among)
  const found = sought(arranged.placed)
  const apart = sought(arranged.unplaced)
  const counting: Arranged<RecordItem> = { placed: found, unplaced: apart, doubtful: arranged.doubtful.filter((record) => apart.includes(record)) }
  const reads = placedBy(through, { filters, sort, groupBy: groupFields.map((field) => field.id), nestBy: nestField?.id })
  const compare = sort && sort.length > 0 ? sorter(sort, choiceOrder) : undefined
  const sections: { label: string | null; values: Value[]; rows: OutlineRow<RecordItem>[] }[] =
    groupFields.length > 0
      ? nested(found, groupFields.map((field) => field.id), choiceOrder).nests.map((group) => ({
          label: group.values.map((value, at) => groupLabel(shown, groupFields[at]!, value, name)).join(' › '),
          values: group.values,
          rows: outline(group.records, compare),
        }))
      : [{ label: null, values: [], rows: outline(found, compare) }]
  // A record added under a heading takes what the heading stands for, where every part of it is something a record can simply be given.
  const startsWith = (values: Value[]) => (groupFields.every((field, at) => values[at] !== null && ['text', 'choice'].includes(field.kind)) ? Object.fromEntries(groupFields.map((field, at) => [field.id, values[at]!])) : null)
  // Names already typed for the field the records are gathered by, so one person's orders stay in one group.
  const named = groupFields.find((field) => field.kind === 'text')
  const suggested = named ? { field: named.id, values: shown.typed(named.id) } : null
  const rows = sections.flatMap((section) => section.rows)
  const apartRows = outline(apart)
  const repeated = new Map(fields.filter((field) => field.unique).map((field) => [field.id, duplicates(records, field.id)]))
  const glows = useGlows(handle)
  const lit = showIn(glows, {
    holds: (id) => listed.records.some((record) => record.id === id),
    showsField: (id) => fields.some((field) => field.id === id),
    isOpen: (record, field) => expanded.has(`${record}:${field}`),
  })
  // A change on a level that is not on show marks the cell that leads towards it.
  const deeper = nestField ? below(tree) : null
  const litUnder = (id: string): Glow | undefined => {
    let latest: Glow | undefined
    for (const each of deeper?.get(id) ?? []) {
      const marks = [
        version && listed.gone.has(each.id) ? { record: each.id, field: null, writer: version.writer, hue: version.hue, at: version.at } : lit.rows.get(each.id),
        ...[...lit.cells.values()].filter((glow) => glow.record === each.id),
      ]
      for (const glow of marks) if (glow && (!latest || latest.at < glow.at)) latest = glow
    }
    return latest
  }

  // Where the rows are sorted, gathered or searched, the order drawn is not the order stored, so there is no place to drop on.
  const draggable = !readOnly && !version && !compare && groupFields.length === 0 && !(search && typed.trim() !== '')

  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })

  const drawRow = ({ record, index, siblings }: OutlineRow<RecordItem>, setApart = false) => {
    // A record the changeset deleted is drawn from the copy that still holds it.
    const gone = version && listed.gone.has(record.id) ? version : null
    const source = gone && before ? before : shown
    const rowGlow = gone ? { record: record.id, field: null, writer: gone.writer, hue: gone.hue, at: gone.at } : lit.rows.get(record.id)
    const rowExact = rowGlow?.record === record.id && rowGlow.field === null
    const moved = before && !gone && rowExact && movedAmong(record.id, before.records(fieldParent), shown.records(fieldParent)) ? 'moved' : undefined
    return (
    <Fragment key={record.id}>
      <SortableTr id={record.id} index={rows.findIndex((row) => row.record.id === record.id)} fixed={!draggable || setApart} className={gone ? 'table__row is-gone' : 'table__row'}>
        {fields.map((field, column) => {
          const cellGlow = lit.cells.get(`${record.id}:${field.id}`)
          const wrong = gone ? null : broken(field, ruled(record, field.id))
          const unfit = gone ? undefined : record.unfit?.[field.id]
          return (
          <td
            key={field.id}
            className={
              [
                repeated.get(field.id)?.has(record.id) || wrong !== null || unfit !== undefined ? 'is-duplicate' : '',
                rowGlow || lit.cells.has(`${record.id}:${field.id}`) ? 'is-lit' : '',
              ]
                .join(' ')
                .trim() || undefined
            }
            title={wrong ?? (repeated.get(field.id)?.has(record.id) ? 'Another record has this value' : undefined)}
          >
            <Lit glow={rowGlow} named={column === 0} exact={rowExact} note={moved} gone={gone !== null} part={column === 0 ? 'start' : 'middle'} />
            <Lit glow={cellGlow} named exact={cellGlow?.record === record.id && cellGlow.field === field.id} />
            <div className={column === 0 ? 'records__numbered' : 'records__cell'}>
            {column === 0 && <Grip />}
            {field.kind === 'richtext' ? (
              <RichChange handle={handle} record={record.id} field={field.id}>
                <button
                  type="button"
                  className="records__list-toggle records__preview"
                  aria-expanded={expanded.has(`${record.id}:${field.id}`)}
                  onClick={() => toggle(`${record.id}:${field.id}`)}
                >
                  {expanded.has(`${record.id}:${field.id}`) ? '▾' : '▸'}{' '}
                  {preview(richText(gone ? gone.before : doc, record.id, field.id)) || 'Empty'}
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
                  <button type="button" aria-label="Discard what does not fit" onClick={() => data.change([setting(record.id, field, null)])}>
                    ✕
                  </button>
                )}
              </span>
            )}
          </td>
          )
        })}
        {version &&
          before &&
          removed.map((field) => {
            const held = before.record(record.id)
            return (
              <td key={field.id} className="is-gone">
                {held && (field.kind === 'richtext' ? preview(richText(version.before, record.id, field.id)) : <ValueCell from={before} field={field} record={held} readOnly />)}
              </td>
            )
          })}
        {heading && (
          <td className={rowGlow || litUnder(record.id) ? 'records__children is-lit' : 'records__children'}>
            <Lit glow={rowGlow} exact={rowExact} gone={gone !== null} part="middle" />
            <Lit glow={litUnder(record.id)} exact={false} />
            <button type="button" title={`Show what is under ${source.title(record) || 'this record'}`} onClick={() => stepTo(record.id)}>
              {under(record.id)} <span aria-hidden="true">›</span>
            </button>
          </td>
        )}
        <td className={rowGlow || (actions.includes('under') && litUnder(record.id)) ? 'records__tools is-lit' : 'records__tools'}>
          <Lit glow={rowGlow} exact={rowExact} part="end" />
          {actions.includes('under') && <Lit glow={litUnder(record.id)} exact={false} />}
          {actions.includes('under') && (
            <button type="button" className="records__under" title={`Show what is under ${source.title(record) || 'this record'}`} onClick={() => stepTo(record.id)}>
              <span aria-hidden="true">↳</span> {under(record.id)}
            </button>
          )}
          {setApart && markedApart(record, reads, fields.map((field) => field.id)) && <UnsettledMark records={[record.id]} />}
          {opens && actions.includes('open') && !gone && (
            <button type="button" className="records__open" title="Open" aria-label={`Open ${source.title(record) || 'this record'}`} onClick={() => openBlock(opens, { record: record.id })}>
              ›
            </button>
          )}
          {!readOnly && (
            <Menu label="⋯" title="Record actions" align="right">
              {(close) => (
                <>
                  <button
                    type="button"
                    disabled={setApart || index === 0 || compare !== undefined}
                    onClick={() => { data.change([{ op: 'move_record', record: record.id, among: siblings.map((each) => each.id), index: index - 1 }]); close() }}
                  >
                    Move up
                  </button>
                  <button
                    type="button"
                    disabled={setApart || index === siblings.length - 1 || compare !== undefined}
                    onClick={() => { data.change([{ op: 'move_record', record: record.id, among: siblings.map((each) => each.id), index: index + 1 }]); close() }}
                  >
                    Move down
                  </button>
                  {nestField && (
                    <button type="button" disabled={setApart || index === 0} onClick={() => { data.change([setting(record.id, nestField, siblings[index - 1]!.id)]); close() }}>
                      Move under the row above
                    </button>
                  )}
                  {nestField && (
                    // A record a circle is drawn from stands at the top while pointing at another, and this takes it out of the circle.
                    <button type="button" disabled={setApart || (here.at === null && record.closes === null)} onClick={() => { data.change([setting(record.id, nestField, here.at?.under ?? null)]); close() }}>
                      Move up a level
                    </button>
                  )}
                  <button type="button" className="is-danger" onClick={() => { close(); removeRecord(data, record) }}>
                    Delete
                  </button>
                </>
              )}
            </Menu>
          )}
        </td>
      </SortableTr>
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
  }

  return (
    <>
    {search && <SearchBox value={typed} onChange={setTyped} />}
    {here.at && (
      <nav className="page__crumbs records__trail" aria-label="Where these records are">
        <button type="button" onClick={() => stepTo(null)}>
          {shown.tables().find((table) => table.id === fieldParent)?.name || 'Untitled'}
        </button>
        {here.trail.map((each) => (
          <Fragment key={each.id}>
            <span aria-hidden="true">›</span>
            {each.id === here.at?.id ? (
              <span aria-current="true">
                <Title from={shown} record={each} />
              </span>
            ) : (
              <button type="button" onClick={() => stepTo(each.id)}>
                <Title from={shown} record={each} />
              </button>
            )}
          </Fragment>
        ))}
      </nav>
    )}
    <DragDropProvider
      sensors={DRAG_SENSORS}
      onDragEnd={(event) => {
        const source = event.operation.source
        if (event.canceled || !isSortable(source) || source.sortable.index === source.sortable.initialIndex) return
        data.change([{ op: 'move_record', record: String(source.id), among: rows.map((row) => row.record.id), index: source.sortable.index }])
      }}
    >
    <table className="table records records--nested">
      <thead>
        <tr>
          {fields.map((field) => (
            <th key={field.id}>
              <Lit glow={lit.headings.get(field.id)} named note={before ? structureNote(before.field(field.id), field) : undefined} />
              <span className="table__header-name" title={field.description || undefined}>
                {field.name || 'Untitled'}
              </span>
            </th>
          ))}
          {version &&
            removed.map((field) => (
              <th key={field.id} className="is-lit is-gone">
                <Lit glow={{ record: null, field: field.id, writer: version.writer, hue: version.hue, at: version.at }} named gone />
                <span className="table__header-name">{field.name || 'Untitled'}</span>
              </th>
            ))}
          {heading && <th className="records__children">{heading}</th>}
          <th className="records__tools" />
        </tr>
      </thead>
      <tbody>
        {apartRows.length > 0 && (
          <tr className="table__group">
            <th colSpan={span}>
              <UnsettledName /> <span className="records__count">{apartRows.filter((row) => row.depth === 0).length}</span>
            </th>
          </tr>
        )}
        {apartRows.map((row) => drawRow(row, true))}
        {sections.map((section, at) => (
          <Fragment key={at}>
            {section.label !== null && (
              <tr className="table__group">
                <th colSpan={span}>
                  {section.label} <span className="records__count">{section.rows.length}</span>
                  {totalled.length > 0 && <span className="records__totals">{totals((field, kind) => aggregate(section.rows.map((row) => row.record), field, kind))}</span>}
                  {!readOnly && canAdd && startsWith(section.values) && (
                    <button
                      type="button"
                      className="records__new"
                      {...addable(full, `Add to ${section.label}`)}
                      onClick={() => data.change([adding(shown, parent, { ...placed, ...startsWith(section.values) })])}
                    >
                      + Add
                    </button>
                  )}
                </th>
              </tr>
            )}
        {section.rows.map((row) => drawRow(row))}
          </Fragment>
        ))}
        {here.back.map((back) => (
          <tr key={`back:${back.id}`} className="records__back">
            <td colSpan={span} title={BACK_TITLE}>
              <button type="button" className="records__list-toggle" onClick={() => stepTo(back.id)}>
                ↩ <Title from={shown} record={back} />
              </button>
            </td>
          </tr>
        ))}
        {totalled.length > 0 && (
          <tr className="table__group">
            <th colSpan={span}>
              All <span className="records__totals">{totals((field, kind) => aggregateOver(counted(counting), field, kind))}</span>
            </th>
          </tr>
        )}
        {!readOnly && canAdd && (
          <tr>
            <td colSpan={span}>
              <button type="button" className="records__new" {...addable(full)} onClick={() => data.change([adding(shown, parent, placed)])}>
                + New
              </button>
            </td>
          </tr>
        )}
        {(readOnly || !canAdd) && rows.length === 0 && apartRows.length === 0 && (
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
  from,
  field,
  record,
  readOnly,
  suggestions,
}: {
  /** What the record was read from: the document on show, or at a version the copy that still holds it. */
  from: Reading
  field: Field
  record: RecordItem
  readOnly: boolean
  suggestions?: string[]
}) {
  const data = useData()
  const set = (value: Value) => data.change([setting(record.id, field, value)])
  switch (field.kind) {
    case 'document':
      return (
        <DocumentLinkCell
          value={(record.values[field.id] as string | undefined) ?? null}
          readOnly={readOnly}
          onChange={set}
        />
      )
    case 'schedule':
      return (
        <ScheduleCell
          value={(record.values[field.id] as string | undefined) ?? null}
          outcomes={from.outcomes(field.id, record.id)}
          readOnly={readOnly}
          onChange={set}
          onOutcome={(outcome) => data.change([{ op: 'set_outcome', record: record.id, field: field.id, ...outcome }])}
        />
      )
    case 'person':
      return (
        <PersonCell
          name={field.name}
          value={(record.values[field.id] as string | undefined) ?? null}
          readOnly={readOnly}
          onChange={(person) => set(person?.id ?? null)}
        />
      )
    case 'reference':
      if (field.several) {
        return <LinksCell from={from} field={field} held={record.links?.[field.id] ?? []} readOnly={readOnly} onAdd={(to) => data.change([{ op: 'add_link', field: field.id, from: record.id, to }])} onRemove={(to) => data.change([{ op: 'remove_link', field: field.id, from: record.id, to }])} />
      }
      return (
        <ReferenceCell
          from={from}
          field={field}
          value={(record.values[field.id] as string | undefined) ?? null}
          readOnly={readOnly}
          onChange={set}
        />
      )
    case 'counter':
      return (
        <CounterCell
          name={field.name}
          value={(record.values[field.id] as number | undefined) ?? 0}
          readOnly={readOnly}
          onStep={(by) => data.change([{ op: 'count', record: record.id, field: field.id, by }])}
        />
      )
    case 'calculated':
      if (unsettledIn(record, field.id)) return <UnsettledMark />
      return <span className="records__calculated">{field.id in record.values ? String(record.values[field.id]) : 'Not set up'}</span>
    default:
      return (
        <Cell
          field={field}
          choices={field.kind === 'choice' ? from.choices(field.id) : []}
          value={record.values[field.id] ?? null}
          readOnly={readOnly}
          suggestions={suggestions}
          onChange={set}
        />
      )
  }
}

// Past this many blocks deep nothing more is drawn.
const DEEPEST = 4

// The tab each tabs block was left on, so coming back from a record lands where the person was.
const lastTab = new Map<string, string>()
// The record each table that nests was left showing the records under, for the same reason.
const lastLevel = new Map<string, string>()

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

/** The heading over the records a list could not place, above the rest. */
function ApartHeading({ count }: { count: number }) {
  return (
    <h4 className="pages__group">
      <UnsettledName /> <span className="records__count">{count}</span>
    </h4>
  )
}

/** What a list shows and how, once the blocks around it have had their say. */
interface ListSetup extends Required<Passed> {
  row: string[]
  emptyGroups?: boolean
  opens?: string
  nestBy?: string
  search?: boolean
  tick?: string
  numbering?: Numbering
}

interface ListProps {
  handle: DocHandle
  list: ListSetup
  parent: NonNullable<RecordItem['parent']>
  through?: Through
}

/** A list: a line for each record, or where it gathers its records by a field, a line for each group. */
function RecordList(props: ListProps) {
  const fields = useShown().fields(props.parent.field, { includeHidden: true })
  // Under what every record here already holds, a line for each of its values would be one line.
  const grouped = props.list.groupBy.some((id) => fields.some((field) => field.id === id && !fixed(props.through, id)))
  return grouped ? <GroupedList {...props} /> : <RecordLines {...props} />
}

/**
 * A list gathered by a field: one line for each of its values, showing the
 * fields the list names and nothing else. The first thing on a line is what
 * it is called. A line opens the block the list names, narrowed to its group,
 * and so does a new name for a group, which exists once it holds a record.
 */
function GroupedList({ handle, list, parent, through }: ListProps) {
  const shown = useShown()
  const full = useRefusing()
  const before = useWas()
  const readOnly = useReadOnly()
  const name = useContext(PersonNames)
  const open = useContext(OpenBlock)
  const fields = shown.fields(parent.field, { includeHidden: true })
  const fieldOf = (id: string) => fields.find((field) => field.id === id)
  const here = pointing(shown.records(parent.field), through)
  // Under what every record here already holds, a row for each of its values would be one row.
  const groupFields = list.groupBy.flatMap((id) => fields.filter((field) => field.id === id && !fixed(through, id)))
  const arranged = arrange(here, { through: pointer(through), filters: list.filters, fields, sort: list.sort, groupBy: groupFields.map((field) => field.id) })
  const live = arranged.placed
  // At a version, a record its changeset deleted still counts towards the group it was in.
  const records = before ? withGone(live, pointing(before.records(parent.field), through), (id) => shown.record(id) !== null).records : live
  const [draft, setDraft] = useState('')
  const target = list.opens
  const canAdd = !readOnly && target !== undefined
  const [typed, setTyped] = useState('')
  // What a row says of one record, for the search box to look through.
  const said = (record: RecordItem) =>
    list.row.flatMap((item) => {
      const field = fieldOf(item)
      return field ? (shown.frame(field, record, name)?.parts ?? []) : []
    })
  const search = list.search && <SearchBox value={typed} onChange={setTyped} />
  const nothing = typed.trim() === '' ? 'Nothing here yet.' : 'Nothing matches.'

  const labels = (values: Value[]) => values.map((value, at) => groupLabel(shown, groupFields[at]!, value, name))
  const order = sortOf(shown, fields, list.sort)
  // Kept empty, a group is there for every record the page could show, and the filters say only which of them its row shows.
  const passing = new Set(records.map((record) => record.id))
  const among = list.emptyGroups ? here.filter((record) => !arranged.unplaced.includes(record)) : records
  const apart = arranged.unplaced.filter((record) => !list.search || rowMatches(said(record), typed))
  const groups = nested(order ? [...among].sort(order) : among, groupFields.map((field) => field.id), Object.fromEntries(groupFields.map((field) => [field.id, valueOrder(shown, field)])))
    .nests.map((group) => (list.emptyGroups ? { ...group, records: group.records.filter((record) => passing.has(record.id)) } : group))
    .filter(
    (group) => !list.search || rowMatches([...labels(group.values), ...group.records.flatMap(said)], typed),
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
      {apart.length > 0 && (
        <ApartHeading count={apart.length} />
      )}
      {apart.map((record) => {
        const marked = markedApart(record, placedBy(through, { ...list, groupBy: groupFields.map((field) => field.id) }), list.row.filter((item) => record.conflicts?.[item] !== undefined))
        return (
          <div key={record.id} className="pages__row">
            {list.row.map((item, at) => {
              const field = fieldOf(item)
              if (field && record.conflicts?.[item]) return <FieldValue key={at} handle={handle} field={field} record={record} readOnly={readOnly} />
              return <RowPart key={at} title={at === 0} frame={field ? shown.frame(field, record, name) : null} />
            })}
            {marked && <UnsettledMark records={[record.id]} />}
          </div>
        )
      })}
      {groups.map((group) => {
        const parts = list.row.map((item, at) => {
          const level = groupFields.findIndex((field) => field.id === item)
          if (level >= 0) {
            const by = groupFields[level]!
            return <RowPart key={at} title={at === 0} frame={{ field: by.id, name: by.name || 'Untitled', parts: [labels(group.values)[level]!] }} />
          }
          // A row stands for every record in its group, so a field the group is not gathered by is shown for each of them.
          const field = fieldOf(item)
          const gathered = field ? group.records.flatMap((record) => shown.frame(field, record, name)?.parts.join('\n') ?? []) : []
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
      {groups.length === 0 && apart.length === 0 && (typed.trim() !== '' || !startable) && <p className="records__empty pages__empty">{nothing}</p>}
      {startable && (
        <input
          className="table__input pages__start"
          value={draft}
          placeholder={`Add ${(groupField.name || 'a group').toLowerCase()}`}
          aria-label={`Add ${groupField.name || 'a group'}`}
          {...addable(full)}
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

/** A record opened as a page: where it is, what can be done with it, and under that whatever lays it out. */
function RecordFrame({ handle, record, documentTitle, children }: { handle: DocHandle; record: RecordItem; documentTitle: string; children: ReactNode }) {
  const data = useData()
  const shown = useShown()
  // Nothing about a record is changed while the document is being changed, its deletion included.
  const readOnly = useReadOnly() || useContext(Editing)
  const glows = useGlows(handle)
  const open = useContext(OpenRecord)

  return (
    <article className={glows.has(`${record.id}|`) ? 'page is-lit' : 'page'}>
      <Lit glow={glows.get(`${record.id}|`)} named />
      <nav className="page__crumbs" aria-label="Where this record is">
        <button type="button" onClick={() => open(null)}>
          {documentTitle}
        </button>
        <span aria-hidden="true">›</span>
        <span aria-current="page">
          <Title from={shown} record={record} />
        </span>
        {!readOnly && (
          <Menu label="⋯" title="Record actions" align="right" className="page__actions">
            {(close) => (
              <button
                type="button"
                className="is-danger"
                onClick={() => {
                  close()
                  if (removeRecord(data, record)) open(null)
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
  const data = useData()
  const readOnly = useReadOnly()
  const version = useVersion()
  const glows = useGlows(handle)
  const named = useShown().nameField(record.parent?.field ?? null)
  const title = isUnsettled(named) ? undefined : named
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
      ) : field.id === title?.id && !version && !record.conflicts?.[field.id] ? (
        <Cell field={field} choices={[]} value={record.values[field.id] ?? null} readOnly={readOnly} naming onChange={(value) => data.change([setting(record.id, field, value)])} />
      ) : (
        <FieldValue handle={handle} field={field} record={record} readOnly={readOnly} />
      )}
    </div>
  )
}

/**
 * One block drawn where it stands: as what the document opens on, inside a
 * block that holds it, or as the page a row opened. `record` is the record the
 * nearest record block around it lays out, `passed` what the blocks around it
 * say of filtering, order and grouping, and `where` what the group whose row
 * opened it shares.
 */
function BlockContent({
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
  const shown = useShown()
  const block = shown.block(id)
  const [tab, setTab] = useState(() => lastTab.get(`${doc.guid}:${id}`) ?? null)
  const version = useVersion()
  const was = useWas()
  // While the document is being changed a block shows what it has, and where it has no record to show, what would stand there.
  const editing = useContext(Editing)
  const data = useData()
  const fixed = useReadOnly()
  if (!block || depth > DEEPEST) return <p className="records__empty">This block no longer exists.</p>

  // A block wired to a table or field the document does not hold shows nothing of it, and says what it lacks.
  const lacking = block.kind !== 'record' || record || editing ? shown.lacking(id) : []
  if (lacking.length > 0) {
    return (
      <p className="blocks__unwired" role="note">
        <strong>{called(shown, block)}</strong> shows nothing until it is wired: it lacks {lackingSaid(lacking)}. {editing ? 'Open it to wire it.' : 'Edit the document to wire it.'}
      </p>
    )
  }

  if (block.kind === 'code') {
    // Its script changes nothing while the document is being arranged or an earlier state of it is being looked at.
    const coded = <CodedBlock block={block} data={data} record={record?.id} readOnly={block.readOnly === true || fixed || editing || version !== null} />
    return headed ? (
      <section className="page__section">
        {block.name !== '' && <h3>{block.name}</h3>}
        {coded}
      </section>
    ) : (
      <div className="document__coded">{coded}</div>
    )
  }

  if (block.kind === 'field') {
    const field = shown.field(block.field)
    if (!field) return null
    if (!record || field.parent !== (record.parent?.field ?? null)) {
      return editing ? (
        <div className="edit__placeholder">
          <strong>{field.name || 'Untitled'}</strong>
          <span className="records__empty">—</span>
        </div>
      ) : null
    }
    const row = <FieldRow handle={handle} record={record} field={field} />
    return block.readOnly || editing ? <ReadOnlyProvider value>{row}</ReadOnlyProvider> : row
  }

  if (block.kind === 'text') {
    const words = blockText(doc, id)
    // Fixed wording nobody has written yet leaves no gap where it will stand.
    if (!block.editable && words.length === 0) return editing ? <p className="records__empty">Fixed wording, not written yet. Open this block to write it.</p> : null
    const frame = `${headed ? 'blocks__text' : 'document__text'}${block.editable ? '' : ' blocks__text--fixed'}`
    // At a version, words the changeset changed are shown as what went and what came.
    const before = version && was?.block(id)?.kind === 'text' ? fragmentText(blockText(version.before, id)) : null
    if (before !== null && before !== fragmentText(words)) {
      return (
        <div className={frame}>
          <TextDiff before={before} after={fragmentText(words)} />
        </div>
      )
    }
    const editor = <RichTextEditor fragment={words} handle={handle} placeholder={block.name || 'Write here'} plain={block.plain} framed />
    // Wording that is not typed while the document is used reads as part of the page: no toolbar, no box, and nothing to type into.
    return <div className={frame}>{block.editable && !editing ? editor : <ReadOnlyProvider value>{editor}</ReadOnlyProvider>}</div>
  }

  if (block.kind === 'tabs' || block.kind === 'stack' || block.kind === 'columns' || block.kind === 'record') {
    // A record block lays out the record it is handed, and without one has nothing to lay out.
    if (block.kind === 'record' && (!record || block.of !== record.parent?.field) && !(editing && !record)) return null
    const held = blocksIn(shown, id)
    const inner = { handle, record, passed: handedOn(passed, block), depth: depth + 1 }
    const heading = block.kind !== 'record' && block.heading ? <h3 className="blocks__heading">{block.heading}</h3> : null
    if (block.kind !== 'tabs') {
      const stacked = held.map((each) => <BlockBody key={each.id} id={each.id} headed {...inner} />)
      // A record's blocks stand straight on its page; a stack keeps its own together under its heading.
      if (block.kind === 'record') return <>{stacked}</>
      return block.kind === 'columns' ? (
        <div className="blocks__stack">
          {heading}
          <div className="blocks__columns">{stacked}</div>
        </div>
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

  if (!shown.tables().some((table) => table.id === block.of)) return null
  // Wired through a reference to the record it is handed, it shows nothing where it is handed none.
  if (block.through && !record) return editing ? <p className="records__empty">Shows the records that point at the record on its page.</p> : null
  const parent = inTable(block.of)
  const narrowed = { ...where, ...(block.through && record ? { [block.through]: record.id } : {}) }
  const through = Object.keys(narrowed).length > 0 ? narrowed : undefined
  const every = shown.fields(block.of, { includeHidden: true })
  const carried = new Set(every.map((field) => field.id))
  const { filters, sort, groupBy } = refined(passed, block, (field) => carried.has(field))
  const scheduled = block.kind === 'upcoming' ? shown.field(block.field) : null
  const body =
    block.kind === 'upcoming' ? (
      scheduled ? (
        <UpcomingLines handle={handle} block={block} handed={block.through ? record?.id : undefined} />
      ) : editing ? (
        <p className="records__empty">Its schedule field is gone. Open this block to choose another.</p>
      ) : null
    ) : block.kind === 'table' ? (
      <RecordsTable handle={handle} parent={parent} through={through} columns={block.fields === 'all' ? undefined : block.fields} groupBy={groupBy} sort={sort} filters={filters} aggregates={block.aggregates} nestBy={block.nestBy} childrenColumn={block.children} levelKey={`${doc.guid}:${id}`} search={block.search} opens={block.opens} />
    ) : (
      <RecordList
        handle={handle}
        parent={parent}
        through={through}
        list={{ row: block.fields === 'all' ? every.filter((field) => !field.hidden).map((field) => field.id) : block.fields, filters, sort, groupBy, emptyGroups: block.emptyGroups, opens: block.opens, nestBy: block.nestBy, search: block.search, tick: block.tick, numbering: block.numbering }}
      />
    )
  // A block set to only show is drawn as a document the reader cannot change is: every control that would change something is off.
  const guarded = block.readOnly || editing ? <ReadOnlyProvider value>{body}</ReadOnlyProvider> : body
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
 * A block as the document shows it. While the document is being changed it
 * stands in an outline under a handle that opens its setup in place, and a
 * block that holds others ends with a place to add one.
 */
function BlockBody(props: Parameters<typeof BlockContent>[0]) {
  const editing = useContext(Editing)
  const reach = useReach(props.handle.doc)
  const [open, setOpen] = useState(false)
  const block = editing ? reach.shown.block(props.id) : null
  if (!block) return <BlockContent {...props} />
  return (
    <div className={open ? 'edit__block is-open' : 'edit__block'}>
      <button type="button" className="edit__handle" aria-expanded={open} title="Change this block" onClick={() => setOpen(!open)}>
        <span className="edit__kind">{KIND_NAMES[block.kind]}</span> {called(reach.shown, block)} <span aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {open && <BlockSetup reach={reach} handle={props.handle} block={block} />}
      <BlockContent {...props} />
      {HOLDERS.includes(block.kind) && <AddBlock reach={reach} holder={block.id} />}
    </div>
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
  const shown = useShown()
  const name = useContext(PersonNames)
  const open = useContext(OpenRecord)
  const editing = useContext(Editing)
  const table = record?.parent?.field ?? null
  const block = id !== null ? shown.block(id) : table !== null ? recordBlockOf(shown, table) : null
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
        {shown.fields(table).map((field) => (
          <FieldRow key={field.id} handle={handle} record={record} field={field} />
        ))}
      </RecordFrame>
    )
  }

  const many = block && (block.kind === 'table' || block.kind === 'list') ? block : null
  // A block that only a row opens, or that nothing opens, is reached from the list of every block while the document is being changed.
  if (editing && block && !many) {
    return (
      <article className="page">
        <nav className="page__crumbs" aria-label="Where this is">
          <button type="button" onClick={() => open(null)}>
            {documentTitle}
          </button>
          <span aria-hidden="true">›</span>
          <span aria-current="page">{called(shown, block)}</span>
        </nav>
        <BlockBody handle={handle} id={block.id} />
      </article>
    )
  }
  // Opened from a row of the table it shows, a block that nests shows what stands under that row's record.
  const under = many?.nestBy && record ? { ...where, [many.nestBy]: record.id } : where
  const narrowed = Object.entries(where ?? {}).flatMap(([fieldId, value]) => {
    const field = shown.field(fieldId)
    return field ? [{ field, value }] : []
  })
  // What the records shown all point at leads back there; what else they share names the page.
  const pointedAt = narrowed.flatMap(({ field, value }) => (field.kind === 'reference' && typeof value === 'string' ? (shown.record(value) ?? []) : []))
  const shared = narrowed.filter(({ field }) => field.kind !== 'reference').map(({ field, value }) => groupLabel(shown, field, value, name))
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
              <Title from={shown} record={each} />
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

/**
 * A list's records, one line each. The first field is what a line is called,
 * a leading checkbox ticks it off, and where the list nests, each line stands
 * indented under the one it points at, the whole tree at once, numbered by
 * where it stands when the list says so. A line whose list opens a block is
 * one button that opens it; any other is edited where it is.
 */
function RecordLines({ handle, list, parent, through }: ListProps) {
  const data = useData()
  const shown = useShown()
  const before = useWas()
  const readOnly = useReadOnly()
  const name = useContext(PersonNames)
  const open = useContext(OpenBlock)
  const fields = shown.fields(parent.field, { includeHidden: true })
  const [title, ...rest] = list.row.flatMap((id) => fields.filter((field) => field.id === id && !fixed(through, id)))
  const tick = fields.find((field) => field.id === list.tick && field.kind === 'checkbox')
  const nestField = fields.find((field) => field.id === list.nestBy && nests(field) && !fixed(through, field.id))
  const version = useVersion()
  const glows = useGlows(handle)
  const full = useRefusing()
  const live = pointing(shown.records(parent.field), through)
  const listed = before ? withGone(live, pointing(before.records(parent.field), through), (id) => shown.record(id) !== null) : { records: live, gone: NO_RECORDS }
  const [sought, setSought] = useState('')
  const searching = list.search === true && sought.trim() !== ''
  const said = (record: RecordItem) => [title, ...rest].flatMap((field) => (field ? (shown.frame(field, record, name)?.parts ?? []) : []))
  // A line that passes keeps the lines it stands under, so what is left is still a tree.
  const tree = nest(listed.records, nestField?.id)
  const arranged = arrange(tree, { through: pointer(through), filters: list.filters, fields, sort: list.sort, nestBy: nestField?.id })
  const compare = sortOf(shown, fields, list.sort)
  const found = <T extends RecordItem>(among: T[]) => (searching ? among.filter((record) => rowMatches(said(record), sought)) : among)
  const rows = outline(found(arranged.placed), compare)
  const apartRows = outline(found(arranged.unplaced))
  const shownIds = rows.map((row) => row.record.id)
  const drawn = new Set([title, ...rest, tick].flatMap((field) => field?.id ?? []))
  const reads = placedBy(through, { filters: list.filters, sort: list.sort, nestBy: nestField?.id })
  const target = list.opens
  const lineActions = rowActions({ kind: 'list', nests: nestField !== undefined, opens: target })
  const [draft, setDraft] = useState('')
  // A line is added by typing what it is called, where a text field says that.
  const typed = title?.kind === 'text' && !readOnly
  const add = () => {
    const text = draft.trim()
    if (text === '' || !title) return
    data.change([adding(shown, parent, { ...pointed(through), [title.id]: text })])
    setDraft('')
  }
  const still = readOnly || version !== null || compare !== undefined || searching
  const indent = (depth: number) => (depth > 0 ? { paddingLeft: 4 + depth * 24 } : undefined)

  const drawLine = ({ record, depth, index, path, siblings, closing }: OutlineRow<RecordItem>, at: number, setApart = false) => {
    const left = version && listed.gone.has(record.id) ? version : null
    const source = left && before ? before : shown
    const glow = left ? { record: record.id, field: null, writer: left.writer, hue: left.hue, at: left.at } : glowOn(glows, record.id)
    return (
      <Fragment key={record.id}>
        <SortableRow
          id={record.id}
          index={at}
          fixed={still || setApart}
          style={indent(depth)}
          className={`checklist__row${tick && record.values[tick.id] === true ? ' is-ticked' : ''}${glow ? ' is-lit' : ''}${left ? ' is-gone' : ''}`}
        >
          <Lit glow={glow} named exact={glow?.field === null || (glow !== undefined && glow.field !== null && drawn.has(glow.field))} gone={left !== null} />
          {list.numbering && !setApart && <span className="records__number checklist__number">{numberOf(path, list.numbering)}</span>}
          {tick && unsettledIn(record, tick.id) ? (
            <UnsettledTick label={`${tick.name || 'Ticked'}: ${source.title(record)}`} record={record.id} />
          ) : tick && (
            <input
              type="checkbox"
              checked={record.values[tick.id] === true}
              disabled={readOnly}
              aria-label={`${tick.name || 'Ticked'}: ${source.title(record)}`}
              onChange={(event) => data.change([setting(record.id, tick, event.target.checked ? true : null)])}
            />
          )}
          {title ? <FieldValue handle={handle} field={title} record={record} readOnly={readOnly} gone={left !== null} /> : <span className="records__empty">Untitled</span>}
          {rest.map((field) => (
            <FieldValue key={field.id} handle={handle} field={field} record={record} readOnly={readOnly} gone={left !== null} />
          ))}
          {setApart && markedApart(record, reads, [...drawn]) && <UnsettledMark records={[record.id]} />}
          {target && lineActions.includes('open') && !left && (
            <button type="button" className="checklist__open" title="Open" aria-label={`Open ${source.title(record) || 'this line'}`} onClick={() => open(target, { record: record.id })}>
              ›
            </button>
          )}
          {!readOnly && !nestField && (
            <button type="button" className="checklist__remove" title="Remove" onClick={() => removeRecord(data, record)}>
              ✕
            </button>
          )}
          {!readOnly && nestField && (
            <Menu label="⋯" title="Line actions" align="right">
              {(close) => (
                <>
                  <button type="button" {...addable(full)} onClick={() => { data.change([adding(shown, parent, { ...pointed(through), [nestField.id]: record.id })]); close() }}>
                    Add under
                  </button>
                  <button type="button" disabled={setApart || index === 0} onClick={() => { data.change([setting(record.id, nestField, siblings[index - 1]!.id)]); close() }}>
                    Indent
                  </button>
                  <button
                    type="button"
                    disabled={setApart || (record.under === null && record.closes === null)}
                    onClick={() => {
                      // A line a circle is drawn from is taken out of it; any other moves beside the one it was under.
                      const above = rows.find((row) => row.record.id === record.under)
                      data.change([setting(record.id, nestField, above?.record.under ?? null)])
                      close()
                    }}
                  >
                    Outdent
                  </button>
                  <button type="button" className="is-danger" onClick={() => { close(); removeRecord(data, record) }}>
                    Delete
                  </button>
                </>
              )}
            </Menu>
          )}
        </SortableRow>
        {closing.map((back) => (
          <div key={`back:${back.id}`} className="checklist__row pages__back" style={indent(depth + 1)} title={BACK_TITLE}>
            ↩ <Title from={shown} record={back} />
          </div>
        ))}
      </Fragment>
    )
  }

  return (
    <DragDropProvider
      sensors={DRAG_SENSORS}
      onDragEnd={(event) => {
        const source = event.operation.source
        if (event.canceled || !isSortable(source) || source.sortable.index === source.sortable.initialIndex) return
        data.change([{ op: 'move_record', record: String(source.id), among: shownIds, index: source.sortable.index, ...(nestField ? { nestBy: nestField.id } : {}) }])
      }}
    >
      <div className="checklist">
        {list.search && <SearchBox value={sought} onChange={setSought} />}
        {apartRows.length > 0 && <ApartHeading count={apartRows.filter((row) => row.depth === 0).length} />}
        {apartRows.map((row, at) => drawLine(row, at, true))}
        {rows.map((row, at) => drawLine(row, at))}
        {rows.length === 0 && apartRows.length === 0 && (!typed || searching) && <p className="records__empty">{searching ? 'Nothing matches.' : 'Nothing here yet.'}</p>}
        {typed ? (
          <div className="checklist__row checklist__row--new">
            <textarea
              className="table__input"
              rows={1}
              value={draft}
              placeholder={`Add ${(title.name || 'one').toLowerCase()}`}
              aria-label={`Add ${title.name || 'one'}`}
              {...addable(full)}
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
        ) : (
          // What a line is called cannot be typed here, so a new one is made empty and opened where its list opens one.
          !readOnly &&
          target && (
            <button type="button" className="records__new" {...addable(full)} onClick={() => open(target, { record: data.change([adding(shown, parent, pointed(through))])[0]!.id })}>
              + New
            </button>
          )
        )}
      </div>
    </DragDropProvider>
  )
}

/**
 * What is coming for the records an upcoming block covers, soonest first,
 * read through the channel as the block shows them. The occurrence due now
 * is ticked off here, and the ones after it follow from that.
 */
function UpcomingLines({ handle, block, handed }: { handle: DocHandle; block: Extract<Block, { kind: 'upcoming' }>; /** The record it is handed, where it shows only the records that point at one. */ handed?: string }) {
  const readOnly = useReadOnly()
  const openBlock = useContext(OpenBlock)
  const data = useData()
  useChanges(data)
  const version = useVersion()
  const glows = useGlows(handle)
  const before = version?.before
  const upcomingBefore = useWas()?.block(block.id)?.kind === 'upcoming'
  const was = useMemo(() => (before && upcomingBefore ? channelOf(before) : null), [before, upcomingBefore])
  const days = block.days ?? UPCOMING_DAYS
  const naming = data.structure().tables.find((table) => table.id === block.of)
  const called = naming?.nameBy
  // A version forecasts from its own day, so it lists what its writer had coming.
  const asOf = version ? new Date(version.at) : undefined
  const read = data.readBlock(block.id, handed)
  const coming = (from: Channel) =>
    forecast(
      (from === data ? read : from.readBlock(block.id, handed)).records.map((record) => ({ of: record, schedule: record.values[block.field] as Schedule, outcomes: record.outcomes?.[block.field] ?? [] })),
      days,
      asOf,
    )
  // What a record is called, with what stands for a name that is unsettled.
  const titleOf = (record: ReadRecord): string | Unsettled => {
    if (naming?.unsettled?.includes('nameBy')) return UNSETTLED
    if (called === undefined) return 'Untitled'
    if (record.unsettled?.includes(called)) return UNSETTLED
    const name = record.values[called]
    return typeof name === 'string' && name !== '' ? name : 'Untitled'
  }
  const stood = () => {
    try {
      return was ? coming(was) : []
    } catch {
      // The record it is handed was not there before the change.
      return []
    }
  }
  const lines = withTaken(coming(data), stood(), (line) => `${line.of.id}:${line.scheduled}`)
  // One record can have several lines coming, and its mark stands on the first.
  const marked = new Set<string>()
  const markOf = (record: string, taken: boolean): Glow | undefined => {
    if (marked.has(record)) return undefined
    const changed = version && taken ? [...version.changed].find((key) => key === `${record}|${block.field}`) ?? [...version.changed].find((key) => key.startsWith(`${record}|`)) : undefined
    const glow = version && changed !== undefined ? { record, field: changed.slice(record.length + 1) || null, writer: version.writer, hue: version.hue, at: version.at } : glowOn(glows, record)
    if (glow) marked.add(record)
    return glow
  }
  return (
    <div className="upcoming">
      <p className="upcoming__span">Next {days} days</p>
      {lines.length === 0 && read.unplaced.length === 0 && <p className="records__empty">Nothing scheduled.</p>}
      {read.unplaced.length > 0 && (
        <>
          <ApartHeading count={read.unplaced.length} />
          <ul>
            {read.unplaced.map((record) => {
              const title = titleOf(record)
              return (
                <li key={record.id}>
                  <span className="upcoming__label">{isUnsettled(title) ? <UnsettledName /> : title}</span>
                  <UnsettledMark records={[record.id]} />
                  {block.opens && (
                    <button type="button" className="checklist__open" title="Open" aria-label={`Open ${isUnsettled(title) ? UNSETTLED_WORDS : title}`} onClick={() => openBlock(block.opens!, { record: record.id })}>
                      ›
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
      <ul>
        {lines.map(({ line, taken }) => {
          const record = line.of
          const glow = markOf(record.id, taken)
          const when = whenLabel(record.values[block.field] as Schedule, line.date, asOf)
          const named = titleOf(record)
          const title = isUnsettled(named) ? UNSETTLED_WORDS : named
          return (
            <li key={`${record.id}:${line.scheduled}${taken ? ':taken' : ''}`} className={`${when.overdue ? 'is-overdue' : ''}${glow ? ' is-lit' : ''}${taken ? ' is-gone' : ''}`}>
              <Lit glow={glow} named exact={glow?.field === null || glow?.field === block.field || glow?.field === called} gone={taken && glow?.field === null} />
              <span className="upcoming__date">{when.text}</span>
              <span className="upcoming__label">{isUnsettled(named) ? <UnsettledName /> : title}</span>
              {when.overdue && <span className="upcoming__note">overdue</span>}
              {line.projected && (
                <span className="upcoming__note" title="Assumes the earlier ones are completed on time">
                  estimated
                </span>
              )}
              {line.due && !readOnly && (
                <button type="button" className="upcoming__done" title="Mark done" aria-label={`Mark ${title} done`} onClick={() => data.change([{ op: 'set_outcome', record: record.id, field: block.field, scheduled: line.scheduled, state: 'done', on: line.today }])}>
                  ✓
                </button>
              )}
              {block.opens && !taken && (
                <button type="button" className="checklist__open" title="Open" aria-label={`Open ${title}`} onClick={() => openBlock(block.opens!, { record: record.id })}>
                  ›
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** Every record a reference field that holds several points at, each opened by its name and taken away by its ✕, with the rest of the table it points at to add from. */
function LinksCell({ from, field, held, readOnly, onAdd, onRemove }: { from: Reading; field: Field; held: string[]; readOnly: boolean; onAdd: (to: string) => void; onRemove: (to: string) => void }) {
  const open = useContext(OpenRecord)
  if (!field.target) return <span className="records__calculated">Not set up</span>
  const targets = from.records(field.target.level)
  const targetOf = (id: string) => targets.find((each) => each.id === id)
  const labelOf = (id: string) => {
    const target = targetOf(id)
    return target ? from.title(target) : 'Untitled'
  }
  return (
    <span className="records__links">
      {held.map((to) => (
        <span key={to} className="records__chip">
          <button type="button" title="Open it" onClick={() => open(to)}>
            {targetOf(to) ? <Title from={from} record={targetOf(to)!} /> : 'Untitled'}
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
                {pickedAs(from, target)}
              </option>
            ))}
        </select>
      )}
    </span>
  )
}

function PersonCell({
  name,
  value,
  readOnly,
  onChange,
}: {
  name: string
  value: string | null
  readOnly: boolean
  onChange: (person: { id: string; name: string } | null) => void
}) {
  const members = useContext(Members)
  const called = useContext(PersonNames)
  const gone = value !== null && !members.some((member) => member.userId === value)
  return (
    <Sized kind="choice" text={value === null ? '—' : called(value)}>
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
        {gone && <option value={value}>{called(value)}</option>}
        {members.map((member) => (
          <option key={member.userId} value={member.userId}>
            {member.name}
          </option>
        ))}
      </select>
    </Sized>
  )
}

/** What a record is listed as where it is picked from, marked where its name is unsettled. */
const pickedAs = (from: Reading, record: RecordItem) => (from.name(record) === UNSETTLED ? `⚠ ${UNSETTLED_WORDS}` : from.title(record))

/** One record of another table, picked by name, with a way through to it. */
function ReferenceCell({
  from,
  field,
  value,
  readOnly,
  onChange,
}: {
  from: Reading
  field: Field
  value: string | null
  readOnly: boolean
  onChange: (value: string | null) => void
}) {
  const open = useContext(OpenRecord)
  if (!field.target) return <span className="records__calculated">Not set up</span>
  const targets = from.records(field.target.level)
  const chosen = targets.find((target) => target.id === value)
  return (
    <span className="records__reference">
      <Sized kind="choice" text={chosenLabel(targets.map((target) => ({ value: target.id, label: pickedAs(from, target) })), value, 'None')}>
        <select
          aria-label={field.name || 'Reference'}
          className={chosen && from.name(chosen) === UNSETTLED ? 'is-unsettled' : undefined}
          value={value ?? ''}
          disabled={readOnly}
          onChange={(event) => onChange(event.target.value || null)}
        >
          <option value="">None</option>
          {targets.map((target) => (
            <option key={target.id} value={target.id}>
              {pickedAs(from, target)}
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
  const typing = useTypingRefused()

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
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (typing.takes(draft, event.target.value)) setDraft(event.target.value)
    },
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
