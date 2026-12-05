import {
  DockviewReact,
  themeLight,
  type DockviewApi,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from 'dockview-react'
import 'dockview-react/dist/styles/dockview.css'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { getItem, itemsMap, updateItem } from '../collab/collection-index'
import { indexRoomFor, roomFor } from '../collab/docs'
import { useDoc, useYValue } from '../collab/hooks'
import { ReadOnlyProvider, useReadOnlyGuard } from '../collab/read-only'
import { canWrite, type Collection } from '../lib/collections'
import type { Person } from '../lib/types'
import { panelId, settleTabGroups, tabOf, type Tab } from '../lib/workbench'
import { Overview } from './Overview'
import { RecordsView } from './RecordsView'
import { RenameInput } from './ui'

const Workspace = createContext<{ collections: Collection[]; self: Person }>({
  collections: [],
  self: { id: '', name: '', email: '', image: null },
})

const layoutKey = (userId: string) => `mind-meld:layout:${userId}`

/**
 * The open documents: tabs that drag to reorder, tab groups labelled with
 * their collection that drag as one, and panes split by dragging a tab to an
 * edge. dockview owns the arrangement; the address bar follows the active tab.
 */
export function Workbench({
  self,
  collections,
  active,
  onActive,
}: {
  self: Person
  collections: Collection[]
  active: Tab | null
  onActive: (tab: Tab | null) => void
}) {
  const [api, setApi] = useState<DockviewApi | null>(null)
  const latest = useRef({ collections, onActive, active })
  latest.current = { collections, onActive, active }

  useEffect(() => {
    if (!api) return
    const nameOf = (id: string) => latest.current.collections.find((each) => each.id === id)?.name ?? null
    const palette = api.tabGroupColors.map((entry) => entry.id)
    let settling = false
    let queued = false
    const settle = () => {
      if (queued) return
      queued = true
      queueMicrotask(() => {
        queued = false
        if (settling) return
        settling = true
        try {
          settleTabGroups(api, nameOf, palette)
        } finally {
          settling = false
        }
        localStorage.setItem(layoutKey(self.id), JSON.stringify(api.toJSON()))
      })
    }
    const subscriptions = [
      api.onDidLayoutChange(settle),
      api.onDidAddPanelToTabGroup(settle),
      api.onDidRemovePanelFromTabGroup(settle),
      api.onDidActivePanelChange((event) => {
        const tab = tabOf(event.panel?.params)
        // An empty workbench is reported once the last tab closes, not while panes are rearranged.
        if (tab || api.totalPanels === 0) latest.current.onActive(tab)
      }),
    ]
    settle()
    return () => subscriptions.forEach((subscription) => subscription.dispose())
  }, [api, self.id])

  // The address names a document: show its tab, opening one beside the active tab if there is none.
  useEffect(() => {
    if (!api || !active) return
    const existing = api.getPanel(panelId(active))
    if (existing) {
      if (!existing.api.isActive) existing.api.setActive()
      return
    }
    api.addPanel({
      id: panelId(active),
      component: 'doc',
      tabComponent: 'doc',
      params: active,
      ...(api.activeGroup ? { position: { referenceGroup: api.activeGroup } } : {}),
    })
  }, [api, active])

  // A collection this account has left takes its tabs with it; a renamed one renames its label.
  useEffect(() => {
    if (!api) return
    for (const panel of [...api.panels]) {
      const tab = tabOf(panel.params)
      if (!tab || !collections.some((each) => each.id === tab.collectionId)) panel.api.close()
    }
    settleTabGroups(
      api,
      (id) => collections.find((each) => each.id === id)?.name ?? null,
      api.tabGroupColors.map((entry) => entry.id),
    )
  }, [api, collections])

  return (
    <Workspace.Provider value={{ collections, self }}>
      <DockviewReact
        className="workbench"
        theme={themeLight}
        components={{ doc: DocPane }}
        tabComponents={{ doc: DocTab }}
        watermarkComponent={Overview}
        getTabGroupChipContextMenuItems={() => []}
        onReady={(event) => {
          restore(event.api, self.id)
          const shown = tabOf(event.api.activePanel?.params)
          if (!latest.current.active && shown) latest.current.onActive(shown)
          setApi(event.api)
        }}
      />
    </Workspace.Provider>
  )
}

/** Bring back the last arrangement on this device. One that no longer loads is dropped, not repaired. */
function restore(api: DockviewApi, userId: string): void {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(layoutKey(userId)) ?? 'null')
    if (saved) api.fromJSON(saved as Parameters<DockviewApi['fromJSON']>[0])
  } catch {
    api.clear()
  }
}

