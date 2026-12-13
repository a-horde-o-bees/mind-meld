import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { useEffect, useMemo, useState, type ComponentProps, type DragEvent } from 'react'
import { TYPE_LABELS } from '@mind-meld/core/collab/contents'
import { conflictedIds, useContents, useContentsConflicts, useContentsValue } from '../collab/contents'
import { forgetDoc, listRoomFor, roomFor } from '../collab/docs'
import { useDoc } from '../collab/hooks'
import { createDocument } from '../collab/transfer'
import { onlineOf, refusalSaid, serverOnline } from '../collab/online'
import { NewDocumentItems } from './NewDocumentMenu'
import { useReadOnlyGuard } from '../collab/read-only'
import { signOut } from '../lib/auth-client'
import {
  canWrite,
  deletionQuestion,
  groupCollections,
  inviteText,
  orderCollections,
  ordersForMove,
  type Collection,
  type ReceivedInvite,
} from '../lib/collections'
import { dropVerdict, getTreeDrag, useTreeDrag, type TreeDrag } from '../lib/document-drag'
import { matchesText, parseQuery } from '../lib/query'
import { DRAG_SENSORS } from '../lib/drag'
import { useRoute } from '../lib/router'
import type { Person } from '@mind-meld/core/lib/types'
import type { ReadDocument } from '@mind-meld/core/collab/collection-channel'
import { CollectionTree } from './CollectionTree'
import { Destinations, DocumentMenu, TransferDialog, reporting, useDocumentActions } from './DocumentMenu'
import { CollectionSettingsDialog } from './CollectionSettingsDialog'
import { ConflictMark, ContentsConflicts } from './ContentsConflicts'
import { shownTitle, ShownIcon } from './UnsettledNames'
import { Avatar, Menu } from './ui'


const NOTHING_LISTED: { documents: ReadDocument[]; folderCount: number } = { documents: [], folderCount: 0 }

