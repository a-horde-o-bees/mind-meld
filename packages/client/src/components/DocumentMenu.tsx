import { useState } from 'react'
import type * as Y from 'yjs'
import { deleteItem, updateItem, type Folder } from '../collab/collection-index'
import { forgetDoc, roomFor } from '../collab/docs'
import { copyDocument, moveDocument, saveAsTemplate, transferFolder } from '../collab/transfer'
import { canWrite, type Collection } from '../lib/collections'
import { relativeTime } from '../lib/format'
import { useRoute } from '../lib/router'
import { setHistoryOpen, useHistoryOpen } from '../lib/history-open'
import { setShaping, useShaping } from '../lib/shaping'
import type { CollectionItem } from '../lib/types'
import { Menu } from './ui'

export async function reporting(action: () => Promise<void>): Promise<void> {
  try {
    await action()
  } catch (err) {
    window.alert(err instanceof Error ? err.message : 'That did not work.')
  }
}

/** What can be done to a document as a whole, wherever it is asked for. */
export function useDocumentActions(selfId: string) {
  const [route, navigate] = useRoute()
  const open = (collectionId: string, item: CollectionItem) => navigate({ collectionId, type: item.type, id: item.id })

  return {
    open,
    move: (item: CollectionItem, fromIndex: Y.Doc, target: Collection) =>
      reporting(async () => {
        await moveDocument(item, fromIndex, target.id)
        // Its address names the collection it has just left.
        if (route.id === item.id) open(target.id, item)
      }),
    copy: (item: CollectionItem, fromCollectionId: string, target: Collection) =>
      reporting(async () => {
        open(target.id, await copyDocument(item, fromCollectionId, target.id, selfId))
      }),
    /** Move or copy a folder with everything under it. */
    transferFolder: (kind: 'move' | 'copy', folder: Folder, fromIndex: Y.Doc, fromCollectionId: string, target: Collection) =>
      reporting(async () => {
        const arrived = await transferFolder(kind, folder.id, fromIndex, fromCollectionId, target.id, selfId)
        const shown = kind === 'move' ? arrived.find((item) => item.id === route.id) : undefined
        if (shown) open(target.id, shown)
      }),
    remove: async (item: CollectionItem, index: Y.Doc) => {
      if (!window.confirm(`Delete “${item.title}”? This cannot be undone.`)) return
      const room = roomFor(item.type, item.id)
      deleteItem(index, item.id)
      // Drop the document itself, both on the server and in this browser's cache,
      // so a deleted item cannot reappear from an offline copy.
      await fetch(`/api/rooms/${encodeURIComponent(room)}`, { method: 'DELETE' }).catch(() => {})
      await forgetDoc(room).catch(() => {})
    },
  }
}

interface Props {
  item: CollectionItem
  collection: Collection
  /** Every collection of this account. Those it can write in are where a document can go. */
  collections: Collection[]
  indexDoc: Y.Doc
  selfId: string
  /** Turn the name into a field where this menu sits. */
  onRename: () => void
  floating?: boolean
}

/** The ⋯ menu of one document: the same list on its row in the tree and beside its name when open. */
export function DocumentMenu(props: Props) {
  return (
    <Menu label="⋯" title={`${props.item.title || 'Untitled'} actions`} align="right" floating={props.floating}>
      {(close) => <Items {...props} close={close} />}
    </Menu>
  )
}

