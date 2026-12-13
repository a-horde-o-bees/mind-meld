import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { initials } from '../lib/format'
import { useTypingRefused } from './RefusalNotice'
import type { Person } from '@mind-meld/core/lib/types'

function colorFor(id: string): string {
  let hash = 0
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0
  }
  return `hsl(${hash % 360} 65% 45%)`
}

/** A person's picture, labelled with their name, and with their address only where it is given: one's own. */
export function Avatar({ person, size = 26, title }: { person: Pick<Person, 'id' | 'name' | 'image'> & { email?: string }; size?: number; title?: string }) {
  const [failed, setFailed] = useState(false)
  const label = title ?? (person.email === undefined ? person.name : `${person.name} (${person.email})`)
  const style = { width: size, height: size, fontSize: Math.round(size * 0.4) }

  if (person.image && !failed) {
    return (
      <img
        className="avatar"
        style={style}
        src={person.image}
        alt=""
        title={label}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    )
  }
  return (
    <span
      className="avatar avatar--initials"
      style={{ ...style, background: colorFor(person.id) }}
      title={label}
      aria-hidden="true"
    >
      {initials(person.name)}
    </span>
  )
}

/**
 * `floating` lays the list over the whole page, anchored to its button. A
 * list inside a tab strip or any other box that clips its contents would
 * otherwise be cut off at that box's edge.
 */
export function Menu({
  label,
  children,
  title,
  className = '',
  align = 'left',
  opens = 'down',
  floating = false,
  disabled = false,
}: {
  label: ReactNode
  children: (close: () => void) => ReactNode
  title?: string
  disabled?: boolean
  className?: string
  align?: 'left' | 'right'
  opens?: 'down' | 'up'
  floating?: boolean
}) {
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<CSSProperties | null>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (!container.current?.contains(target) && !popover.current?.contains(target)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    const onResize = () => floating && setOpen(false)
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
    }
  }, [open, floating])

  useLayoutEffect(() => {
    if (!open || !floating || !container.current) return setPlace(null)
    setPlace(floatingPlace(container.current.getBoundingClientRect(), align, window.innerWidth, window.innerHeight))
  }, [open, floating, align])

  const list = open && (
    <div
      ref={popover}
      className={floating ? 'menu__popover menu__popover--floating' : `menu__popover menu__popover--${align} menu__popover--${opens}`}
      style={floating ? (place ?? { visibility: 'hidden' }) : undefined}
      role="menu"
    >
      {children(() => setOpen(false))}
    </div>
  )

  return (
    <div className="menu" ref={container}>
      <button
        type="button"
        className={`menu__trigger ${className}`}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
        title={title}
        disabled={disabled}
      >
        {label}
      </button>
      {floating ? list && createPortal(list, document.body) : list}
    </div>
  )
}

const FLOATING_GAP = 4
const FLOATING_MARGIN = 8

/** Where a floating list sits: under its button, kept inside the window, as tall as the room below allows. */
export function floatingPlace(
  anchor: { left: number; right: number; bottom: number },
  align: 'left' | 'right',
  windowWidth: number,
  windowHeight: number,
): CSSProperties {
  const top = anchor.bottom + FLOATING_GAP
  const maxHeight = Math.max(120, windowHeight - top - FLOATING_MARGIN)
  return align === 'right'
    ? { top, right: Math.max(FLOATING_MARGIN, windowWidth - anchor.right), maxHeight }
    : { top, left: Math.max(FLOATING_MARGIN, anchor.left), maxHeight }
}

/**
 * Holds a control at the width of the text it shows. A text box or a dropdown has no width of its own that follows
 * its value, so the text is drawn again unseen beside it, and a table's column is as wide as its longest one.
 */
export function Sized({ text, kind = 'text', children }: { text: string; kind?: 'text' | 'number' | 'choice'; children: ReactNode }) {
  return (
    <span className={`sized sized--${kind}`} data-text={text}>
      {children}
    </span>
  )
}