export function Sidebar({
  collections,
  invites,
  self,
  activeId,
  onOpen,
  onChanged,
  onClosed,
  onSettings,
}: {
  collections: Collection[]
  /** Collections this account is invited to and has not answered. */
  invites: ReceivedInvite[]
  self: Person
  activeId: string | null
  onOpen: (collection: Collection, listed: ReadDocument) => void
  onChanged: () => Promise<void>
  onClosed: (collectionId: string) => void
  onSettings: () => void
}) {
  const [search, setSearch] = useState('')
  // The order just dropped, shown until the server's list comes back with it.
  const [dropped, setDropped] = useState<string[] | null>(null)
  // What was dropped on another collection, until it is said whether it moves or is copied.
  const [dropping, setDropping] = useState<{ drag: TreeDrag; target: Collection } | null>(null)
  const transfer = (kind: 'move' | 'copy') => {
    if (!dropping) return
    const { drag, target } = dropping
    if (drag.entry.kind === 'folder') void actions.transferFolder(kind, drag.entry.folder, drag.list, drag.collectionId, target)
    else if (kind === 'move') void actions.move(drag.entry.listed, drag.collectionId, target)
    else void actions.copy(drag.entry.listed, drag.collectionId, target)
    setDropping(null)
  }
  const actions = useDocumentActions(self.id)

  const { personal, editing, reading } = useMemo(() => {
    const groups = groupCollections(collections)
    if (!dropped) return groups
    const position = (collection: Collection) => {
      const index = dropped.indexOf(collection.id)
      return index === -1 ? dropped.length : index
    }
    const placed = (group: Collection[]) => [...group].sort((a, b) => position(a) - position(b))
    return { personal: groups.personal, editing: placed(groups.editing), reading: placed(groups.reading) }
  }, [collections, dropped])

  const sectionProps = (collection: Collection) => ({
    collection,
    collections,
    self,
    search,
    activeId,
    onOpen,
    onChanged,
    onClosed,
    onDropped: (drag: TreeDrag) => setDropping({ drag, target: collection }),
  })

  // A collection moves only among those of its own group: editing or reading.
  const onDragEnd = (group: Collection[]): ComponentProps<typeof DragDropProvider>['onDragEnd'] => (event) => {
    const source = event.operation.source
    if (event.canceled || !isSortable(source)) return
    const from = source.sortable.initialIndex
    const to = source.sortable.index
    const orders = ordersForMove(group, from, to)
    if (Object.keys(orders).length === 0) return
    const next = group.map((collection) => collection.id)
    next.splice(to, 0, ...next.splice(from, 1))
    setDropped(next)
    void reporting(async () => {
      try {
        await orderCollections(orders)
        await onChanged()
      } finally {
        setDropped(null)
      }
    })
  }

  const create = () => {
    const name = window.prompt('Name the new collection')
    if (!name?.trim()) return
    void reporting(async () => {
      await serverOnline.make(name)
      await onChanged()
    })
  }

  return (
    <nav className="sidebar" aria-label="Collections">
      <div className="sidebar__brand">
        <span className="sidebar__logo" aria-hidden="true">
          ⬡
        </span>
        <span>Mind Meld</span>
        <span className="sidebar__version">({__APP_VERSION__})</span>
      </div>

      <input
        className="search search--sidebar"
        type="search"
        value={search}
        placeholder="Search your collections"
        aria-label="Search your collections"
        onChange={(event) => setSearch(event.target.value)}
      />

      <div className="sidebar__list">
        {personal.map((collection) => (
          <CollectionSection key={collection.id} {...sectionProps(collection)} />
        ))}
        {invites.map((invite) => (
          <InviteEntry key={invite.collectionId} invite={invite} onChanged={onChanged} />
        ))}
        <DragDropProvider sensors={DRAG_SENSORS} onDragEnd={onDragEnd(editing)}>
          {editing.map((collection, index) => (
            <SortableSection key={collection.id} index={index} {...sectionProps(collection)} />
          ))}
        </DragDropProvider>
        {reading.length > 0 && <h2 className="sidebar__heading">Read only</h2>}
        <DragDropProvider sensors={DRAG_SENSORS} onDragEnd={onDragEnd(reading)}>
          {reading.map((collection, index) => (
            <SortableSection key={collection.id} index={index} {...sectionProps(collection)} />
          ))}
        </DragDropProvider>

        <button type="button" className="button sidebar__new-collection" onClick={create}>
          + New collection
        </button>
      </div>

      {dropping && (
        <TransferDialog
          title={shownTitle(dropping.drag.entry.kind === 'folder' ? dropping.drag.entry.folder : dropping.drag.entry.listed)}
          target={dropping.target.name}
          note={dropping.drag.entry.kind === 'folder' ? 'Everything in the folder goes with it.' : undefined}
          onMove={() => transfer('move')}
          onCopy={() => transfer('copy')}
          onCancel={() => setDropping(null)}
        />
      )}

      <footer className="sidebar__footer">
        <Menu
          label={
            <>
              <Avatar person={self} size={24} />
              <span className="sidebar__me">{self.name}</span>
            </>
          }
          title="Account"
          className="sidebar__account"
          opens="up"
        >
          {(close) => (
            <>
              <button type="button" onClick={() => { onSettings(); close() }}>
                Settings
              </button>
              <button type="button" onClick={() => { void signOut(); close() }}>
                Log out
              </button>
            </>
          )}
        </Menu>
      </footer>
    </nav>
  )
}

/** A collection this account is invited to: not yet its own, so drawn subdued, and opened to join or decline. */
function InviteEntry({ invite, onChanged }: { invite: ReceivedInvite; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="sidebar__invite"
        aria-haspopup="dialog"
        title={inviteText(invite)}
        onClick={() => setOpen(true)}
      >
        <span className="sidebar__item-title">{invite.name}</span>
        <span className="sidebar__invite-tag">Invite</span>
      </button>
      {open && <InviteDialog invite={invite} onChanged={onChanged} onClose={() => setOpen(false)} />}
    </>
  )
}

