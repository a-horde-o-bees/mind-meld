import { useEffect, useState } from 'react'
import { getItem, itemsMap } from '../collab/collection-index'
import { indexRoomFor } from '../collab/docs'
import { useDoc, useYValue } from '../collab/hooks'
import type { Collection } from '../lib/collections'
import { groupTabs, sameTab, type Tab, type TabGroup } from '../lib/tabs'

interface Props {
  tabs: Tab[]
  collections: Collection[]
  active: Tab | null
  onSelect: (tab: Tab) => void
  onClose: (tab: Tab) => void
}

export function TabBar({ tabs, collections, active, onSelect, onClose }: Props) {
  if (tabs.length === 0) return null

  return (
    <div className="tabs" role="tablist" aria-label="Open documents">
      {groupTabs(tabs).map((group) => {
        const collection = collections.find((candidate) => candidate.id === group.collectionId)
        return collection ? (
          <Group
            key={group.collectionId}
            group={group}
            collection={collection}
            active={active}
            onSelect={onSelect}
            onClose={onClose}
          />
        ) : null
      })}
    </div>
  )
}

function Group({
  group,
  collection,
  active,
  onSelect,
  onClose,
}: Omit<Props, 'tabs' | 'collections'> & { group: TabGroup; collection: Collection }) {
  const handle = useDoc(indexRoomFor(collection.id), collection.id)
  const indexDoc = handle?.doc ?? null
  const [synced, setSynced] = useState(false)

  useEffect(() => {
    setSynced(false)
    if (!handle) return
    let current = true
    void handle.whenSynced.then(() => {
      if (current) setSynced(true)
    })
    return () => {
      current = false
    }
  }, [handle])

  const items = useYValue(
    indexDoc ? itemsMap(indexDoc) : null,
    () => group.tabs.map((tab) => (indexDoc ? getItem(indexDoc, tab.id) : null)),
    [indexDoc, group.tabs],
  )

  // A tab whose document was deleted closes itself, but only once the server
  // has answered: before that, a document missing from the local cache may
  // simply not have arrived on this device yet.
  useEffect(() => {
    if (!synced) return
    group.tabs.forEach((tab, position) => {
      if (!items[position]) onClose(tab)
    })
  }, [synced, items, group.tabs, onClose])

  return (
    <div className="tabs__group">
      <span className="tabs__label" title={collection.name}>
        {collection.name}
      </span>
      <div className="tabs__row">
        {group.tabs.map((tab, position) => {
          const item = items[position]
          const selected = active !== null && sameTab(active, tab)
          const title = item?.title || 'Untitled'
          return (
            <div key={tab.id} className={`tabs__tab ${selected ? 'is-active' : ''}`}>
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                className="tabs__open"
                title={title}
                onClick={() => onSelect(tab)}
                onAuxClick={(event) => {
                  if (event.button === 1) onClose(tab)
                }}
              >
                <span aria-hidden="true">{item?.icon ?? '…'}</span>
                <span className="tabs__title">{item ? title : 'Loading…'}</span>
              </button>
              <button
                type="button"
                className="tabs__close"
                aria-label={`Close ${title}`}
                onClick={() => onClose(tab)}
              >
                ×
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
