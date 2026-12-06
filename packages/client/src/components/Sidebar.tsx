import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { Fragment, useMemo, useState, type ComponentProps } from 'react'
import {
  createFolder,
  deleteFolder,
  deleteItem,
  listFolders,
  itemsMap,
  listItems,
  TYPE_LABELS,
  updateItem,
} from '../collab/collection-index'
import { forgetDoc, indexRoomFor, roomFor } from '../collab/docs'
import { useDoc, useYValue } from '../collab/hooks'
import { TEMPLATES } from '../collab/templates'
import { copyDocument, createDocument, moveDocument } from '../collab/transfer'
import { usePresence } from '../collab/presence'
import { useReadOnlyGuard } from '../collab/read-only'
import { signOutEverywhere, signOut } from '../lib/auth-client'
import {
  canWrite,
  createCollection,
  deleteCollection,
  orderCollections,
  ordersForMove,
  renameCollection,
  type Collection,
} from '../lib/collections'
import { relativeTime } from '../lib/format'
import { matchesText, parseQuery } from '../lib/query'
import { DRAG_SENSORS } from '../lib/drag'
import type { CollectionItem, Person } from '../lib/types'
import { AccountDialog } from './AccountDialog'
import { CollectionTree } from './CollectionTree'
import { PeopleDialog } from './PeopleDialog'
import { Avatar, Menu, RenameInput } from './ui'


async function reporting(action: () => Promise<void>): Promise<void> {
  try {
    await action()
  } catch (err) {
    window.alert(err instanceof Error ? err.message : 'That did not work.')
  }
}