function InviteDialog({
  invite,
  onChanged,
  onClose,
}: {
  invite: ReceivedInvite
  onChanged: () => Promise<void>
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const answer = async (op: 'join' | 'decline') => {
    setBusy(true)
    setError(null)
    try {
      await onlineOf(invite.collectionId).change([{ op }])
      onClose()
      await onChanged()
    } catch (err) {
      setError(refusalSaid(err))
      setBusy(false)
    }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`Invite to ${invite.name}`}>
      <div className="modal__panel">
        <h2>Invite to “{invite.name}”</h2>
        <p className="invite__text">{inviteText(invite)}</p>
        <p className="detail__hint">
          Join to see its documents and its members. Decline to remove the invite; you can be invited again.
        </p>
        {error && (
          <p className="members__error" role="alert">
            {error}
          </p>
        )}
        <div className="modal__actions">
          <button type="button" className="button" onClick={onClose}>
            Not now
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => void answer('decline')}>
            Decline
          </button>
          <button type="button" className="button button--primary" disabled={busy} onClick={() => void answer('join')}>
            Join
          </button>
        </div>
      </div>
    </div>
  )
}

type SectionProps = ComponentProps<typeof CollectionSection>

/** A collection's name, which shows and hides its documents. */
export function CollectionHeading({
  name,
  collapsed,
  handleRef,
  onToggle,
}: {
  name: string
  collapsed: boolean
  handleRef?: (element: Element | null) => void
  onToggle: () => void
}) {
  return (
    <button type="button" className="sidebar__group" ref={handleRef} aria-expanded={!collapsed} onClick={onToggle}>
      <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
      <span className="sidebar__item-title">{name}</span>
    </button>
  )
}

/** The items of a collection's `⋯` menu. */
export function CollectionActions({
  personal,
  writable,
  manageable,
  onSettings,
  onHistory,
  onFreeStorage,
  onDelete,
}: {
  personal: boolean
  writable: boolean
  /** An editor of a collection that is not the personal one. */
  manageable: boolean
  onSettings: () => void
  onHistory: () => void
  onFreeStorage: () => void
  onDelete: () => void
}) {
  return (
    <>
      <button type="button" onClick={onSettings}>
        Settings
      </button>
      <button type="button" onClick={onHistory}>
        History
      </button>
      {writable && !personal && (
        <button type="button" onClick={onFreeStorage}>
          Free up storage
        </button>
      )}
      {manageable && (
        <button type="button" className="is-danger" onClick={onDelete}>
          Delete collection
        </button>
      )}
    </>
  )
}

/** A collection that can be dragged by its heading to a new place among the others. */
function SortableSection({ index, ...props }: SectionProps & { index: number }) {
  const { ref, handleRef, isDragSource } = useSortable({ id: props.collection.id, index })
  return <CollectionSection {...props} sectionRef={ref} handleRef={handleRef} dragging={isDragSource} />
}

