import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Collection } from '../lib/collections'
import { itemOf, NO_HISTORY_READ, withPage, type HistoryRead, type HistoryRow } from '../lib/collection-history'
import { onlineOf, refusalSaid } from '../collab/online'

const DAY = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
const TIME = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const dayAndTime = (at: number) => `${DAY.format(at)}, ${TIME.format(at)}`

/**
 * A collection's history, standing over the workbench: every change to its
 * contents and every change made to it online, newest first, a page at a
 * time. Every member reads the same, and nothing here changes the collection.
 */
export function CollectionHistory({ collection, onClose }: { collection: Collection; onClose: () => void }) {
  const [read, setRead] = useState<HistoryRead | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const asking = useRef(false)

  const load = useCallback(
    async (from: HistoryRead | null) => {
      if (asking.current) return
      asking.current = true
      setLoading(true)
      setError(null)
      try {
        const page = await onlineOf(collection.id).read({ of: 'history', ...(from?.next === undefined ? {} : { cursor: from.next }) })
        // Thinned since the page before: what was read no longer joins on, so it is read again from the newest.
        if (page.changed) setRead(withPage(NO_HISTORY_READ, await onlineOf(collection.id).read({ of: 'history' })))
        else setRead(withPage(from ?? NO_HISTORY_READ, page))
      } catch (err) {
        setError(navigator.onLine ? refusalSaid(err) : 'History needs a connection. Try again when you are back online.')
      } finally {
        asking.current = false
        setLoading(false)
      }
    },
    [collection.id],
  )

  useEffect(() => {
    setRead(null)
    void load(null)
  }, [load])

  const items = useMemo(() => (read ? read.entries.map((entry) => itemOf(entry, read.names)) : []), [read])

  return (
    <section className="settings chist" aria-label={`History of ${collection.name}`}>
      <div className="settings__page chist__page">
        <header className="settings__header">
          <h1>History</h1>
          <button type="button" className="button" onClick={onClose}>
            Done
          </button>
        </header>
        <p className="detail__hint">
          Every change to {collection.name}, newest first: what was added, renamed, moved or deleted, and who was invited, joined, left or
          had their role changed. Each shows what was there before beside what replaced it.
        </p>

        {read && items.length === 0 && <p className="detail__hint">No changes are kept for this collection yet.</p>}
        {items.length > 0 && (
          <ol className="chist__list">
            {items.map((item) => (
              <li key={item.key} className="chist__entry">
                <div className="chist__head">
                  <span className="chist__who">{item.who}</span>
                  <time className="chist__when" dateTime={new Date(item.at).toISOString()}>
                    {item.from === undefined ? dayAndTime(item.at) : `${dayAndTime(item.from)} – ${TIME.format(item.at)}`}
                  </time>
                </div>
                <ul className="chist__rows">
                  {item.rows.map((row, index) => (
                    <Row key={index} row={row} />
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}

        {error !== null && (
          <p className="members__error" role="alert">
            {error}
          </p>
        )}
        {loading && <p className="detail__hint">Loading…</p>}
        {!loading && read?.next !== undefined && (
          <div>
            <button type="button" className="button" onClick={() => void load(read)}>
              Show older changes
            </button>
          </div>
        )}
        {!loading && error !== null && read === null && (
          <div>
            <button type="button" className="button" onClick={() => void load(null)}>
              Try again
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

/** One change: what it was, then what was there before beside what replaced it, the way a document's history marks a change. */
function Row({ row }: { row: HistoryRow }) {
  const nothing = <span className="history__nothing">Nothing</span>
  return (
    <li className="chist__row">
      <div className="chist__what">{row.what}</div>
      {(row.before !== null || row.after !== null) && (
        <div className="chist__diff">
          <span className="chist__before">{row.before === null ? nothing : <del>{row.before}</del>}</span>
          <span className="chist__arrow" aria-label="replaced by">
            →
          </span>
          <span className="chist__after">{row.after === null ? nothing : <ins>{row.after}</ins>}</span>
        </div>
      )}
      {row.note !== undefined && <div className="chist__note">{row.note}</div>}
      {row.candidates && (
        <ul className="chist__candidates">
          {row.candidates.map((candidate, index) => (
            <li key={index} className={candidate.kept ? 'is-kept' : undefined}>
              {candidate.kept ? <ins>{candidate.value}</ins> : row.after !== null ? <del>{candidate.value}</del> : <span>{candidate.value}</span>}
              <span className="chist__by"> · {candidate.who}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}
