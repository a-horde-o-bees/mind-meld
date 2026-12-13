import { useEffect, useState } from 'react'
import type * as Y from 'yjs'
import type { ReadFolder, LocalCollection } from '@mind-meld/core/collab/collection-channel'
import { deleteDocument } from '../collab/deleting'
import { roomFor } from '../collab/docs'
import { askChangedAt } from '../collab/last-edit'
import { OperationError } from '@mind-meld/core/collab/operations'
import { useContents } from '../collab/contents'
import { copyDocument, moveDocument, saveAsTemplate, transferFolder } from '../collab/transfer'
import { canWrite, type Collection } from '../lib/collections'
import { relativeTime } from '../lib/format'
import { useRoute } from '../lib/router'
import type { ReadDocument } from '@mind-meld/core/collab/collection-channel'
import { Refused } from '../lib/saving'
import { showRefusal } from './RefusalNotice'
import { Menu } from './ui'
import { shownTitle } from '@mind-meld/core/collab/contents'

export async function reporting(action: () => Promise<void>): Promise<void> {
  try {
    await action()
  } catch (err) {
    if (err instanceof Refused) showRefusal(err)
    // A refusal says why without saying which change of the list it was.
    else if (err instanceof OperationError) window.alert(err.reason)
    else window.alert(err instanceof Error ? err.message : 'That did not work.')
  }
}

/** What can be done to a document as a whole, wherever it is asked for. */
export function useDocumentActions(selfId: string) {
  const [route, navigate] = useRoute()
  const open = (collectionId: string, listed: ReadDocument) => navigate({ collectionId, type: listed.type, id: listed.id })

  return {
    open,
    move: (listed: ReadDocument, fromCollectionId: string, target: Collection) =>
      reporting(async () => {
        await moveDocument(listed, fromCollectionId, target.id)
        // Its address names the collection it has just left.
        if (route.id === listed.id) open(target.id, listed)
      }),
    copy: (listed: ReadDocument, fromCollectionId: string, target: Collection) =>
      reporting(async () => {
        open(target.id, await copyDocument(listed, fromCollectionId, target.id, selfId))
      }),
    /** Move or copy a folder with everything under it. */
    transferFolder: (kind: 'move' | 'copy', folder: ReadFolder, fromList: Y.Doc, fromCollectionId: string, target: Collection) =>
      reporting(async () => {
        const arrived = await transferFolder(kind, folder.id, fromList, fromCollectionId, target.id, selfId)
        const shown = kind === 'move' ? arrived.find((listed) => listed.id === route.id) : undefined
        if (shown) open(target.id, shown)
      }),
    remove: (listed: ReadDocument, contents: LocalCollection) =>
      reporting(async () => {
        await deleteDocument(contents, listed)
      }),
  }
}

/** When a document last changed, asked of its room once as its menu opens: null until answered, and where it cannot be. */
function useChangedAt(room: string): number | null {
  const [answered, setAnswered] = useState<{ room: string; at: number | null } | null>(null)
  useEffect(() => {
    let current = true
    void askChangedAt(room).then((at) => {
      if (current) setAnswered({ room, at })
    })
    return () => {
      current = false
    }
  }, [room])
  return answered?.room === room ? answered.at : null
}

/** The menu's line saying when the document last changed, absent while that is not known. */
export function Updated({ at }: { at: number | null }) {
  return at === null ? null : <div className="menu__hint">Updated {relativeTime(at)}</div>
}

interface Props {
  listed: ReadDocument
  collection: Collection
  /** Every collection of this account. Those it can write in are where a document can go. */
  collections: Collection[]
  listDoc: Y.Doc
  selfId: string
  /** Turn the name into a field where this menu sits. */
  onRename: () => void
  floating?: boolean
}

/** The ⋯ menu of one document: the same list on its row in the tree and beside its name when open. */
export function DocumentMenu(props: Props) {
  return (
    <Menu label="⋯" title={`${shownTitle(props.listed)} actions`} align="right" floating={props.floating}>
      {(close) => <DocumentActions {...props} close={close} />}
    </Menu>
  )
}

function DocumentActions({ listed, collection, collections, listDoc, selfId, onRename, close }: Props & { close: () => void }) {
  const actions = useDocumentActions(selfId)
  const contents = useContents(listDoc, { id: collection.id, role: collection.role, writer: selfId })!
  const changedAt = useChangedAt(roomFor(listed.type, listed.id))
  return (
    <>
      <Updated at={changedAt} />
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
          const icon = window.prompt('Icon (an emoji)', listed.icon ?? '')
          if (icon !== null && icon.trim()) void reporting(async () => { await contents.change([{ op: 'change_document', document: listed.id, icon }]) })
          close()
        }}
      >
        Change icon
      </button>
      <button
        type="button"
        onClick={() => {
          void actions.copy(listed, collection.id, collection)
          close()
        }}
      >
        Duplicate
      </button>
      <button
        type="button"
        title="Offer this document's structure and blocks, without its records, under From template"
        onClick={() => {
          void reporting(async () => {
            await saveAsTemplate(listed, collection.id, listDoc)
          })
          close()
        }}
      >
        Save as custom template
      </button>
      <Destinations
        collection={collection}
        collections={collections}
        close={close}
        onMove={(target) => void actions.move(listed, collection.id, target)}
        onCopy={(target) => void actions.copy(listed, collection.id, target)}
      />
      <button
        type="button"
        className="is-danger"
        onClick={() => {
          void actions.remove(listed, contents)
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