function CollectionSection({
  collection,
  collections,
  self,
  search,
  activeId,
  onOpen,
  onChanged,
  onClosed,
  onDropped,
  sectionRef,
  handleRef,
  dragging = false,
}: {
  collection: Collection
  collections: Collection[]
  self: Person
  search: string
  activeId: string | null
  onOpen: (collection: Collection, listed: ReadDocument) => void
  onChanged: () => Promise<void>
  onClosed: (collectionId: string) => void
  /** A document or folder of another collection was dropped on this one. */
  onDropped: (drag: TreeDrag) => void
  sectionRef?: (element: Element | null) => void
  /** Set when the heading drags the collection to a new place. */
  handleRef?: (element: Element | null) => void
  dragging?: boolean
}) {
  const handle = useDoc(listRoomFor(collection.id), collection.id)
  const listDoc = handle?.doc ?? null
  const contents = useContents(listDoc, { id: collection.id, role: collection.role, writer: self.id })
  const { documents, folderCount } = useContentsValue(contents, (read) => ({ documents: read.documents(), folderCount: read.folders().length }), NOTHING_LISTED)
  const [collapsed, setCollapsed] = useState(false)
  const [showingSettings, setShowingSettings] = useState(false)
  const conflicts = useContentsConflicts(contents)
  const conflicted = useMemo(() => conflictedIds(conflicts), [conflicts])
  // Null while the list of conflicts is closed, else the thing it was opened at.
  const [conflictsOpen, setConflictsOpen] = useState<string | null>(null)

  const writable = canWrite(collection)
  useReadOnlyGuard(listDoc, !writable)
  const manageable = writable && !collection.personal

  const searching = search.trim() !== ''
  const visible = useMemo(() => {
    const query = parseQuery(search)
    return documents.filter((listed) => matchesText(query, `${shownTitle(listed)} ${TYPE_LABELS[listed.type]}`))
  }, [documents, search])

  const newDocumentItems = (folder: string | null, close: () => void) =>
    contents &&
    listDoc && (
      <NewDocumentItems
        contents={contents}
        onPick={(starter) => {
          close()
          void reporting(async () => onOpen(collection, await createDocument(listDoc, collection.id, starter, self.id, folder)))
        }}
      />
    )

  // A drag from another collection is settled here, before this collection's
  // tree sees it: the tree would offer its rows and folders as places to drop.
  const drag = useTreeDrag()
  const actions = useDocumentActions(self.id)
  const [, navigate] = useRoute()
  // The drag this collection is under, so one that ended elsewhere leaves nothing lit for the next.
  const [over, setOver] = useState<object | null>(null)
  const verdict = dropVerdict(drag, { id: collection.id, writable })
  const onDragOver = (event: DragEvent) => {
    const now = dropVerdict(getTreeDrag(), { id: collection.id, writable })
    if (now === 'own') return
    event.stopPropagation()
    if (now === 'refuse') {
      event.dataTransfer.dropEffect = 'none'
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setOver(getTreeDrag())
  }
  const onDrop = (event: DragEvent) => {
    const now = getTreeDrag()
    if (dropVerdict(now, { id: collection.id, writable }) === 'own') return
    event.stopPropagation()
    setOver(null)
    if (dropVerdict(now, { id: collection.id, writable }) !== 'accept' || !now) return
    event.preventDefault()
    onDropped(now)
  }

  const rename = async (name: string, was: string) => {
    try {
      await onlineOf(collection.id).change([{ op: 'rename_collection', name, was }])
    } catch (err) {
      await onChanged().catch(() => {})
      throw new Error(refusalSaid(err))
    }
    await onChanged()
  }

  /** Close and forget, on this device, a collection that was deleted. */
  const forgetCollection = async () => {
    const rooms = documents.map((listed) => roomFor(listed.type, listed.id))
    onClosed(collection.id)
    await onChanged()
    await Promise.all([...rooms, listRoomFor(collection.id)].map((room) => forgetDoc(room).catch(() => {})))
  }

  const removeCollection = () => {
    if (!window.confirm(deletionQuestion(collection, documents.length))) return
    // The question asked is what deleting it takes, so it is accepted with it.
    void reporting(async () => {
      await onlineOf(collection.id).change([{ op: 'delete_collection' }], { confirm: true })
      await forgetCollection()
    })
  }

  return (
    <section
      ref={sectionRef}
      className={[dragging ? 'is-dragging' : '', over !== null && over === drag && verdict === 'accept' ? 'is-document-target' : ''].join(' ').trim() || undefined}
      onDragOverCapture={onDragOver}
      onDropCapture={onDrop}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null)
      }}
    >
      <div className="sidebar__collection">
        <CollectionHeading
          name={collection.name}
          collapsed={collapsed}
          handleRef={handleRef}
          onToggle={() => setCollapsed((current) => !current)}
        />

        {writable && (
          <Menu label="+" title={`New in ${collection.name}`} align="right">
            {(close) => (
              <>
                {contents && (
                  <button type="button" onClick={() => { void reporting(async () => { await contents.change([{ op: 'add_folder', title: 'New folder' }]) }); setCollapsed(false); close() }}>
                    <span aria-hidden="true">📁</span> Folder
                  </button>
                )}
                <div className="menu__label">New document</div>
                {newDocumentItems(null, close)}
              </>
            )}
          </Menu>
        )}

        <Menu label="⋯" title={`${collection.name} actions`} align="right">
          {(close) => (
            <CollectionActions
              personal={collection.personal}
              writable={writable}
              manageable={manageable}
              onSettings={() => { setShowingSettings(true); close() }}
              onHistory={() => { navigate({ page: 'history', collectionId: collection.id }); close() }}
              onFreeStorage={() => { navigate({ page: 'storage', collectionId: collection.id }); close() }}
              onDelete={() => { removeCollection(); close() }}
            />
          )}
        </Menu>
      </div>

      {contents && <ContentsConflicts contents={contents} collectionId={collection.id} readOnly={!writable} open={conflictsOpen} onOpen={setConflictsOpen} />}

      {showingSettings && (
        <CollectionSettingsDialog
          collection={collection}
          self={self}
          documents={documents.length}
          onRename={rename}
          onClose={() => setShowingSettings(false)}
          onLeft={(deleted) => {
            setShowingSettings(false)
            if (deleted) {
              void forgetCollection()
              return
            }
            onClosed(collection.id)
            void onChanged()
          }}
        />
      )}

      {!collapsed && listDoc && searching && (
        visible.map((listed) => (
          <div key={listed.id} className={`sidebar__item ${listed.id === activeId ? 'is-active' : ''}`}>
            <button type="button" className="sidebar__open" onClick={() => onOpen(collection, listed)}>
              <ShownIcon thing={listed} />
              <span className="sidebar__item-title">{shownTitle(listed)}</span>
            </button>
            {conflicted.has(listed.id) && <ConflictMark name={shownTitle(listed)} onOpen={() => setConflictsOpen(`documents|${listed.id}`)} />}
          </div>
        ))
      )}

      {!collapsed && listDoc && contents && !searching && (
        <CollectionTree
          doc={listDoc}
          contents={contents}
          label={`Documents in ${collection.name}`}
          writable={writable}
          activeId={activeId}
          onOpen={(listed) => onOpen(collection, listed)}
          collectionId={collection.id}
          conflicts={conflicts}
          onConflict={setConflictsOpen}
          listedMenu={(listed, rename) => (
            <DocumentMenu
              listed={listed}
              collection={collection}
              collections={collections}
              listDoc={listDoc}
              selfId={self.id}
              onRename={rename}
            />
          )}
          folderMenu={(folder, rename) => (
            <Menu label="⋯" title={`${shownTitle(folder)} actions`} align="right">
              {(close) => (
                <>
                  <button type="button" onClick={() => { rename(); close() }}>
                    Rename
                  </button>
                  <button type="button" onClick={() => { void reporting(async () => { await contents.change([{ op: 'add_folder', title: 'New folder', in: folder.id }]) }); close() }}>
                    New folder here
                  </button>
                  <Destinations
                    collection={collection}
                    collections={collections}
                    close={close}
                    onMove={(target) => void actions.transferFolder('move', folder, listDoc, collection.id, target)}
                    onCopy={(target) => void actions.transferFolder('copy', folder, listDoc, collection.id, target)}
                  />
                  <button type="button" className="is-danger" title="What is inside moves up a level" onClick={() => { void reporting(async () => { await contents.change([{ op: 'delete_folder', folder: folder.id }]) }); close() }}>
                    Delete folder
                  </button>
                  <div className="menu__label">New document here</div>
                  {newDocumentItems(folder.id, close)}
                </>
              )}
            </Menu>
          )}
        />
      )}

      {!collapsed && (searching ? visible.length === 0 : documents.length === 0 && folderCount === 0) && (
        <p className="sidebar__empty">{documents.length === 0 ? 'Nothing here yet' : 'No matches'}</p>
      )}
    </section>
  )
}