function Items({ item, collection, collections, indexDoc, selfId, onRename, close }: Props & { close: () => void }) {
  const actions = useDocumentActions(selfId)
  const shaping = useShaping(item.id)
  const history = useHistoryOpen(item.id)
  return (
    <>
      <div className="menu__hint">Updated {relativeTime(item.updatedAt) || 'just now'}</div>
      <button
        type="button"
        onClick={() => {
          onRename()
          close()
        }}
      >
        Rename
      </button>
      <button
        type="button"
        onClick={() => {
          const icon = window.prompt('Icon (an emoji)', item.icon)
          if (icon !== null && icon.trim()) updateItem(indexDoc, item.id, { icon: icon.trim() })
          close()
        }}
      >
        Change icon
      </button>
      <button
        type="button"
        onClick={() => {
          setShaping(item.id, !shaping)
          setHistoryOpen(item.id, false)
          actions.open(collection.id, item)
          close()
        }}
      >
        {shaping ? 'Done editing shape' : 'Edit shape'}
      </button>
      <button
        type="button"
        onClick={() => {
          setHistoryOpen(item.id, !history)
          actions.open(collection.id, item)
          close()
        }}
      >
        {history ? 'Close history' : 'Version history'}
      </button>
      <button
        type="button"
        onClick={() => {
          void actions.copy(item, collection.id, collection)
          close()
        }}
      >
        Duplicate
      </button>
      <button
        type="button"
        title="Offer this document's fields and views, without its content, under From template"
        onClick={() => {
          void reporting(async () => {
            await saveAsTemplate(item, collection.id, indexDoc)
          })
          close()
        }}
      >
        Save as template
      </button>
      <Destinations
        collection={collection}
        collections={collections}
        close={close}
        onMove={(target) => void actions.move(item, indexDoc, target)}
        onCopy={(target) => void actions.copy(item, collection.id, target)}
      />
      <button
        type="button"
        className="is-danger"
        onClick={() => {
          void actions.remove(item, indexDoc)
          close()
        }}
      >
        Delete
      </button>
    </>
  )
}

/** "Move to" and "Copy to", each opening in place to list the other collections this account can write in. */
export function Destinations({
  collection,
  collections,
  close,
  onMove,
  onCopy,
}: {
  collection: Collection
  collections: Collection[]
  close: () => void
  onMove: (target: Collection) => void
  onCopy: (target: Collection) => void
}) {
  const [expanded, setExpanded] = useState<'move' | 'copy' | null>(null)
  const others = collections.filter((other) => other.id !== collection.id && canWrite(other))

  const destinations = (kind: 'move' | 'copy', label: string, go: (target: Collection) => void) => (
    <>
      <button
        type="button"
        aria-expanded={expanded === kind}
        disabled={others.length === 0}
        title={others.length === 0 ? 'There is no other collection you can add to' : undefined}
        onClick={() => setExpanded(expanded === kind ? null : kind)}
      >
        {label} <span aria-hidden="true">{expanded === kind ? '▾' : '▸'}</span>
      </button>
      {expanded === kind &&
        others.map((target) => (
          <button
            key={target.id}
            type="button"
            className="menu__nested"
            onClick={() => {
              go(target)
              close()
            }}
          >
            {target.name}
          </button>
        ))}
    </>
  )

  return (
    <>
      {destinations('move', 'Move to', onMove)}
      {destinations('copy', 'Copy to', onCopy)}
    </>
  )
}

/** Asked when a document or a folder is dropped on another collection, since a drop alone does not say which was meant. */
export function TransferDialog({
  title,
  target,
  note,
  onMove,
  onCopy,
  onCancel,
}: {
  title: string
  target: string
  /** What else the choice covers, said under the question. */
  note?: string
  onMove: () => void
  onCopy: () => void
  onCancel: () => void
}) {
  return (
    <div className="modal" onClick={onCancel}>
      <div
        className="modal__panel modal__panel--narrow"
        role="alertdialog"
        aria-modal="true"
        aria-label={`Move or copy ${title} to ${target}?`}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel()
        }}
      >
        <h2>
          Move or copy “{title}” to {target}?
        </h2>
        {note && <p className="modal__note">{note}</p>}
        <div className="modal__actions">
          <button type="button" className="button button--primary" autoFocus onClick={onMove}>
            Move
          </button>
          <button type="button" className="button" onClick={onCopy}>
            Copy
          </button>
          <button type="button" className="button button--ghost" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