/** Several things said about one subject, each on a line of its own. `after` follows the last. */
export function Listed({ items, empty = 'None', after }: { items: string[]; empty?: string; after?: ReactNode }) {
  const lines = items.length > 0 ? items : [empty]
  return (
    <span className="listed">
      {lines.map((line, at) => (
        <span key={at}>
          {line}
          {at === lines.length - 1 && after}
        </span>
      ))}
    </span>
  )
}

/**
 * What is set on a thing, said in a few lines, and opened where it stands to
 * be changed. The corner button opens it and closes it again; nothing floats
 * over the page.
 */
export function Expandable({ summary, of, startOpen = false, children }: { summary: string[]; of: string; startOpen?: boolean; children: () => ReactNode }) {
  const [open, setOpen] = useState(startOpen)
  return (
    <div className={open ? 'expandable is-open' : 'expandable'}>
      <button type="button" className="expandable__corner" aria-expanded={open} title={open ? `Collapse the configuration of ${of}` : `Expand the configuration of ${of}`} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          {open ? <path d="M6.5 2v4.5H2M9.5 14V9.5H14M6.5 6.5 2.5 2.5M9.5 9.5l4 4" /> : <path d="M9.5 2H14v4.5M6.5 14H2V9.5M14 2 9.5 6.5M2 14l4.5-4.5" />}
        </svg>
      </button>
      {open ? (
        <div className="expandable__body">{children()}</div>
      ) : (
        <button type="button" className="expandable__summary" title={`Expand the configuration of ${of}`} onClick={() => setOpen(true)}>
          <Listed items={summary} />
        </button>
      )}
    </div>
  )
}

export function InlineText({
  value,
  onChange,
  placeholder,
  className = '',
  multiline = false,
  ariaLabel,
}: {
  value: string
  onChange: (next: string) => void
  placeholder?: string
  className?: string
  multiline?: boolean
  ariaLabel?: string
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const typing = useTypingRefused()

  useEffect(() => {
    if (!editing) setDraft(value)
  }, [value, editing])

  const commit = () => {
    setEditing(false)
    if (draft !== value) onChange(draft)
  }

  if (!editing) {
    return (
      <button
        type="button"
        className={`inline-text ${className} ${value ? '' : 'inline-text--empty'}`}
        onClick={() => setEditing(true)}
        aria-label={ariaLabel}
      >
        {value || placeholder || '—'}
      </button>
    )
  }

  const shared = {
    autoFocus: true,
    className: `inline-text__input ${className}`,
    value: draft,
    placeholder,
    'aria-label': ariaLabel,
    onBlur: commit,
    onChange: (event: { target: { value: string } }) => {
      if (typing.takes(draft, event.target.value)) setDraft(event.target.value)
    },
  }

  return multiline ? (
    <textarea
      {...shared}
      rows={3}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setDraft(value)
          setEditing(false)
        }
      }}
    />
  ) : (
    <input
      {...shared}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit()
        if (event.key === 'Escape') {
          setDraft(value)
          setEditing(false)
        }
      }}
    />
  )
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty__title">{title}</p>
      {hint && <p className="empty__hint">{hint}</p>}
      {action}
    </div>
  )
}

/**
 * The field a name turns into while it is being renamed in place. Enter or
 * leaving the field keeps the new name, Escape keeps the old one, and an empty
 * name is never kept.
 */
export function RenameInput({ value, label, onDone }: { value: string; label: string; onDone: (next: string | null) => void }) {
  const [draft, setDraft] = useState(value)
  const finish = (keep: boolean) => {
    const next = draft.trim()
    onDone(keep && next !== '' && next !== value ? next : null)
  }
  return (
    <input
      autoFocus
      className="inline-text__input rename-input"
      value={draft}
      aria-label={label}
      onFocus={(event) => event.target.select()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') finish(true)
        if (event.key === 'Escape') finish(false)
      }}
    />
  )
}
