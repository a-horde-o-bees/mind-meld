import type { ReactNode } from 'react'
import type { DocHandle } from '../collab/docs'
import { useConnectionStatus } from '../collab/hooks'
import { useReadOnly } from '../collab/read-only'
import { relativeTime } from '../lib/format'
import type { CollectionItem } from '../lib/types'
import { InlineText } from './ui'

export function DocHeader({
  item,
  handle,
  onRename,
  children,
}: {
  item: CollectionItem
  handle: DocHandle
  onRename: (title: string) => void
  children?: ReactNode
}) {
  const status = useConnectionStatus(handle)
  const readOnly = useReadOnly()

  return (
    <header className="doc__header">
      <div className="doc__title">
        <span className="doc__icon" aria-hidden="true">
          {item.icon}
        </span>
        {readOnly ? (
          <span className="doc__title-text">{item.title || 'Untitled'}</span>
        ) : (
          <InlineText
            value={item.title}
            onChange={onRename}
            placeholder="Untitled"
            className="doc__title-text"
            ariaLabel="Document title"
          />
        )}
        {readOnly && (
          <span className="doc__read-only" title="You are a reader in this collection. Changes you make here are not kept.">
            Read only
          </span>
        )}
      </div>

      <div className="doc__meta">
        {children}
        <span className={`status status--${status}`} title={statusTitle(status)}>
          <span className="status__dot" aria-hidden="true" />
          {statusLabel(status)}
        </span>
        {item.updatedAt > 0 && (
          <span className="doc__updated" title="Last change">
            {relativeTime(item.updatedAt)}
          </span>
        )}
      </div>
    </header>
  )
}

function statusLabel(status: string): string {
  if (status === 'connected') return 'Live'
  return status === 'connecting' ? 'Connecting' : 'Offline'
}

function statusTitle(status: string): string {
  if (status === 'connected') return 'Changes are syncing with the team'
  if (status === 'connecting') return 'Reconnecting…'
  return 'Working offline — changes are saved on this device and will sync when you reconnect'
}
