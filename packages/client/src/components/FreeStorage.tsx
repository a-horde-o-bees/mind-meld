import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { ReadFolder } from '@mind-meld/core/collab/collection-channel'
import type { ReadDocument } from '@mind-meld/core/collab/collection-channel'
import { shownTitle } from '@mind-meld/core/collab/contents'
import { UNSETTLED_WORDS } from '@mind-meld/core/lib/unsettled'
import { contentsOf, useContentsValue } from '../collab/contents'
import { forgetDoc, listRoomFor, roomFor } from '../collab/docs'
import { useDoc } from '../collab/hooks'
import type { Collection } from '../lib/collections'
import {
  ACROSS_MIDNIGHT,
  axisOf,
  beforeOf,
  beginsFrom,
  canFree,
  chartPaths,
  chartScale,
  cutAt,
  cutFor,
  cutForTyped,
  cutLabel,
  cutOf,
  discardHistory,
  documentOf,
  DROP_ALL,
  fullness,
  hasOwnCut,
  hasUnmeasured,
  KEEP_ALL,
  measure,
  NO_CHOICES,
  positionOf,
  rejoined,
  rowFigure,
  totals,
  typedValue,
  withAll,
  withDeleted,
  without,
  withOwn,
  type Axis,
  type Choices,
  type CollectionStorage,
  type Cut,
  type HistorySizes,
  type Measured,
  type Row,
} from '../lib/free-storage'
import { formatBytes } from '../lib/usage'
import { onlineOf, refusalSaid } from '../collab/online'

const messageOf = refusalSaid

/** A document as listed here: what the server counts it as storing, and what the collection's list calls it. */
export interface Listed extends Row {
  title: string
  path: string
  listedId: string | null
}

interface Loaded {
  sizes: HistorySizes | null
  error: string | null
}

/** Rooms asked at once for their figures. */
const AT_ONCE = 3

/** How long to wait before asking a room again whose figures are not yet whole. */
const ASK_AGAIN_MS = 1000

/**
 * Each document's figures, asked for once it is wanted, a few at a time,
 * largest first, and asked again while the room says its answer is not yet
 * whole.
 */
function useSizes(collectionId: string, rank: (room: string) => number) {
  const [loaded, setLoaded] = useState<ReadonlyMap<string, Loaded>>(new Map())
  const asked = useRef(new Set<string>())
  const queue = useRef<string[]>([])
  const running = useRef(0)
  const live = useRef(true)
  const rankRef = useRef(rank)
  rankRef.current = rank

  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const settle = useCallback((room: string, entry: Loaded) => {
    if (live.current) setLoaded((current) => new Map(current).set(room, entry))
  }, [])

  const pump = useCallback(() => {
    while (running.current < AT_ONCE && queue.current.length > 0) {
      const room = queue.current.shift()!
      running.current += 1
      void (async () => {
        try {
          for (;;) {
            const sizes = await onlineOf(collectionId).read({ of: 'history_sizes', document: documentOf(room) })
            if (!live.current || !asked.current.has(room)) return
            settle(room, { sizes, error: null })
            if (sizes.complete) return
            // The room measures the days it lacks on its own: ask again once it has had time to.
            await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS))
          }
        } catch (err) {
          if (asked.current.has(room)) settle(room, { sizes: null, error: messageOf(err) })
        } finally {
          running.current -= 1
          pump()
        }
      })()
    }
  }, [settle, collectionId])

  const want = useCallback(
    (room: string) => {
      if (asked.current.has(room)) return
      asked.current.add(room)
      queue.current.push(room)
      queue.current.sort((a, b) => rankRef.current(a) - rankRef.current(b))
      pump()
    },
    [pump],
  )

  /** Forget every figure, so what is wanted next is measured afresh. */
  const forgetAll = useCallback(() => {
    asked.current.clear()
    queue.current = []
    setLoaded(new Map())
  }, [])

  const retry = useCallback(
    (room: string) => {
      asked.current.delete(room)
      setLoaded((current) => {
        const next = new Map(current)
        next.delete(room)
        return next
      })
      want(room)
    },
    [want],
  )

  return { loaded, want, forgetAll, retry }
}

type Progress =
  | { stage: 'asking' }
  | { stage: 'running'; done: number; of: number; doing: string }
  | { stage: 'failed'; message: string }

