import type { ReactNode } from 'react'
import type { DocHandle } from '../collab/docs'
import { useConnectionStatus } from '../collab/hooks'
import { useReadOnly } from '../collab/read-only'
import { relativeTime } from '../lib/format'
import type { CollectionItem } from '../lib/types'

/**
 * How the document stands on this device: live or offline, when it last
 * changed, and whether changes here are kept. It is the first thing in the
 * document's contents and scrolls away with them; the name stays on the tab.
 */
export function DocMeta({ item, handle, children }: { item: CollectionItem; handle: DocHandle; children?: ReactNode }) {
  const status = useConnectionStatus(handle)
  const readOnly = useReadOnly()

  return (
    <div className="doc__meta">
      {readOnly && (
        <span className="doc__read-only" title="You are a reader in this collection. Changes you make here are not kept.">
          Read only
        </span>
      )}
      <span className={`status status--${status}`} title={statusTitle(status)}>
        <span className="status__dot" aria-hidden="true" />
        {statusLabel(status)}
      </span>
      {item.updatedAt > 0 && (
        <span className="doc__updated" title="Last change">
          Edited {relativeTime(item.updatedAt)}
        </span>
      )}
      {children}
    </div>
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
