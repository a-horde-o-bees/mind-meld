import { useEffect, useRef, useState, type ReactNode } from 'react'
import { initials } from '../lib/format'
import type { Person } from '../lib/types'

function colorFor(id: string): string {
  let hash = 0
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0
  }
  return `hsl(${hash % 360} 65% 45%)`
}

export function Avatar({ person, size = 26, title }: { person: Person; size?: number; title?: string }) {
  const [failed, setFailed] = useState(false)
  const label = title ?? `${person.name} (${person.email})`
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

export function Menu({
  label,
  children,
  title,
  className = '',
  align = 'left',
  opens = 'down',
}: {
  label: ReactNode
  children: (close: () => void) => ReactNode
  title?: string
  className?: string
  align?: 'left' | 'right'
  opens?: 'down' | 'up'
}) {
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div className="menu" ref={container}>
      <button
        type="button"
        className={`menu__trigger ${className}`}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
        title={title}
      >
        {label}
      </button>
      {open && (
        <div className={`menu__popover menu__popover--${align} menu__popover--${opens}`} role="menu">
          {children(() => setOpen(false))}
        </div>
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
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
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
