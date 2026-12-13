import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { DocHandle } from '../collab/docs'
import { useRoom } from '../collab/fullness'
import { useConnectionStatus, useSaving } from '../collab/hooks'
import { useReadOnly } from '../collab/read-only'
import { relativeTime } from '../lib/format'
import { fullnessAnnouncement, fullnessShown, type FullnessShown } from '../lib/fullness'
import { indicatorOf, savingAnnouncement, type Indicator } from '../lib/saving'

/**
 * How the document stands on this device: live, offline or not saving, how
 * full it is once that matters, when it last changed, and whether changes
 * here are kept. It is the first thing in the document's contents and scrolls
 * away with them; the name stays on the tab.
 */
export function DocMeta({ editedAt, handle, collection, children }: { editedAt: number; handle: DocHandle; collection: { id: string; name: string }; children?: ReactNode }) {
  const status = useConnectionStatus(handle)
  const saving = useSaving(handle)
  const readOnly = useReadOnly()
  const indicator = indicatorOf(status, saving, readOnly)
  const fullness = fullnessShown(useRoom(), readOnly, collection)
  const announcement = useAnnouncement(indicator)
  const fullnessSaid = useFullnessAnnouncement(fullness)

  return (
    <div className="document__meta">
      {readOnly && (
        <span className="document__read-only" title="You are a reader in this collection. Changes you make here are not kept.">
          Read only
        </span>
      )}
      {indicator.notSaving ? (
        <Opens label={indicator.label} className="status status--not-saving saving__trigger" about="Why this document is not saving">
          {() => (
            <>
              <p className="saving__why">{indicator.notSaving?.message}</p>
              <p className="saving__note">{indicator.title}</p>
            </>
          )}
        </Opens>
      ) : (
        <span className={`status status--${indicator.tone}`} title={indicator.title}>
          <span className="status__dot" aria-hidden="true" />
          {indicator.label}
        </span>
      )}
      {fullness && <Fullness shown={fullness} />}
      <span className="visually-hidden" role="status">
        {announcement}
      </span>
      <span className="visually-hidden" role="status">
        {fullnessSaid}
      </span>
      {editedAt > 0 && (
        <span className="document__updated" title="Last change">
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

/** What is announced when the document's room changes level: nothing at each percent it fills, and nothing once it has plenty again. */
function useFullnessAnnouncement(shown: FullnessShown | null): string {
  const [said, setSaid] = useState('')
  const level = shown?.tone === 'filling' ? 'filling' : (shown?.label ?? null)
  useEffect(() => {
    setSaid(fullnessAnnouncement(shown))
  }, [level])
  return said
}

/** How full the document is, which opens what that means and what can be done. */
function Fullness({ shown }: { shown: FullnessShown }) {
  return (
    <Opens label={shown.label} className={shown.tone === 'full' ? 'status status--not-saving saving__trigger' : 'status status--filling saving__trigger saving__trigger--filling'} about="How full this document is">
      {(close) => (
        <>
          {shown.why.map((line, at) => (
            <p key={at} className={at === 0 ? 'saving__why' : 'saving__note'}>
              {line}
            </p>
          ))}
          {shown.storage && (
            <a className="button button--primary saving__act" href={shown.storage.href} onClick={close}>
              {shown.storage.label}
            </a>
          )}
        </>
      )}
    </Opens>
  )
}

/** A status that opens, beside where it stands, why it is so and what can be done. */
function Opens({ label, className, about, children }: { label: string; className: string; about: string; children: (close: () => void) => ReactNode }) {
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
        className={className}
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="status__dot" aria-hidden="true" />
        {label}
      </button>
      {open && (
        <div id={panel} className="saving__panel" role="dialog" aria-label={about}>
          {children(() => setOpen(false))}
        </div>
      )}
    </span>
  )
}
