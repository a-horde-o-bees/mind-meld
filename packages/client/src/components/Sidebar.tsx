import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { useEffect, useMemo, useState, type ComponentProps, type DragEvent } from 'react'
import type * as Y from 'yjs'
import {
  createFolder,
  deleteFolder,
  listFolders,
  itemsMap,
  listItems,
  TYPE_LABELS,
} from '@mind-meld/document/collab/collection-index'
import { forgetDoc, indexRoomFor, roomFor } from '../collab/docs'
import { useDoc, useYValue } from '../collab/hooks'
import { createDocument } from '../collab/transfer'
import { NewDocumentItems } from './NewDocumentMenu'
import { useReadOnlyGuard } from '../collab/read-only'
import { signOut } from '../lib/auth-client'
import {
  canWrite,
  createCollection,
  declineInvitation,
  deleteCollection,
  deletionQuestion,
  groupCollections,
  invitationText,
  joinCollection,
  orderCollections,
  ordersForMove,
  renameCollection,
  type Collection,
  type Invitation,
} from '../lib/collections'
import { dropVerdict, getTreeDrag, useTreeDrag, type TreeDrag } from '../lib/document-drag'
import { matchesText, parseQuery } from '../lib/query'
import { DRAG_SENSORS } from '../lib/drag'
import { useRoute } from '../lib/router'
import type { CollectionItem, Person } from '@mind-meld/document/lib/types'
import { CollectionTree } from './CollectionTree'
import { Destinations, DocumentMenu, TransferDialog, reporting, useDocumentActions } from './DocumentMenu'
import { MembersDialog } from './MembersDialog'
import { Avatar, Menu, RenameInput } from './ui'