const NOTHING_LISTED: { documents: ReadDocument[]; folders: ReadFolder[] } = { documents: [], folders: [] }

/** The screen where an editor frees a collection's storage by cutting its documents' history back to a date, or deleting them. */
export function FreeStorage({ collection, onClose }: { collection: Collection; onClose: () => void }) {
  const handle = useDoc(listRoomFor(collection.id), collection.id)
  const listDoc = handle?.doc ?? null
  // Each document chosen is deleted on the server first, so the channel only forgets it on this device once it is unlisted.
  const contents = useMemo(
    () => (listDoc ? contentsOf(listDoc, { id: collection.id, role: collection.role, beyond: { remove: (id) => forgetDoc(roomFor('document', id)).catch(() => {}) } }) : null),
    [listDoc, collection.id, collection.role],
  )
  const listing = useContentsValue(contents, (read) => ({ documents: read.documents(), folders: read.folders() }), NOTHING_LISTED)

  const [storage, setStorage] = useState<CollectionStorage | null>(null)
  const [storageError, setStorageError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [choices, setChoices] = useState<Choices>(NO_CHOICES)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [outcome, setOutcome] = useState<string | null>(null)
  // Bumped when the figures are fetched afresh, so every document is asked again.
  const [generation, setGeneration] = useState(0)

  const loadStorage = useCallback(async () => {
    try {
      const answer = await onlineOf(collection.id).read({ of: 'storage' })
      setStorage(answer)
      setStorageError(null)
      return answer
    } catch (err) {
      setStorageError(messageOf(err))
      return null
    }
  }, [collection.id])

  useEffect(() => {
    void loadStorage()
  }, [loadStorage])

  const rankOf = useMemo(() => new Map((storage?.documents ?? []).map((each, index) => [each.room, index])), [storage])
  const sizes = useSizes(collection.id, (room) => rankOf.get(room) ?? Number.MAX_SAFE_INTEGER)

  const rows = useMemo<Listed[]>(() => {
    if (!storage) return []
    const byRoom = new Map(listing.documents.map((listed) => [roomFor(listed.type, listed.id), listed]))
    const folders = new Map(listing.folders.map((folder) => [folder.id, folder]))
    // A thing whose place is unsettled stands under "Unsettled", as the sidebar lists it.
    const pathOf = (folder: string | null | undefined) => {
      const names: string[] = []
      let unplaced = folder === undefined
      for (let at = folder ? folders.get(folder) : undefined; at && names.length < 32; at = at.parent ? folders.get(at.parent) : undefined) {
        names.unshift(at.title === undefined ? UNSETTLED_WORDS : at.title || 'Untitled folder')
        unplaced = at.parent === undefined
      }
      return [collection.name, ...(unplaced ? [UNSETTLED_WORDS] : []), ...names].join(' / ')
    }
    return storage.documents.map((each) => {
      const listed = byRoom.get(each.room)
      const answer = sizes.loaded.get(each.room)?.sizes
      return {
        room: each.room,
        bytes: each.bytes,
        measured: answer ? measure(answer) : null,
        title: listed ? shownTitle(listed) : 'Untitled',
        path: pathOf(listed ? listed.folder : null),
        listedId: listed?.id ?? null,
      }
    })
  }, [storage, listing, sizes.loaded, collection.name])

  const createdAt = useMemo(() => new Map(listing.documents.map((listed) => [roomFor(listed.type, listed.id), listed.createdAt])), [listing])
  const axis = useMemo<Axis>(() => {
    const starts: number[] = []
    for (const row of rows) {
      const created = createdAt.get(row.room)
      if (typeof created === 'number' && Number.isFinite(created)) starts.push(created)
      if (row.measured?.first != null) starts.push(row.measured.first)
    }
    return axisOf(starts, now)
  }, [rows, createdAt, now])

  // Every chart shares the scale of the largest day of any document, so each is asked for up front.
  const { want } = sizes
  const rooms = rows.map((row) => row.room).join(' ')
  useEffect(() => {
    if (rooms) for (const room of rooms.split(' ')) want(room)
  }, [rooms, generation, want])
  // A document marked to be deleted still counts, so marking it leaves every other chart as it is.
  const scale = useMemo(() => chartScale(rows.flatMap((row) => (row.measured ? [row.measured] : []))), [rows])

  const figures = totals(rows, choices)

  const pendingRows = rows.filter((row) => rowFigure(row, choices).pending)

  const accept = async () => {
    const done: string[] = []
    const failed = (row: Listed, err: unknown) => {
      setChoices((current) => without(current, done))
      setProgress({ stage: 'failed', message: `“${row.title}” could not be ${choices.deleted.has(row.room) ? 'deleted' : 'cut back'}: ${messageOf(err)} Nothing after it was changed, and what remains is still chosen.` })
    }
    const before = figures.stored
    const unfinished: string[] = []
    for (const [index, row] of pendingRows.entries()) {
      const deleting = choices.deleted.has(row.room)
      setProgress({ stage: 'running', done: index, of: pendingRows.length, doing: `${deleting ? 'Deleting' : 'Discarding the history of'} “${row.title}”` })
      try {
        if (deleting) {
          const response = await fetch(`/api/rooms/${encodeURIComponent(row.room)}`, { method: 'DELETE' })
          if (!response.ok) {
            const payload = (await response.json().catch(() => ({}))) as { error?: string }
            throw new Error(payload.error ?? 'The server refused that.')
          }
          // Chosen and accepted on this screen, so what the deletion takes is accepted with it.
          if (contents && row.listedId && contents.document(row.listedId)) await contents.change([{ op: 'delete_document', document: row.listedId }], { confirm: true })
          else await forgetDoc(row.room).catch(() => {})
        } else {
          // Chosen and accepted on this screen, so the discard is sent accepted.
          if ((await discardHistory(onlineOf(collection.id), documentOf(row.room), beforeOf(cutFor(row.measured, cutOf(choices, row.room)), Date.now()))).underway) unfinished.push(row.title)
        }
        done.push(row.room)
      } catch (err) {
        failed(row, err)
        await refresh()
        return
      }
    }
    setChoices(NO_CHOICES)
    setProgress(null)
    const after = await refresh()
    if (after) {
      const rest = unfinished.length === 0 ? '' : ` Part of what ${unfinished.map((title) => `“${title}”`).join(', ')} frees is still to go: more goes each time it is opened or cut back again.`
      setOutcome(`Freed ${formatBytes(Math.max(0, before - after.used))}. ${collection.name} now stores ${formatBytes(after.used)} of ${formatBytes(after.limit)}.${rest}`)
    }
  }

  const refresh = async () => {
    // The list first, so no row of a deleted document asks for figures again.
    const answer = await loadStorage()
    sizes.forgetAll()
    setNow(Date.now())
    setGeneration((current) => current + 1)
    return answer
  }

  const limit = storage?.limit ?? 0
  const level = figures.after === null || !storage ? 'fine' : fullness(figures.after, limit)
  const allCut = choices.all

  return (
    <section className="settings free" aria-label={`Free up storage in ${collection.name}`}>
      <div className="free__page">
        <header className="settings__header">
          <h1>Free up storage</h1>
          <button type="button" className="button" onClick={onClose}>
            Done
          </button>
        </header>
        <p className="free__intro">
          Every document in {collection.name}, with the history it keeps. Drag the slider at the top to discard history older than a
          date. Drag a document’s handle to give it a date of its own, which the slider then leaves alone. The height of each chart is
          how much each day’s history frees, on one scale shared by every document, so a taller chart always frees more. What a document
          holds now is always kept unless you delete the document.
        </p>

        {storageError && (
          <p className="members__error" role="alert">
            What {collection.name} stores could not be loaded: {storageError}
          </p>
        )}
        {!storage && !storageError && <p className="detail__hint">Loading…</p>}

        {storage && (
          <>
            <div className="free__bar">
              <div className="free__row">
                <div className="free__stored" aria-live="polite">
                  {figures.after === null ? (
                    <span className="free__amount">Measuring…</span>
                  ) : (
                    <span className={`free__amount free__amount--${level}`} title={`${new Intl.NumberFormat().format(figures.after)} bytes`}>
                      {formatBytes(figures.after)}
                    </span>
                  )}{' '}
                  <span className="free__of">of {formatBytes(limit)}</span>
                </div>
                <div className="free__all">
                  <CutTrack
                    axis={axis}
                    cut={allCut}
                    now={now}
                    own={false}
                    label="Discard history before a date, for every document without a date of its own"
                    onCut={(cut) => setChoices((current) => withAll(current, cut))}
                    wholeTrack
                  />
                  <div className="free__ends">
                    <span>{cutLabel(KEEP_ALL, axis)}</span>
                    <span>Today</span>
                  </div>
                </div>
                <div className="free__actions">
                  <button type="button" className="button" onClick={() => setChoices(NO_CHOICES)}>
                    Reset all
                  </button>
                  <button
                    type="button"
                    className="button free__go"
                    disabled={!canFree(figures)}
                    title={figures.frees === null ? 'Waiting for every chosen document’s figures' : undefined}
                    onClick={() => {
                      setOutcome(null)
                      setProgress({ stage: 'asking' })
                    }}
                  >
                    {figures.frees === null
                      ? `Measuring ${figures.unknown === 1 ? '1 document' : `${figures.unknown} documents`}…`
                      : `Free ${formatBytes(figures.frees)}…`}
                  </button>
                </div>
              </div>
            </div>

            {outcome && (
              <p className="free__outcome" role="status">
                {outcome}
              </p>
            )}

            <div className="free__list">
              {rows.length === 0 && <p className="detail__hint">{collection.name} stores no documents.</p>}
              {rows.map((row) => (
                <DocumentRow
                  key={`${row.room}:${generation}`}
                  row={row}
                  loaded={sizes.loaded.get(row.room) ?? null}
                  axis={axis}
                  scale={scale}
                  now={now}
                  choices={choices}
                  onRetry={() => sizes.retry(row.room)}
                  onChoices={setChoices}
                />
              ))}
              <div className="free__legend">
                <span><i className="free__swatch free__swatch--kept" />History kept</span>
                <span><i className="free__swatch free__swatch--gone" />History discarded</span>
                <span><i className="free__tick" />Follows all documents</span>
                <span><i className="free__tick free__tick--own" />Its own date</span>
              </div>
            </div>
          </>
        )}
      </div>

      {progress && (
        <Confirm
          rows={pendingRows}
          choices={choices}
          freed={figures.frees ?? 0}
          after={figures.after ?? 0}
          limit={limit}
          collectionName={collection.name}
          progress={progress}
          onCancel={() => setProgress(null)}
          onAccept={() => void accept()}
        />
      )}
    </section>
  )
}

export function DocumentRow({
  row,
  loaded,
  axis,
  scale,
  now,
  choices,
  onRetry,
  onChoices,
}: {
  row: Listed
  loaded: Loaded | null
  axis: Axis
  scale: number
  now: number
  choices: Choices
  onRetry: () => void
  onChoices: (change: (current: Choices) => Choices) => void
}) {
  const figure = rowFigure(row, choices)
  const cut = cutOf(choices, row.room)
  const at = cutFor(row.measured, cut)
  const own = hasOwnCut(choices, row.room)
  const deleted = figure.deleted

  return (
    <div className={`free__row free__doc${deleted ? ' is-deleted' : ''}`}>
      <div className="free__name">
        <div className="free__path">{row.path}</div>
        <div className="free__title">{row.title}</div>
      </div>
      <div className="free__chart-cell">
        <Chart measured={row.measured} axis={axis} scale={scale} cut={deleted ? DROP_ALL : at} deleted={deleted} />
        {!row.measured && (
          <div className="free__loading">
            {loaded?.error ? (
              <>
                Its history could not be loaded: {loaded.error}{' '}
                <button type="button" className="free__link" onClick={onRetry}>
                  Try again
                </button>
              </>
            ) : (
              'Loading its history…'
            )}
          </div>
        )}
        {!deleted && (
          <CutTrack
            axis={axis}
            cut={cut}
            now={now}
            own={own}
            label={`Discard the history of ${row.title} before a date`}
            onCut={(next) => onChoices((current) => withOwn(current, row.room, next))}
          />
        )}
      </div>
      <div className="free__side">
        <div className="free__frees">
          {deleted ? 'Deleted · frees ' : 'Frees '}
          {figure.frees === null ? (
            <span className="free__unknown">{row.measured ? 'measuring…' : 'not yet known'}</span>
          ) : (
            <span className={figure.frees > 0 ? 'free__freed' : undefined}>{formatBytes(figure.frees)}</span>
          )}
          {!deleted && ` of ${formatBytes(figure.of)}`}
        </div>
        {row.measured && !row.measured.complete && <div className="free__note">Still measuring some of its days…</div>}
        {hasUnmeasured(row.measured) && (
          <div className="free__note">
            What some of its days hold is not measured, as the document is too large to measure them, so it is not cut before those days
            {at !== cut && (at === KEEP_ALL ? ': here it keeps all its history' : `: here it is cut before ${cutLabel(at, axis)} instead`)}.
          </div>
        )}
        <div className="free__doc-actions">
          {own && !deleted && (
            <button type="button" className="free__link" onClick={() => onChoices((current) => rejoined(current, row.room))}>
              Reset
            </button>
          )}
          {!deleted && cut !== DROP_ALL && (
            <button type="button" className="free__link is-danger" onClick={() => onChoices((current) => withOwn(current, row.room, DROP_ALL))}>
              Drop history
            </button>
          )}
          <button type="button" className="free__link is-danger" onClick={() => onChoices((current) => withDeleted(current, row.room, !deleted))}>
            {deleted ? 'Keep document' : 'Delete document'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** A document's history by day, split at its cut into what is kept and what goes. */
function Chart({ measured, axis, scale, cut, deleted }: { measured: Measured | null; axis: Axis; scale: number; cut: Cut; deleted: boolean }) {
  const id = useId()
  // Drawn again only when the figures or the scale change: moving a cut moves only the clip.
  const paths = useMemo(() => (measured ? chartPaths(measured, axis, scale) : null), [measured, axis, scale])
  const at = positionOf(cut, axis)
  return (
    <div className={`free__chart${deleted ? ' is-deleted' : ''}`}>
      {paths && (
        <svg viewBox={`0 0 ${axis.days} 100`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <clipPath id={`${id}gone`}>
              <rect x={0} y={0} width={at} height={100} />
            </clipPath>
            <clipPath id={`${id}kept`}>
              <rect x={at} y={0} width={Math.max(0, axis.days - at)} height={100} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${id}gone)`} className="free__series free__series--gone">
            <path d={paths.area} />
            <path d={paths.line} className="free__line" />
          </g>
          <g clipPath={`url(#${id}kept)`} className="free__series free__series--kept">
            <path d={paths.area} />
            <path d={paths.line} className="free__line" />
          </g>
        </svg>
      )}
    </div>
  )
}

/**
 * A cut's line across the chart, with the handle that alone drags it and the
 * date floating above, which can be typed. Arrow keys move it a day at a
 * time. For the slider at the top the whole track takes a press.
 */
function CutTrack({
  axis,
  cut,
  now,
  own,
  label,
  onCut,
  wholeTrack = false,
}: {
  axis: Axis
  cut: Cut
  now: number
  own: boolean
  label: string
  onCut: (cut: Cut) => void
  wholeTrack?: boolean
}) {
  const track = useRef<HTMLDivElement>(null)
  const [typing, setTyping] = useState(false)
  const position = positionOf(cut, axis)
  const date = cutLabel(cut, axis)

  const move = (next: number) => {
    const clamped = Math.max(0, Math.min(axis.days, Math.round(next)))
    if (clamped !== position) onCut(cutAt(clamped, axis))
  }
  const fromPointer = (clientX: number) => {
    const box = track.current?.getBoundingClientRect()
    if (!box) return
    const inset = 12
    move(((clientX - box.left - inset) / Math.max(1, box.width - 2 * inset)) * axis.days)
  }
  const drag = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      const slider = event.currentTarget.matches('[role="slider"]') ? event.currentTarget : event.currentTarget.querySelector<HTMLElement>('[role="slider"]')
      slider?.focus()
      fromPointer(event.clientX)
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) fromPointer(event.clientX)
    },
  }
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -7, PageUp: 7 }[event.key]
    if (step !== undefined) move(position + step)
    else if (event.key === 'Home') move(0)
    else if (event.key === 'End') move(axis.days)
    else return
    event.preventDefault()
  }

  const style = { '--at': axis.days > 0 ? position / axis.days : 0 } as CSSProperties
  return (
    <div
      ref={track}
      className={`free__track${own ? ' is-own' : ''}${wholeTrack ? ' free__track--all' : ''}`}
      style={style}
      {...(wholeTrack ? drag : {})}
    >
      {typing ? (
        <input
          type="date"
          className="free__date free__date--typing"
          autoFocus
          aria-label={`${label}: type a date`}
          defaultValue={typedValue(cut, axis, now)}
          onPointerDown={(event) => event.stopPropagation()}
          onChange={(event) => {
            const typed = cutForTyped(event.target.value, axis)
            if (typed !== null) onCut(typed)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === 'Escape') setTyping(false)
          }}
          onBlur={() => setTyping(false)}
        />
      ) : (
        <button
          type="button"
          className="free__date"
          title="Type a date"
          aria-label={`${date}. Type a date for: ${label}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => setTyping(true)}
        >
          {date}
        </button>
      )}
      {!wholeTrack && <div className="free__cut" aria-hidden="true" />}
      {wholeTrack && <div className="free__rail" aria-hidden="true" />}
      <div
        className="free__handle"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={axis.days}
        aria-valuenow={position}
        aria-valuetext={cut === KEEP_ALL ? 'Keep all history' : cut === DROP_ALL ? 'Today: drop all history' : `Discard before ${date}`}
        onKeyDown={keys}
        {...(wholeTrack ? {} : drag)}
      />
    </div>
  )
}

export function Confirm({
  rows,
  choices,
  freed,
  after,
  limit,
  collectionName,
  progress,
  onCancel,
  onAccept,
}: {
  rows: Listed[]
  choices: Choices
  freed: number
  after: number
  limit: number
  collectionName: string
  progress: Progress
  onCancel: () => void
  onAccept: () => void
}) {
  const busy = progress.stage === 'running'
  const cut = rows.filter((row) => !choices.deleted.has(row.room))
  const deleted = rows.filter((row) => choices.deleted.has(row.room))
  const list = (title: string, items: Listed[], each: (row: Listed) => ReactNode) =>
    items.length > 0 && (
      <>
        <h3>{title}</h3>
        <ul className="free__confirm-list">
          {items.map((row) => (
            <li key={row.room}>{each(row)}</li>
          ))}
        </ul>
      </>
    )
  return (
    <div className="modal" onClick={busy ? undefined : onCancel}>
      <div
        className="modal__panel free__confirm"
        role="alertdialog"
        aria-modal="true"
        aria-label="Discard this for good?"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) onCancel()
        }}
      >
        <h2>Discard this for good?</h2>
        {list('History cut back', cut, (row) => {
          const figure = rowFigure(row, choices)
          const at = cutFor(row.measured, cutOf(choices, row.room))
          return (
            <>
              <strong>{row.title}</strong>{' '}
              {at === DROP_ALL ? 'keeps none of its history' : at === KEEP_ALL ? 'keeps all its history' : `keeps its history from ${beginsFrom(at)}`},{' '}
              freeing {formatBytes(figure.frees ?? 0)}.
            </>
          )
        })}
        {list('Documents deleted', deleted, (row) => (
          <>
            <strong>{row.title}</strong>, with all its history, freeing {formatBytes(row.measured?.stored ?? row.bytes)}.
          </>
        ))}
        <p>
          This frees <strong>{formatBytes(freed)}</strong>, and {collectionName} will store {formatBytes(after)} of {formatBytes(limit)}.
        </p>
        <p className="modal__note">
          Each date begins at midnight UTC, shown above as the time it is where you are. {ACROSS_MIDNIGHT}
        </p>
        <p className="modal__note">
          This cannot be undone, and it applies for every member of {collectionName}: nobody will be able to review or restore changes from
          before each date, or open a deleted document again.
        </p>
        {progress.stage === 'running' && (
          <p role="status">
            {progress.doing} ({progress.done + 1} of {progress.of})…
          </p>
        )}
        {progress.stage === 'failed' && (
          <p className="members__error" role="alert">
            {progress.message}
          </p>
        )}
        <div className="modal__actions">
          <button type="button" className="button" autoFocus disabled={busy} onClick={onCancel}>
            {progress.stage === 'failed' ? 'Close' : 'Keep everything'}
          </button>
          {progress.stage !== 'failed' && (
            <button type="button" className="button free__go" disabled={busy} onClick={onAccept}>
              {busy ? 'Discarding…' : 'Discard for good'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
