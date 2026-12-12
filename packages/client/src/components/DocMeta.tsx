import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { DocHandle } from '../collab/docs'
import { useConnectionStatus, useSaving } from '../collab/hooks'
import { useReadOnly } from '../collab/read-only'
import { relativeTime } from '../lib/format'
import { indicatorOf, savingAnnouncement, type Indicator } from '../lib/saving'

/**
 * How the document stands on this device: live, offline or not saving, when
 * it last changed, and whether changes here are kept. It is the first thing
 * in the document's contents and scrolls away with them; the name stays on
 * the tab.
 */
export function DocMeta({ editedAt, handle, collection, children }: { editedAt: number; handle: DocHandle; collection: { id: string; name: string }; children?: ReactNode }) {
  const status = useConnectionStatus(handle)
  const saving = useSaving(handle)
  const readOnly = useReadOnly()
  const indicator = indicatorOf(status, saving, readOnly, collection)
  const announcement = useAnnouncement(indicator)

  return (
    <div className="doc__meta">
      {readOnly && (
        <span className="doc__read-only" title="You are a reader in this collection. Changes you make here are not kept.">
          Read only
        </span>
      )}
      {indicator.notSaving ? (
        <NotSaving indicator={indicator} notSaving={indicator.notSaving} />
      ) : (
        <span className={`status status--${indicator.tone}`} title={indicator.title}>
          <span className="status__dot" aria-hidden="true" />
          {indicator.label}
        </span>
      )}
      <span className="visually-hidden" role="status">
        {announcement}
      </span>
      {editedAt > 0 && (
        <span className="doc__updated" title="Last change">
          Edited {relativeTime(editedAt)}
        </span>
      )}
      {children}
    </div>
  )
}

/** What the live region says, which changes only when whether, or why, the document saves does. */
function useAnnouncement(indicator: Indicator): string {
  const [said, setSaid] = useState('')
  const wasNotSaving = useRef(false)
  useEffect(() => {
    // A copy hears again from its room once reconnected, and only a room it hears from says it saves again.
    if (indicator.tone === 'connecting' || indicator.tone === 'offline') {
      wasNotSaving.current = false
      return
    }
    setSaid(savingAnnouncement(indicator, wasNotSaving.current))
    wasNotSaving.current = indicator.notSaving !== null
  }, [indicator.notSaving?.message ?? indicator.tone])
  return said
}

/** "Not saving" where "Live" stands, which opens why and what can be done. */
function NotSaving({ indicator, notSaving }: { indicator: Indicator; notSaving: NonNullable<Indicator['notSaving']> }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useId()

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <span className="saving" ref={box}>
      <button
        ref={trigger}
        type="button"
        className="status status--not-saving saving__trigger"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="status__dot" aria-hidden="true" />
        {indicator.label}
      </button>
      {open && (
        <div id={panel} className="saving__panel" role="dialog" aria-label="Why this document is not saving">
          <p className="saving__why">{notSaving.message}</p>
          <p className="saving__note">{indicator.title}</p>
          {notSaving.storage && (
            <a className="button button--primary saving__act" href={notSaving.storage.href} onClick={() => setOpen(false)}>
              {notSaving.storage.label}
            </a>
          )}
        </div>
      )}
    </span>
  )
}