export function Sidebar({
  collections,
  invitations,
  self,
  activeId,
  onOpen,
  onChanged,
  onClosed,
  onSettings,
}: {
  collections: Collection[]
  /** Collections this account is invited to and has not answered. */
  invitations: Invitation[]
  self: Person
  activeId: string | null
  onOpen: (collection: Collection, item: CollectionItem) => void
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
    if (drag.entry.kind === 'folder') void actions.transferFolder(kind, drag.entry.folder, drag.index, drag.collectionId, target)
    else if (kind === 'move') void actions.move(drag.entry.item, drag.index, target)
    else void actions.copy(drag.entry.item, drag.collectionId, target)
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
      await createCollection(name)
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
        {invitations.map((invitation) => (
          <InvitationEntry key={invitation.collectionId} invitation={invitation} onChanged={onChanged} />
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
          title={dropping.drag.entry.kind === 'folder' ? dropping.drag.entry.folder.title || 'Untitled' : dropping.drag.entry.item.title || 'Untitled'}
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
function InvitationEntry({ invitation, onChanged }: { invitation: Invitation; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="sidebar__invitation"
        aria-haspopup="dialog"
        title={invitationText(invitation)}
        onClick={() => setOpen(true)}
      >
        <span className="sidebar__item-title">{invitation.name}</span>
        <span className="sidebar__invitation-tag">Invitation</span>
      </button>
      {open && <InvitationDialog invitation={invitation} onChanged={onChanged} onClose={() => setOpen(false)} />}
    </>
  )
}

function InvitationDialog({
  invitation,
  onChanged,
  onClose,
}: {
  invitation: Invitation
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

  const answer = async (action: (id: string) => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action(invitation.collectionId)
      onClose()
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.')
      setBusy(false)
    }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`Invitation to ${invitation.name}`}>
      <div className="modal__panel">
        <h2>Invitation to “{invitation.name}”</h2>
        <p className="invitation__text">{invitationText(invitation)}</p>
        <p className="detail__hint">
          Join to see its documents and the people in it. Decline to remove the invitation; you can be invited again.
        </p>
        {error && (
          <p className="people__error" role="alert">
            {error}
          </p>
        )}
        <div className="modal__actions">
          <button type="button" className="button" onClick={onClose}>
            Not now
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => void answer(declineInvitation)}>
            Decline
          </button>
          <button type="button" className="button button--primary" disabled={busy} onClick={() => void answer(joinCollection)}>
            Join
          </button>
        </div>
      </div>
    </div>
  )
}

type SectionProps = ComponentProps<typeof CollectionSection>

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
  onOpen: (collection: Collection, item: CollectionItem) => void
  onChanged: () => Promise<void>
  onClosed: (collectionId: string) => void
  /** A document or folder of another collection was dropped on this one. */
  onDropped: (drag: TreeDrag) => void
  sectionRef?: (element: Element | null) => void
  /** Set when the heading drags the collection to a new place. */
  handleRef?: (element: Element | null) => void
  dragging?: boolean
}) {
  const handle = useDoc(indexRoomFor(collection.id), collection.id)
  const indexDoc = handle?.doc ?? null
  const items = useYValue(indexDoc ? itemsMap(indexDoc) : null, () => (indexDoc ? listItems(indexDoc) : []), [
    indexDoc,
  ])
  const [collapsed, setCollapsed] = useState(false)
  const [showingMembers, setShowingMembers] = useState(false)
  const [renaming, setRenaming] = useState<'collection' | null>(null)

  const writable = canWrite(collection)
  useReadOnlyGuard(indexDoc, !writable)
  const manageable = writable && !collection.personal

  const searching = search.trim() !== ''
  const folderCount = indexDoc ? listFolders(indexDoc).length : 0
  const visible = useMemo(() => {
    const query = parseQuery(search)
    return items.filter((item) => matchesText(query, `${item.title} ${TYPE_LABELS[item.type]}`))
  }, [items, search])

  const shapes = (folder: string | null, close: () => void) =>
    indexDoc && (
      <NewDocumentItems
        indexDoc={indexDoc}
        onPick={(starter) => {
          close()
          void reporting(async () => onOpen(collection, await createDocument(indexDoc, collection.id, starter, self.id, folder)))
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

  const rename = (name: string) => {
    void reporting(async () => {
      await renameCollection(collection.id, name)
      await onChanged()
    })
  }

  /** Close and forget, on this device, a collection that was deleted. */
  const forgetCollection = async () => {
    const rooms = items.map((item) => roomFor(item.type, item.id))
    onClosed(collection.id)
    await onChanged()
    await Promise.all([...rooms, indexRoomFor(collection.id)].map((room) => forgetDoc(room).catch(() => {})))
  }

  const removeCollection = () => {
    if (!window.confirm(deletionQuestion(collection, items.length))) return
    void reporting(async () => {
      await deleteCollection(collection.id)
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
        {renaming === 'collection' ? (
          <RenameInput
            value={collection.name}
            label="Collection name"
            onDone={(name) => {
              setRenaming(null)
              if (name !== null) rename(name)
            }}
          />
        ) : (
          <button
            type="button"
            className="sidebar__group"
            ref={handleRef}
            aria-expanded={!collapsed}
            title={manageable ? 'Double-click to rename' : undefined}
            onClick={() => setCollapsed((current) => !current)}
            onDoubleClick={() => {
              if (!manageable) return
              // The two clicks of a double-click each toggled the section.
              setRenaming('collection')
            }}
          >
            <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
            <span className="sidebar__item-title">{collection.name}</span>
          </button>
        )}

        {writable && (
          <Menu label="+" title={`New in ${collection.name}`} align="right">
            {(close) => (
              <>
                {indexDoc && (
                  <button type="button" onClick={() => { createFolder(indexDoc, 'New folder'); setCollapsed(false); close() }}>
                    <span aria-hidden="true">📁</span> Folder
                  </button>
                )}
                <div className="menu__label">New document</div>
                {shapes(null, close)}
              </>
            )}
          </Menu>
        )}

        {!collection.personal && (
          <Menu label="⋯" title={`${collection.name} actions`} align="right">
            {(close) => (
              <>
                {!collection.personal && (
                  <button type="button" onClick={() => { setShowingMembers(true); close() }}>
                    Share
                  </button>
                )}
                {writable && (
                  <button type="button" onClick={() => { navigate({ page: 'storage', collectionId: collection.id }); close() }}>
                    Free up storage
                  </button>
                )}
                {manageable && (
                  <>
                    <button type="button" onClick={() => { setRenaming('collection'); close() }}>
                      Rename
                    </button>
                    <button type="button" className="is-danger" onClick={() => { removeCollection(); close() }}>
                      Delete collection
                    </button>
                  </>
                )}
              </>
            )}
          </Menu>
        )}
      </div>

      {showingMembers && (
        <MembersDialog
          collection={collection}
          self={self}
          documents={items.length}
          onClose={() => setShowingMembers(false)}
          onLeft={(deleted) => {
            setShowingMembers(false)
            if (deleted) {
              void forgetCollection()
              return
            }
            onClosed(collection.id)
            void onChanged()
          }}
        />
      )}

      {!collapsed && indexDoc && searching && (
        visible.map((item) => (
          <div key={item.id} className={`sidebar__item ${item.id === activeId ? 'is-active' : ''}`}>
            <button type="button" className="sidebar__open" onClick={() => onOpen(collection, item)}>
              <span aria-hidden="true">{item.icon}</span>
              <span className="sidebar__item-title">{item.title || 'Untitled'}</span>
            </button>
          </div>
        ))
      )}

      {!collapsed && indexDoc && !searching && (
        <CollectionTree
          doc={indexDoc}
          label={`Documents in ${collection.name}`}
          writable={writable}
          activeId={activeId}
          onOpen={(item) => onOpen(collection, item)}
          collectionId={collection.id}
          itemMenu={(item, rename) => (
            <DocumentMenu
              item={item}
              collection={collection}
              collections={collections}
              indexDoc={indexDoc}
              selfId={self.id}
              onRename={rename}
            />
          )}
          folderMenu={(folder, rename) => (
            <Menu label="⋯" title={`${folder.title} actions`} align="right">
              {(close) => (
                <>
                  <button type="button" onClick={() => { rename(); close() }}>
                    Rename
                  </button>
                  <button type="button" onClick={() => { createFolder(indexDoc, 'New folder', folder.id); close() }}>
                    New folder here
                  </button>
                  <Destinations
                    collection={collection}
                    collections={collections}
                    close={close}
                    onMove={(target) => void actions.transferFolder('move', folder, indexDoc, collection.id, target)}
                    onCopy={(target) => void actions.transferFolder('copy', folder, indexDoc, collection.id, target)}
                  />
                  <button type="button" className="is-danger" title="What is inside moves up a level" onClick={() => { deleteFolder(indexDoc, folder.id); close() }}>
                    Delete folder
                  </button>
                  <div className="menu__label">New document here</div>
                  {shapes(folder.id, close)}
                </>
              )}
            </Menu>
          )}
        />
      )}

      {!collapsed && (searching ? visible.length === 0 : items.length === 0 && folderCount === 0) && (
        <p className="sidebar__empty">{items.length === 0 ? 'Nothing here yet' : 'No matches'}</p>
      )}
    </section>
  )
}