export function Sidebar({
  collections,
  self,
  activeId,
  onOpen,
  onChanged,
  onClosed,
}: {
  collections: Collection[]
  self: Person
  activeId: string | null
  onOpen: (collection: Collection, item: CollectionItem) => void
  onChanged: () => Promise<void>
  onClosed: (collectionId: string) => void
}) {
  const [search, setSearch] = useState('')
  const [showingAccount, setShowingAccount] = useState(false)
  // The order just dropped, shown until the server's list comes back with it.
  const [dropped, setDropped] = useState<string[] | null>(null)

  const personal = collections.filter((collection) => collection.personal)
  const shared = useMemo(() => {
    const listed = collections.filter((collection) => !collection.personal)
    if (!dropped) return listed
    const position = (collection: Collection) => {
      const index = dropped.indexOf(collection.id)
      return index === -1 ? dropped.length : index
    }
    return [...listed].sort((a, b) => position(a) - position(b))
  }, [collections, dropped])

  const sectionProps = (collection: Collection) => ({
    collection,
    others: collections.filter((other) => other.id !== collection.id && canWrite(other)),
    self,
    search,
    activeId,
    onOpen,
    onChanged,
    onClosed,
  })

  const onDragEnd: ComponentProps<typeof DragDropProvider>['onDragEnd'] = (event) => {
    const source = event.operation.source
    if (event.canceled || !isSortable(source)) return
    const from = source.sortable.initialIndex
    const to = source.sortable.index
    const orders = ordersForMove(shared, from, to)
    if (Object.keys(orders).length === 0) return
    const next = shared.map((collection) => collection.id)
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
        <DragDropProvider sensors={DRAG_SENSORS} onDragEnd={onDragEnd}>
          {shared.map((collection, index) => (
            <SortableSection key={collection.id} index={index} {...sectionProps(collection)} />
          ))}
        </DragDropProvider>

        <button type="button" className="button sidebar__new-collection" onClick={create}>
          + New collection
        </button>
      </div>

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
              <div className="menu__hint">{self.email}</div>
              <button type="button" onClick={() => { void signOut(); close() }}>
                Sign out
              </button>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm('Sign out on every device?')) void signOutEverywhere()
                  close()
                }}
              >
                Sign out everywhere
              </button>
              <button type="button" onClick={() => { setShowingAccount(true); close() }}>
                Account and agent apps…
              </button>
            </>
          )}
        </Menu>
        {showingAccount && <AccountDialog self={self} onClose={() => setShowingAccount(false)} />}
      </footer>
    </nav>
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
  others,
  self,
  search,
  activeId,
  onOpen,
  onChanged,
  onClosed,
  sectionRef,
  handleRef,
  dragging = false,
}: {
  collection: Collection
  /** The other collections this account can write in: where a document can be moved or copied to. */
  others: Collection[]
  self: Person
  search: string
  activeId: string | null
  onOpen: (collection: Collection, item: CollectionItem) => void
  onChanged: () => Promise<void>
  onClosed: (collectionId: string) => void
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
  const presence = usePresence(handle, self)
  const [collapsed, setCollapsed] = useState(false)
  const [showingPeople, setShowingPeople] = useState(false)
  const [renaming, setRenaming] = useState<'collection' | null>(null)

  const writable = canWrite(collection)
  useReadOnlyGuard(indexDoc, !writable)
  const manageable = collection.role === 'owner' && !collection.personal

  const searching = search.trim() !== ''
  const folderCount = indexDoc ? listFolders(indexDoc).length : 0
  const visible = useMemo(() => {
    const query = parseQuery(search)
    return items.filter((item) => matchesText(query, `${item.title} ${TYPE_LABELS[item.type]}`))
  }, [items, search])

  const shapes = (folder: string | null, close: () => void) =>
    TEMPLATES.map((template) => (
      <button
        key={template.key}
        type="button"
        title={template.hint}
        onClick={() => {
          if (indexDoc) onOpen(collection, createDocument(indexDoc, collection.id, template, self.id, folder))
          close()
        }}
      >
        <span aria-hidden="true">{template.icon}</span> {template.label}
      </button>
    ))

  const remove = async (item: CollectionItem) => {
    if (!indexDoc || !window.confirm(`Delete “${item.title}”? This cannot be undone.`)) return
    const room = roomFor(item.type, item.id)
    deleteItem(indexDoc, item.id)
    // Drop the document itself, both on the server and in this browser's cache,
    // so a deleted item cannot reappear from an offline copy.
    await fetch(`/api/rooms/${encodeURIComponent(room)}`, { method: 'DELETE' }).catch(() => {})
    await forgetDoc(room).catch(() => {})
  }

  const move = (item: CollectionItem, target: Collection) =>
    reporting(async () => {
      if (!indexDoc) return
      await moveDocument(item, indexDoc, target.id)
      if (activeId === item.id) onOpen(target, item)
    })

  const copy = (item: CollectionItem, target: Collection) =>
    reporting(async () => {
      onOpen(target, await copyDocument(item, collection.id, target.id, self.id))
    })

  const rename = (name: string) => {
    void reporting(async () => {
      await renameCollection(collection.id, name)
      await onChanged()
    })
  }

  const removeCollection = () => {
    if (!window.confirm(`Delete “${collection.name}” and everything in it? This cannot be undone.`)) return
    void reporting(async () => {
      const rooms = items.map((item) => roomFor(item.type, item.id))
      await deleteCollection(collection.id)
      onClosed(collection.id)
      await onChanged()
      await Promise.all([...rooms, indexRoomFor(collection.id)].map((room) => forgetDoc(room).catch(() => {})))
    })
  }

  return (
    <section ref={sectionRef} className={dragging ? 'is-dragging' : undefined}>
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

        {presence.length > 0 && (
          <div className="sidebar__presence" title={presence.map((person) => person.name).join(', ')}>
            {presence.slice(0, 3).map((person) => (
              <Avatar key={person.id} person={person} size={18} />
            ))}
          </div>
        )}

        {writable && (
          <Menu label="+" title={`New document in ${collection.name}`} align="right">
            {(close) => (
              <>
                <div className="menu__label">Start from</div>
                {shapes(null, close)}
              </>
            )}
          </Menu>
        )}

        {(writable || !collection.personal) && (
          <Menu label="⋯" title={`${collection.name} actions`} align="right">
            {(close) => (
              <>
                {writable && indexDoc && (
                  <button type="button" onClick={() => { createFolder(indexDoc, 'New folder'); setCollapsed(false); close() }}>
                    New folder
                  </button>
                )}
                {!collection.personal && (
                  <button type="button" onClick={() => { setShowingPeople(true); close() }}>
                    Share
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

      {showingPeople && (
        <PeopleDialog
          collection={collection}
          self={self}
          onClose={() => setShowingPeople(false)}
          onLeft={() => {
            setShowingPeople(false)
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
          itemMenu={(item, rename) => (
              <Menu label="⋯" title={`${item.title} actions`} align="right">
                {(close) => (
                  <>
                    <div className="menu__hint">Updated {relativeTime(item.updatedAt) || 'just now'}</div>
                    <button
                      type="button"
                      onClick={() => {
                        rename()
                        close()
                      }}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const icon = window.prompt('Icon (an emoji)', item.icon)
                        if (icon !== null && icon.trim()) {
                          updateItem(indexDoc, item.id, { icon: icon.trim() })
                        }
                        close()
                      }}
                    >
                      Change icon
                    </button>
                    <button type="button" onClick={() => { void copy(item, collection); close() }}>
                      Duplicate
                    </button>
                    {others.map((target) => (
                      <Fragment key={target.id}>
                        <button type="button" onClick={() => { void move(item, target); close() }}>
                          Move to {target.name}
                        </button>
                        <button type="button" onClick={() => { void copy(item, target); close() }}>
                          Copy to {target.name}
                        </button>
                      </Fragment>
                    ))}
                    <button type="button" className="is-danger" onClick={() => { void remove(item); close() }}>
                      Delete
                    </button>
                  </>
                )}
              </Menu>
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