function useItem(tab: Tab) {
  const { collections } = useContext(Workspace)
  const collection = collections.find((each) => each.id === tab.collectionId) ?? null
  const index = useDoc(collection ? indexRoomFor(tab.collectionId) : null, collection ? tab.collectionId : null)
  const indexDoc = index?.doc ?? null
  const item = useYValue(
    indexDoc ? itemsMap(indexDoc) : null,
    () => (indexDoc ? getItem(indexDoc, tab.id) : null),
    [indexDoc, tab.id],
  )
  return { collection, index, indexDoc, item }
}

function DocPane({ params }: IDockviewPanelProps<Tab>) {
  const { self } = useContext(Workspace)
  const { collection, indexDoc, item } = useItem(params)
  const handle = useDoc(item ? roomFor(item.type, item.id) : null, collection?.id ?? null)
  const readOnly = collection !== null && !canWrite(collection)
  useReadOnlyGuard(handle?.doc ?? null, readOnly)

  if (!collection || !item || !indexDoc || !handle) {
    return (
      <div className="boot">
        <span className="boot__spinner" aria-hidden="true" />
        <p>Opening document…</p>
      </div>
    )
  }
  return (
    <ReadOnlyProvider value={readOnly}>
      <RecordsView collectionId={collection.id} item={item} handle={handle} indexDoc={indexDoc} self={self} />
    </ReadOnlyProvider>
  )
}

function DocTab({ api, params }: IDockviewPanelHeaderProps<Tab>) {
  const { collection, index, indexDoc, item } = useItem(params)
  const [renaming, setRenaming] = useState(false)
  const writable = collection !== null && canWrite(collection)
  const title = item?.title || 'Untitled'

  // A tab whose document was deleted closes itself, but only once the server
  // has answered: before that, a document missing from the local cache may
  // simply not have arrived on this device yet.
  const [synced, setSynced] = useState(false)
  useEffect(() => {
    setSynced(false)
    if (!index) return
    let current = true
    void index.whenSynced.then(() => {
      if (current) setSynced(true)
    })
    return () => {
      current = false
    }
  }, [index])
  useEffect(() => {
    if (synced && !item) api.close()
  }, [synced, item, api])

  // dockview shows the title while the tab is dragged.
  useEffect(() => {
    if (item) api.setTitle(title)
  }, [api, item, title])

  if (renaming && indexDoc && item) {
    return (
      <div className="doc-tab">
        <RenameInput
          value={item.title}
          label="Document name"
          onDone={(next) => {
            setRenaming(false)
            if (next !== null) updateItem(indexDoc, item.id, { title: next })
          }}
        />
      </div>
    )
  }

  return (
    <div
      className="doc-tab"
      title={writable ? `${title}. Double-click to rename.` : title}
      onDoubleClick={() => writable && item && setRenaming(true)}
      onAuxClick={(event) => {
        if (event.button === 1) api.close()
      }}
    >
      <span aria-hidden="true">{item?.icon ?? '…'}</span>
      <span className="doc-tab__title">{item ? title : 'Loading…'}</span>
      <button
        type="button"
        className="doc-tab__close"
        aria-label={`Close ${title}`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          api.close()
        }}
      >
        ×
      </button>
    </div>
  )
}

