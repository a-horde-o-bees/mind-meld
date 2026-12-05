import { Fragment, useMemo, useState } from 'react'
import {
  createItem,
  deleteItem,
  itemsMap,
  listItems,
  moveItem,
  TYPE_LABELS,
  updateItem,
} from '../collab/collection-index'
import { forgetDoc, indexRoomFor, roomFor } from '../collab/docs'
import { useDoc, useYValue } from '../collab/hooks'
import { copyDocument, moveDocument } from '../collab/transfer'
import { usePresence } from '../collab/presence'
import { useReadOnlyGuard } from '../collab/read-only'
import { signOutEverywhere, signOut } from '../lib/auth-client'
import {
  canWrite,
  createCollection,
  deleteCollection,
  renameCollection,
  type Collection,
} from '../lib/collections'
import { relativeTime } from '../lib/format'
import { matchesText, parseQuery } from '../lib/query'
import type { CollectionItem, Person } from '../lib/types'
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
        {collections.map((collection) => (
          <CollectionSection
            key={collection.id}
            collection={collection}
            others={collections.filter((other) => other.id !== collection.id && canWrite(other))}
            self={self}
            search={search}
            activeId={activeId}
            onOpen={onOpen}
            onChanged={onChanged}
            onClosed={onClosed}
          />
        ))}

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
            </>
          )}
        </Menu>
      </footer>
    </nav>
  )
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
}) {
  const handle = useDoc(indexRoomFor(collection.id), collection.id)
  const indexDoc = handle?.doc ?? null
  const items = useYValue(indexDoc ? itemsMap(indexDoc) : null, () => (indexDoc ? listItems(indexDoc) : []), [
    indexDoc,
  ])
  const presence = usePresence(handle, self)
  const [dragging, setDragging] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [showingPeople, setShowingPeople] = useState(false)
  /** What is being renamed in place: a document's id, or the collection itself. */
  const [renaming, setRenaming] = useState<string | 'collection' | null>(null)

  const writable = canWrite(collection)
  useReadOnlyGuard(indexDoc, !writable)
  const manageable = collection.role === 'owner' && !collection.personal

  const visible = useMemo(() => {
    const query = parseQuery(search)
    return items.filter((item) => matchesText(query, `${item.title} ${TYPE_LABELS[item.type]}`))
  }, [items, search])

  const create = () => {
    if (!indexDoc) return
    onOpen(collection, createItem(indexDoc, 'doc', 'New document', self.id))
  }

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
    <section>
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
          <button
            type="button"
            className="menu__trigger"
            title={`New document in ${collection.name}`}
            aria-label={`New document in ${collection.name}`}
            onClick={create}
          >
            +
          </button>
        )}

        {!collection.personal && (
          <Menu label="⋯" title={`${collection.name} actions`} align="right">
            {(close) => (
              <>
                <button type="button" onClick={() => { setShowingPeople(true); close() }}>
                  Share
                </button>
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

      {!collapsed &&
        visible.map((item) => (
          <div
            key={item.id}
            className={`sidebar__item ${item.id === activeId ? 'is-active' : ''}`}
            draggable={writable}
            onDragStart={(event) => {
              event.dataTransfer.setData('text/plain', item.id)
              setDragging(item.id)
            }}
            onDragEnd={() => setDragging(null)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault()
              if (!indexDoc || !dragging || dragging === item.id) return
              const target = items.findIndex((candidate) => candidate.id === item.id)
              moveItem(indexDoc, dragging, target)
              setDragging(null)
            }}
          >
            {renaming === item.id && indexDoc ? (
              <RenameInput
                value={item.title}
                label="Document name"
                onDone={(title) => {
                  setRenaming(null)
                  if (title !== null) updateItem(indexDoc, item.id, { title })
                }}
              />
            ) : (
              <button
                type="button"
                className="sidebar__open"
                title={writable ? 'Double-click to rename' : undefined}
                onClick={() => onOpen(collection, item)}
                onDoubleClick={() => {
                  if (writable) setRenaming(item.id)
                }}
              >
                <span aria-hidden="true">{item.icon}</span>
                <span className="sidebar__item-title">{item.title || 'Untitled'}</span>
              </button>
            )}
            {writable && indexDoc && (
              <Menu label="⋯" title={`${item.title} actions`} align="right">
                {(close) => (
                  <>
                    <div className="menu__hint">Updated {relativeTime(item.updatedAt) || 'just now'}</div>
                    <button
                      type="button"
                      onClick={() => {
                        setRenaming(item.id)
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
          </div>
        ))}

      {!collapsed && visible.length === 0 && (
        <p className="sidebar__empty">{items.length === 0 ? 'Nothing here yet' : 'No matches'}</p>
      )}
    </section>
  )
}
