import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import type * as Y from 'yjs'
import { channelOf, type Change, type Channel } from '@mind-meld/document/collab/channel'
import { touchListed } from '@mind-meld/document/collab/collection-list'
import { contextFor, roomFor } from '../collab/docs'
import { useRefusing } from '../collab/fullness'
import type { DocHandle } from '../collab/docs'
import { namedWriters, barHeight, glowsOf, madeOn, openWalk, type Changeset, type Session, type Walk } from '@mind-meld/document/collab/history-walk'
import { downloadHistory } from '@mind-meld/document/collab/history-download'
import { createColours, paint, type Colours } from '../collab/colours'
import type { NamedWriter } from '../collab/highlights'
import { standingHandle } from '../collab/standing'
import { readingOf, type Reading } from '@mind-meld/document/collab/reading'
import { rememberedName } from '@mind-meld/document/collab/records'
import { NoRoom, OperationError, type Past } from '@mind-meld/document/collab/operations'
import { addable } from '../lib/fullness'
import { diffWords } from '../lib/text-diff'
import { VersionProvider, type Version } from '../collab/version'
import { ReadOnlyProvider, useReadOnlyGuard } from '../collab/read-only'
import { setHistoryOpen } from '../lib/history-open'
import { buildHash, useRoute } from '../lib/router'
import type { ListedDocument } from '@mind-meld/document/lib/types'
import { DocumentBody, useReading } from './RecordsView'
import { StructurePanel } from './StructurePanel'
import { BlockMenu } from './BlockMenu'

const DAY = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
const TIME = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const dayAndTime = (at: number) => `${DAY.format(at)}, ${TIME.format(at)}`

interface History {
  walk: Walk
  people: Record<string, string>
  /** False when names could not be looked up, so nobody missing from `people` reads as deleted. */
  looked: boolean
  /** Everyone who made a change, in the order they first did. */
  writers: NamedWriter[]
  /** The colour each of them shows in, handed out in that order when the history is opened. */
  colours: Colours
  largest: number
}

/** The one change being restored: a field of a record, with no field a record the changeset deleted, with no record a field it removed. */
interface Picked {
  record: string | null
  field: string | null
  top: number
}

/** The versions a restore reads from, by number: the one on screen and the one before it. */
interface Versions {
  after: number
  before: number
}

/** One copy of the document as a restore reads it: what it holds, and what it calls the people it names. */
interface Side {
  reading: Reading
  personName: (id: string) => string
}

const sideOf = (doc: Y.Doc, reading: Reading): Side => ({ reading, personName: (id) => rememberedName(doc, id) ?? 'Former member' })

/** Whether a version has a structure to show: a table or a block. */
const structured = (at: Reading): boolean => at.tables().length > 0 || at.blocks().length > 0

/** The version on screen: a copy of the document standing at it. */
interface Shown {
  index: number
  doc: Y.Doc
  /** The version on screen and the one before it, as a restore reads them. */
  after: Side
  before: Side
  handle: DocHandle
  version: Version
  /** What the changeset touched, as the keys its marks carry. */
  spots: string[]
  /** Where its writer made it, while this version still holds that: a block the document opens on, or the address of a page. */
  open?: string
  page?: string
}

/**
 * A document's history, in the document's own place. The whole of it is
 * fetched once on opening, and every version after that is worked out here.
 */
export function HistoryView({
  collectionId,
  listed,
  live,
  listDoc,
  canRestore,
}: {
  collectionId: string
  listed: ListedDocument
  /** The document as it is now, which a restore changes. */
  live: DocHandle
  listDoc: Y.Doc
  /** Whether this account may change the document. */
  canRestore: boolean
}) {
  const room = roomFor(listed.type, listed.id)
  const [history, setHistory] = useState<History | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  // How much of the history has arrived, from 0 to 1, while it is being opened.
  const [arrived, setArrived] = useState(0)
  const [shown, setShown] = useState<Shown | null>(null)
  const [picking, setPicking] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const full = useRefusing()
  const [picked, setPicked] = useState<Picked | null>(null)
  // Whether the version shows its structure in place of its blocks.
  const [structure, setStructure] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const standing = useRef<ReturnType<typeof standingHandle> | null>(null)
  const close = useCallback(() => setHistoryOpen(listed.id, false), [listed.id])

  const pick = useCallback((record: string | null, field: string | null) => {
    const box = body.current?.parentElement
    const mark = [...(body.current?.querySelectorAll<HTMLElement>('[data-change]') ?? [])].find((each) => each.dataset.change === `${record ?? ''}|${field ?? ''}`)
    // The restoring opens where the change is, as far as there is room for it below.
    const top = box && mark ? Math.max(12, Math.min(mark.getBoundingClientRect().top - box.getBoundingClientRect().top - 34, box.clientHeight - 320)) : 12
    setPicked({ record, field, top })
  }, [])

  const go = useCallback(
    (from: History, index: number) => {
      const changeset = from.walk.changesets[index]
      if (!changeset) return
      const { doc, before, spots } = from.walk.at(index)
      const writer = namedWriters(from.people, changeset.by, from.looked)
      const hue = from.colours.hueOf(writer)
      if (standing.current?.handle.doc !== doc) standing.current = standingHandle(room, doc, from.colours)
      standing.current.show(glowsOf(spots, writer, hue, changeset.to))
      setPicked(null)
      const keys = spots.map(([record, field]) => `${record ?? ''}|${field ?? ''}`)
      const reading = readingOf(channelOf(doc))
      const made = madeOn(reading, changeset.seen)
      const here = { collectionId, type: listed.type, id: listed.id }
      const place = made === null ? {} : 'open' in made ? { open: made.open, page: buildHash(here) } : { page: buildHash({ ...here, ...made.page }) }
      setShown({ index, doc, after: sideOf(doc, reading), before: sideOf(before, readingOf(channelOf(before))), handle: standing.current.handle, version: { before, writer, hue, at: changeset.to, changed: new Set(keys), ...(canRestore ? { pick } : {}) }, spots: keys, ...place })
      // A changeset that changed only the structure is shown on the structure, where its changes are.
      setStructure(spots.length > 0 && spots.every(([record]) => record === null) && structured(reading))
    },
    [room, canRestore, pick, collectionId, listed.type, listed.id],
  )

  useEffect(() => {
    let current = true
    let opened: Walk | null = null
    setHistory(null)
    setShown(null)
    setFailed(null)
    setArrived(0)
    downloadHistory(room, (path) => fetch(path), (fraction) => current && setArrived(fraction)).then(
      (download) => {
        if (!current) return
        const walk = openWalk(download)
        opened = walk
        const writers = new Map<string, NamedWriter>()
        const colours = createColours()
        for (const changeset of walk.changesets) {
          const writer = namedWriters(download.names, changeset.by, !download.unnamed)
          if (writer && !writers.has(writer.name)) writers.set(writer.name, writer)
          colours.hueOf(writer)
        }
        const next = { walk, people: download.names, looked: !download.unnamed, writers: [...writers.values()], colours, largest: Math.max(0, ...walk.changesets.map((changeset) => changeset.size)) }
        setHistory(next)
        if (walk.changesets.length > 0) go(next, walk.changesets.length - 1)
      },
      (error: unknown) => {
        if (current) setFailed(navigator.onLine ? (error instanceof Error ? error.message : 'The history could not be opened.') : 'History needs a connection. Try again when you are back online.')
      },
    )
    return () => {
      current = false
      opened?.destroy()
    }
  }, [room, go])

  useReadOnlyGuard(shown?.doc ?? null, true)

  // Every restore is made in the live document through its channel, from the versions this screen already holds.
  const versions = useMemo<Versions | null>(() => {
    if (!history || !shown) return null
    const { changesets, oldest } = history.walk
    return { after: changesets[shown.index]!.version, before: changesets[shown.index - 1]?.version ?? oldest }
  }, [history, shown])
  const data = useMemo(() => {
    const held = new Map<number, Past>()
    if (history && shown && versions) {
      const { changesets } = history.walk
      held.set(versions.after, { doc: shown.doc, at: changesets[shown.index]!.to })
      held.set(versions.before, { doc: shown.version.before, at: changesets[shown.index - 1]?.to ?? null })
    }
    return channelOf(live.doc, () => ({ ...contextFor(live.doc), past: (version) => held.get(version) }))
  }, [live.doc, history, shown, versions])
  // The menu offers what the live document opens through, and a restore measures itself against it.
  const now = useReading(useMemo(() => channelOf(live.doc), [live.doc]))
  const current = useMemo(() => sideOf(live.doc, now), [live.doc, now])

  // Each thing the changeset on screen changed that this screen shows, in reading order.
  const [changes, setChanges] = useState<string[]>([])
  const [change, setChange] = useState(0)
  const toChange = useCallback((keys: string[], index: number) => {
    setChange(index)
    const marks = body.current?.querySelectorAll<HTMLElement>('[data-change]') ?? []
    let first: HTMLElement | null = null
    for (const mark of marks) {
      const here = mark.dataset.change === keys[index]
      mark.toggleAttribute('data-current', here)
      if (here) first ??= mark
    }
    first?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [])
  // The places this version has yet to look for its change. It looks in each once, then leaves the screen to the person.
  const looking = useRef<{ index: number; places: string[] | null }>({ index: -1, places: [] })
  const [route, navigate] = useRoute()
  useLayoutEffect(() => {
    if (!shown) return
    const marks = [...(body.current?.querySelectorAll<HTMLElement>('[data-change]') ?? [])]
    const keys = [...new Set(marks.map((mark) => mark.dataset.change!))]
    setChanges(keys)
    toChange(keys, 0)

    if (looking.current.index !== shown.index) {
      looking.current = { index: shown.index, places: null }
      // A change is shown where its writer made it, before anywhere else that shows it.
      if (!structure && shown.page !== undefined && shown.page !== location.hash) {
        window.history.replaceState(null, '', shown.page)
        window.dispatchEvent(new HashChangeEvent('hashchange'))
        return
      }
    }
    const exact = new Set(marks.filter((mark) => mark.dataset.exact !== undefined).map((mark) => mark.dataset.change))
    const missing = shown.spots.find((spot) => !exact.has(spot))
    // A changeset that only deleted things touched nothing that is left, and shows by the marks on what it took.
    // The structure is one page, with nowhere further to look.
    if (structure || (missing === undefined && (shown.spots.length > 0 || marks.length > 0))) looking.current.places = []
    if (looking.current.places === null) {
      // What the document opens on, then the changed record's own page.
      const here = { collectionId, type: listed.type, id: listed.id }
      const record = missing?.split('|')[0]
      looking.current.places = [buildHash(here), ...(record ? [buildHash({ ...here, record })] : [])].filter((place) => place !== location.hash)
    }
    const next = looking.current.places.shift()
    if (next === undefined) return
    // Following a change is not somewhere the person went, so it leaves no step for the back button.
    window.history.replaceState(null, '', next)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  }, [shown, structure, route, toChange, collectionId, listed.type, listed.id])

  // The arrow keys work from the moment there is a version to step from.
  const ready = shown !== null
  useEffect(() => {
    if (ready) root.current?.focus({ preventScroll: true })
  }, [ready])

  if (failed !== null || !history || !shown || !versions) {
    const empty = history !== null && history.walk.changesets.length === 0
    return (
      <div className="doc history">
        <div className="history__notice">
          {failed !== null ? <p>{failed}</p> : empty ? <p>No history is kept for this document yet.</p> : <p>Opening history…{arrived > 0 && ` ${Math.floor(arrived * 100)}%`}</p>}
          <button type="button" className="button" onClick={close}>
            Close history
          </button>
        </div>
      </div>
    )
  }

  const { walk } = history
  const changeset = walk.changesets[shown.index]!
  const session = walk.sessions[changeset.session]!
  const writer = namedWriters(history.people, changeset.by, history.looked)
  const toSession = (index: number) => {
    const target = walk.sessions[index]
    if (target) go(history, target.last)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && (picking || restoring || picked)) {
      setPicking(false)
      setRestoring(false)
      setPicked(null)
      return
    }
    if (restoring || picked) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const target = event.target as HTMLElement
    if (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return
    event.preventDefault()
    const by = event.key === 'ArrowLeft' ? -1 : 1
    if (event.shiftKey) toSession(changeset.session + by)
    else go(history, shown.index + by)
  }

  return (
    <div className="doc history" ref={root} tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="doc__body doc__body--table">
        <div className="doc__meta">
          <span className="status history__status" title="You are looking at an earlier version. Nothing here can be changed.">
            <span className="status__dot" aria-hidden="true" />
            History
          </span>
          <span>{dayAndTime(changeset.to)}</span>
          {structured(shown.after.reading) && (
            <button type="button" className="history__part" aria-pressed={structure} title={structure ? 'Show what the document held at this version' : 'Show the tables, fields and blocks at this version'} onClick={() => setStructure(!structure)}>
              {structure ? 'Show document' : 'Show structure'}
            </button>
          )}
          <BlockMenu shown={now} documentId={listed.id} onHome={() => navigate({ collectionId, type: listed.type, id: listed.id })} />
        </div>
        <div className="table__scroll" ref={body} inert={picking || restoring || picked !== null}>
          <ReadOnlyProvider value={true}>
            <VersionProvider value={shown.version}>
              {/* A step back stands on a new copy of the document, and nothing drawn from the old one can follow it there. */}
              {structure ? <StructurePanel key={shown.doc.guid} doc={shown.doc} handle={shown.handle} /> : <DocumentBody key={shown.doc.guid} collectionId={collectionId} listed={listed} handle={shown.handle} openOn={shown.open} />}
            </VersionProvider>
          </ReadOnlyProvider>
        </div>
        {(picking || restoring || picked) && (
          <div
            className="history__veil"
            onClick={() => {
              setPicking(false)
              setRestoring(false)
              setPicked(null)
            }}
          />
        )}
        {picked && (
          <RestoreChange
            picked={picked}
            before={shown.before}
            after={shown.after}
            live={current}
            data={data}
            versions={versions}
            hue={shown.version.hue}
            who={`${writer?.name ?? 'Unknown'} · ${dayAndTime(changeset.to)}`}
            onCancel={() => setPicked(null)}
            onDone={() => {
              touchListed(listDoc, listed.id)
              close()
            }}
          />
        )}
        {restoring && (
          <div className="history__confirm" role="alertdialog" aria-label="Restore this version?">
            <h2>Restore the version of {dayAndTime(changeset.to)}?</h2>
            <p>The whole document, its structure and everything in it, goes back to how it was then, for every user.</p>
            <p>Nothing is lost. The restore is saved as a new change on top of the history, so every version since, including the one live now, can still be opened and restored.</p>
            <div className="modal__actions">
              <button
                type="button"
                className="button button--primary"
                autoFocus
                onClick={() => {
                  if (restored(data, { op: 'restore_version', version: versions.after })) touchListed(listDoc, listed.id)
                  close()
                }}
              >
                Restore version
              </button>
              <button type="button" className="button button--ghost" onClick={() => setRestoring(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="history__foot">
        {picking && (
          <SessionPicker
            history={history}
            current={changeset.session}
            onPick={(index) => {
              toSession(index)
              setPicking(false)
            }}
          />
        )}
        <div className="history__bar">
          <Stepper
            name="Session"
            onBack={changeset.session > 0 ? () => toSession(changeset.session - 1) : null}
            onForward={changeset.session < walk.sessions.length - 1 ? () => toSession(changeset.session + 1) : null}
            onOpen={() => setPicking(!picking)}
            open={picking}
          >
            {dayAndTime(session.from)}
          </Stepper>
          <Stepper
            name="Changeset"
            onBack={shown.index > 0 ? () => go(history, shown.index - 1) : null}
            onForward={shown.index < walk.changesets.length - 1 ? () => go(history, shown.index + 1) : null}
          >
            {shown.index - session.first + 1} of {session.last - session.first + 1}
            {writer ? ` · ${writer.name}` : ''}, {TIME.format(changeset.to)}
          </Stepper>
          <Stepper
            name="Change"
            onBack={change > 0 ? () => toChange(changes, change - 1) : null}
            onForward={change < changes.length - 1 ? () => toChange(changes, change + 1) : null}
          >
            {changes.length === 0 ? 'Not on this screen' : `${change + 1} of ${changes.length}`}
          </Stepper>
          <span className="history__spacer" />
          {canRestore && (
            <button type="button" className="button" {...addable(full, 'Put the whole document back the way this version had it')} onClick={() => setRestoring(true)}>
              Restore version
            </button>
          )}
          <button type="button" className="button history__close" aria-label="Close history" title="Close history" onClick={close}>
            ✕
          </button>
        </div>
        <Timeline history={history} index={shown.index} onPick={(index) => go(history, index)} />
        <div className="history__legend">
          {history.writers.map((each) => (
            <span key={each.name}>
              <span className="history__who" style={paint(history.colours.hueOf(each), '--hue') as CSSProperties} />
              {each.name}
            </span>
          ))}
          {walk.changesets.some((each) => each.restored !== undefined) && (
            <span>
              <span className="history__restored">↺</span> Restored an earlier version
            </span>
          )}
          {walk.sessions.some((each) => each.conflicts > 0) && (
            <span>
              <ConflictMark /> Conflict: changed by different users at the same time
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

function Stepper({
  name,
  children,
  onBack,
  onForward,
  onOpen,
  open,
}: {
  name: string
  children: ReactNode
  /** Null where there is nothing further that way. */
  onBack: (() => void) | null
  onForward: (() => void) | null
  /** Given where the label itself opens something. */
  onOpen?: () => void
  open?: boolean
}) {
  const label = (
    <>
      <small>{name}</small>
      <span>{children}</span>
    </>
  )
  return (
    <span className="history__stepper">
      <button type="button" aria-label={`Previous ${name.toLowerCase()}`} disabled={!onBack} onClick={onBack ?? undefined}>
        ‹
      </button>
      {onOpen ? (
        <button type="button" className="history__stepper-label" aria-expanded={open} title={`Choose a ${name.toLowerCase()}`} onClick={onOpen}>
          {label}
        </button>
      ) : (
        <span className="history__stepper-label">{label}</span>
      )}
      <button type="button" aria-label={`Next ${name.toLowerCase()}`} disabled={!onForward} onClick={onForward ?? undefined}>
        ›
      </button>
    </span>
  )
}

/** How long after the strip stops moving the changeset under the pointer is taken as chosen. */
const SETTLE_MS = 140

/**
 * Every changeset as a bar, oldest on the left, sliding under a pointer fixed
 * at the middle: the bar under the pointer is the version on screen.
 */
function Timeline({ history, index, onPick }: { history: History; index: number; onPick: (index: number) => void }) {
  const strip = useRef<HTMLDivElement>(null)
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null)
  const first = useRef(true)
  const { walk } = history

  const centreOf = (bar: HTMLElement) => bar.offsetLeft + bar.offsetWidth / 2

  useLayoutEffect(() => {
    const box = strip.current
    const bar = box?.querySelector<HTMLElement>(`[data-index="${index}"]`)
    if (!box || !bar) return
    box.scrollTo({ left: centreOf(bar) - box.clientWidth / 2, behavior: first.current ? 'instant' : 'smooth' })
    first.current = false
  }, [index])

  useEffect(
    () => () => {
      if (settle.current !== null) clearTimeout(settle.current)
    },
    [],
  )

  const onScroll = () => {
    if (settle.current !== null) clearTimeout(settle.current)
    settle.current = setTimeout(() => {
      const box = strip.current
      if (!box) return
      const middle = box.scrollLeft + box.clientWidth / 2
      let nearest = index
      let distance = Infinity
      for (const bar of box.querySelectorAll<HTMLElement>('[data-index]')) {
        const away = Math.abs(centreOf(bar) - middle)
        if (away < distance) {
          distance = away
          nearest = Number(bar.dataset.index)
        }
      }
      if (nearest !== index) onPick(nearest)
    }, SETTLE_MS)
  }

  return (
    <div className="history__timeline">
      <span className="history__pointer" aria-hidden="true" />
      <div className="history__strip" ref={strip} onScroll={onScroll}>
        <span className="history__pad" />
        {walk.sessions.map((session, at) => (
          <div key={session.first} className={at === walk.changesets[index]!.session ? 'history__session is-current' : 'history__session'}>
            <div className="history__session-name">
              {DAY.format(session.from)} · {TIME.format(session.from)}
            </div>
            <div className="history__bars">
              {walk.changesets.slice(session.first, session.last + 1).map((changeset, offset) => (
                <Bar key={changeset.version} history={history} changeset={changeset} index={session.first + offset} current={session.first + offset === index} onPick={onPick} />
              ))}
            </div>
          </div>
        ))}
        <span className="history__pad" />
      </div>
    </div>
  )
}

function Bar({ history, changeset, index, current, onPick }: { history: History; changeset: Changeset; index: number; current: boolean; onPick: (index: number) => void }) {
  const writer = namedWriters(history.people, changeset.by, history.looked)
  return (
    <button
      type="button"
      tabIndex={-1}
      data-index={index}
      className={current ? 'history__changeset is-current' : 'history__changeset'}
      style={{ ...paint(history.colours.hueOf(writer), '--hue'), height: `${Math.round(barHeight(changeset.size, history.largest) * 100)}%` } as CSSProperties}
      aria-current={current}
      aria-label={`${writer?.name ?? 'Unknown'}, ${dayAndTime(changeset.to)}${changeset.conflicts > 0 ? ', with a conflict' : ''}`}
      title={`${writer?.name ?? 'Unknown'} · ${dayAndTime(changeset.to)}${changeset.restored !== undefined ? ` · restored the version of ${dayAndTime(changeset.restored)}` : ''}`}
      onClick={() => onPick(index)}
    >
      {changeset.conflicts > 0 ? <ConflictMark /> : changeset.restored !== undefined && <span className="history__restored">↺</span>}
    </button>
  )
}

function SessionPicker({ history, current, onPick }: { history: History; current: number; onPick: (index: number) => void }) {
  const { walk } = history
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [])
  const rows = useMemo(() => walk.sessions.map((session, index) => ({ session, index })).reverse(), [walk])

  return (
    <div className="history__picker" role="dialog" aria-label="Sessions" ref={list}>
      <h4>Sessions</h4>
      {rows.map(({ session, index }) => (
        <SessionRow key={session.first} history={history} session={session} current={index === current} onPick={() => onPick(index)} />
      ))}
    </div>
  )
}

function SessionRow({ history, session, current, onPick }: { history: History; session: Session; current: boolean; onPick: () => void }) {
  const changesets = history.walk.changesets.slice(session.first, session.last + 1)
  const writers = new Map<string, NamedWriter>()
  for (const changeset of changesets) {
    const writer = namedWriters(history.people, changeset.by, history.looked)
    if (writer) writers.set(writer.name, writer)
  }
  return (
    <button type="button" className="history__picker-row" aria-current={current} onClick={onPick}>
      <b>
        {DAY.format(session.from)} · {TIME.format(session.from)}
        {TIME.format(session.to) === TIME.format(session.from) ? '' : ` to ${TIME.format(session.to)}`}
      </b>
      <span>
        {changesets.length} {changesets.length === 1 ? 'changeset' : 'changesets'}
        {[...writers.values()].map((writer) => (
          <span key={writer.name} className="history__picker-who">
            <span className="history__who" style={paint(history.colours.hueOf(writer), '--hue') as CSSProperties} />
            {writer.name}
          </span>
        ))}
      </span>
      {session.conflicts > 0 && (
        <span className="history__picker-conflicts">
          <ConflictMark /> {session.conflicts} {session.conflicts === 1 ? 'conflict' : 'conflicts'}
        </span>
      )}
    </button>
  )
}

/** Marks a changeset where combining changes lost an edit. */
function ConflictMark() {
  return (
    <svg className="history__conflict" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.6 14 13.4H2z" fill="#f5c400" stroke="#f5c400" strokeWidth="3" strokeLinejoin="round" />
      <g transform="translate(8 9.1) scale(.84) translate(-8 -8.75)">
        <path d="M9.24 5.46L8.69 9.69A0.7 0.7 0 0 1 7.31 9.69L6.76 5.46A1.25 1.25 0 1 1 9.24 5.46z" fill="#14161c" />
        <circle cx="8" cy="12.45" r="1" fill="#14161c" />
      </g>
    </svg>
  )
}

/** Make one restore through the channel, answering whether the document took anything from it. One refused, or that finds nothing to change, leaves everything as it was; one refused for want of room is said as every such refusal is. */
export function restored(data: Channel, change: Change): boolean {
  let took = false
  const stop = data.watch(() => (took = true))
  try {
    data.change([change])
  } catch (error) {
    if (!(error instanceof OperationError) || error instanceof NoRoom) throw error
  } finally {
    stop()
  }
  return took
}

/** What a field of a record says in one copy of the document, as words; null where that copy has no such record or field. */
function said({ reading, personName }: Side, record: string, field: string): string | null {
  const held = reading.record(record)
  const of = reading.field(field)
  if (!held || !of) return null
  if (of.kind === 'richtext') return reading.words(field, record)
  return reading.frame(of, held, personName)?.parts.join('\n') ?? ''
}

/** A text with what changed from another marked in it, the way the document marks a change. */
function Marked({ from, to }: { from: string | null; to: string }) {
  if (to === '') return <span className="history__nothing">Empty</span>
  if (from === null) return <>{to}</>
  return (
    <>
      {diffWords(from, to).map((stretch, index) =>
        stretch.kind === 'same' ? <span key={index}>{stretch.text}</span> : stretch.kind === 'added' ? <ins key={index}>{stretch.text}</ins> : <del key={index}>{stretch.text}</del>,
      )}
    </>
  )
}

/**
 * The restoring of one change. A changed field stands as it was before the
 * changeset, as the changeset left it and, where that differs, as it is now;
 * choosing one of the first two writes that field alone into the live
 * document. A record the changeset deleted stands as it was, to be brought back.
 */
function RestoreChange({
  picked,
  before,
  after,
  live,
  data,
  versions,
  hue,
  who,
  onCancel,
  onDone,
}: {
  picked: Picked
  before: Side
  after: Side
  /** The live document, read afresh after every change to it. */
  live: Side
  /** The channel onto the live document, which knows the two versions by number. */
  data: Channel
  versions: Versions
  hue: number
  who: string
  onCancel: () => void
  onDone: () => void
}) {
  const [chosen, setChosen] = useState<'before' | 'after'>('before')
  const style = { top: picked.top, ...paint(hue) } as CSSProperties
  const { record, field } = picked
  // What the live document would make of the restore offered, asked again whenever the live document changes.
  const offered = useMemo<Change | null>(() => {
    if (record === null) return field === null ? null : { op: 'restore_removed_field', version: versions.before, field }
    if (field === null) return { op: 'restore_record', version: versions.before, record }
    return { op: 'restore_field', version: versions[chosen], record, field }
  }, [record, field, versions, chosen])
  const would = useMemo(() => (offered ? data.whatIf([offered]) : null), [data, offered, live])
  const blocked = would?.would === 'refuse' ? would.reason : would?.would === 'change_nothing' ? 'The document already holds this.' : null

  if (offered === null) return null
  if (record === null) {
    if (field === null) return null
    const held = before.reading.field(field)
    const holding = before.reading.filled(field)
    return (
      <div className="history__restore" role="dialog" aria-label="Restore field" style={style}>
        <div className="history__restore-heading">
          <b>Removed field</b> · {held?.name || 'Untitled'}
        </div>
        <div className="history__restore-label">
          <b>Before this change</b> removed by {who}
        </div>
        <div className="history__bubble is-chosen">
          <span className="history__tick">✓</span>
          {`Filled in on ${holding} ${holding === 1 ? 'record' : 'records'}.`}
          {'\n'}Each record still in the document gets back what it held here.
        </div>
        {blocked && <p className="history__restore-blocked">{blocked}</p>}
        <div className="modal__actions">
          <button type="button" className="button button--ghost" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="button button--primary"
            disabled={blocked !== null}
            onClick={() => {
              if (restored(data, offered)) onDone()
            }}
          >
            Restore field
          </button>
        </div>
      </div>
    )
  }

  if (field === null) {
    const held = before.reading.record(record)
    const fields = held ? before.reading.fields(held.parent?.field ?? null, { includeHidden: true }) : []
    return (
      <div className="history__restore" role="dialog" aria-label="Restore record" style={style}>
        <div className="history__restore-heading">
          <b>Deleted record</b> · {held ? before.reading.title(held) : 'Unknown'}
        </div>
        <div className="history__restore-label">
          <b>Before this change</b> deleted by {who}
        </div>
        <div className="history__bubble is-chosen">
          <span className="history__tick">✓</span>
          {held &&
            fields.flatMap((each) => {
              const frame = before.reading.frame(each, held, before.personName)
              return frame ? [<div key={each.id}>{`${frame.name}: ${frame.parts.join(', ')}`}</div>] : []
            })}
        </div>
        {blocked && <p className="history__restore-blocked">{blocked}</p>}
        <div className="modal__actions">
          <button type="button" className="button button--ghost" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="button button--primary"
            disabled={blocked !== null}
            onClick={() => {
              if (restored(data, offered)) onDone()
            }}
          >
            Restore record
          </button>
        </div>
      </div>
    )
  }

  const was = said(before, record, field)
  const became = said(after, record, field) ?? ''
  const now = said(live, record, field)
  const held = after.reading.record(record)
  return (
    <div className="history__restore" role="dialog" aria-label="Restore change" style={style}>
      <div className="history__restore-heading">
        <b>{after.reading.field(field)?.name || 'Untitled'}</b> · {held ? after.reading.title(held) : 'Unknown'}
      </div>
      <div className="history__restore-label">
        <b>Before this change</b>
      </div>
      <button type="button" className={chosen === 'before' ? 'history__bubble is-chosen' : 'history__bubble'} aria-pressed={chosen === 'before'} onClick={() => setChosen('before')}>
        {chosen === 'before' && <span className="history__tick">✓</span>}
        <Marked from={null} to={was ?? ''} />
      </button>
      <div className="history__restore-label">
        <b>This change</b> {who}
      </div>
      <button type="button" className={chosen === 'after' ? 'history__bubble is-chosen' : 'history__bubble'} aria-pressed={chosen === 'after'} onClick={() => setChosen('after')}>
        {chosen === 'after' && <span className="history__tick">✓</span>}
        <Marked from={was ?? ''} to={became} />
      </button>
      {now !== null && now !== became && (
        <>
          <div className="history__restore-label">
            <b>Live now</b>
          </div>
          <div className="history__bubble history__bubble--live">
            <Marked from={became} to={now} />
          </div>
        </>
      )}
      {blocked && <p className="history__restore-blocked">{blocked}</p>}
      <div className="modal__actions">
        <button type="button" className="button button--ghost" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="button button--primary"
          disabled={blocked !== null}
          onClick={() => {
            if (restored(data, offered)) onDone()
          }}
        >
          Restore change
        </button>
      </div>
    </div>
  )
}
