import {
  DockviewReact,
  themeLight,
  type DockviewApi,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from 'dockview-react'
import 'dockview-react/dist/styles/dockview.css'
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useContents, useContentsValue } from '../collab/contents'
import { listRoomFor, roomFor } from '../collab/docs'
import { useDoc } from '../collab/hooks'
import { RoomProvider } from '../collab/fullness'
import { ReadOnlyProvider, useReadOnlyGuard } from '../collab/read-only'
import { canWrite, type Collection } from '../lib/collections'
import { useHistoryOpen } from '../lib/history-open'
import type { PhonePane } from '../lib/phone'
import { captureThumbnail, pruneThumbnails, useThumbnail } from '../lib/thumbnails'
import type { Person } from '@mind-meld/core/lib/types'
import { arrangementOf, byCollection, panelId, settleTabGroups, tabOf, type Tab } from '../lib/workbench'
import { DocumentMenu, reporting } from './DocumentMenu'
import { Overview } from './Overview'
import { HistoryView } from './HistoryView'
import { RecordsView } from './RecordsView'
import type { CollectionCustomBlocksSource } from './CustomBlocks'
import { RenameInput } from './ui'
import { shownTitle, ShownIcon } from './UnsettledNames'

const Collections = createContext<{ collections: Collection[]; selfId: string; selfName: string }>({ collections: [], selfId: '', selfName: '' })

/** A marker inside each rendered document, by panel id. Its parent is the pane a thumbnail is taken of. */
const paneMarkers = new Map<string, HTMLElement>()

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
  phone,
  onBack,
}: {
  self: Person
  collections: Collection[]
  active: Tab | null
  onActive: (tab: Tab | null) => void
  /** Which pane a phone is showing, or null on a screen wide enough for tabs and splits. */
  phone: PhonePane | null
  onBack: () => void
}) {
  const [api, setApi] = useState<DockviewApi | null>(null)
  const [tabs, setTabs] = useState<Tab[]>([])
  const latest = useRef({ collections, onActive, active, phone })
  latest.current = { collections, onActive, active, phone }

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
        localStorage.setItem(layoutKey(self.id), JSON.stringify(arrangementOf(api.toJSON())))
      })
    }
    const list = () => {
      const next = api.panels.flatMap((panel) => tabOf(panel.params) ?? [])
      pruneThumbnails(localStorage, self.id, next.map(panelId))
      setTabs((before) => (before.map(panelId).join() === next.map(panelId).join() ? before : next))
    }
    list()
    const subscriptions = [
      api.onDidLayoutChange(settle),
      api.onDidLayoutChange(list),
      api.onDidAddPanelToTabGroup(settle),
      api.onDidRemovePanelFromTabGroup(settle),
      api.onDidActivePanelChange((event) => {
        const tab = tabOf(event.panel?.params)
        // dockview picks an active tab as it restores and rearranges; that must not pull a phone off the tree.
        if (tab && latest.current.phone === 'tree') return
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
      component: 'document',
      tabComponent: 'document',
      params: active,
      ...(api.activeGroup ? { position: { referenceGroup: api.activeGroup } } : {}),
    })
  }, [api, active])

  // A phone has no room for panes side by side: the active document's pane fills
  // the workbench, and the arrangement underneath comes back on a wider screen.
  const isPhone = phone !== null
  useEffect(() => {
    if (!api) return
    if (!isPhone) {
      if (api.hasMaximizedGroup()) api.exitMaximizedGroup()
      return
    }
    const fill = () => {
      if (api.activePanel) api.maximizeGroup(api.activePanel)
    }
    fill()
    const subscription = api.onDidActivePanelChange(fill)
    return () => subscription.dispose()
  }, [api, isPhone])

  // A thumbnail of the document on screen, for the open-documents view. Discarded if the screen moved on meanwhile.
  const snap = async () => {
    const { active: tab, phone: pane } = latest.current
    const element = tab && pane === 'file' ? paneMarkers.get(panelId(tab))?.parentElement : null
    if (!tab || !element) return
    await captureThumbnail(element, self.id, panelId(tab), () => {
      const now = latest.current
      return now.phone === 'file' && now.active !== null && panelId(now.active) === panelId(tab)
    })
  }
  const snapNow = useRef(snap)
  snapNow.current = snap
  const activeId = active ? panelId(active) : null
  // Leaving by the system back gesture gives no chance to take one, so one is taken once a document has settled.
  useEffect(() => {
    if (phone !== 'file' || !activeId) return
    const timer = setTimeout(() => void snapNow.current(), 1200)
    return () => clearTimeout(timer)
  }, [phone, activeId])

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
    <Collections.Provider value={{ collections, selfId: self.id, selfName: self.name }}>
      {phone && (
        <PhoneBar
          pane={phone}
          tabs={tabs}
          active={active}
          userId={self.id}
          onSnap={snap}
          onBack={onBack}
          onShow={(tab) => {
            api?.getPanel(panelId(tab))?.api.setActive()
            onActive(tab)
          }}
          onClose={(tab) => api?.getPanel(panelId(tab))?.api.close()}
        />
      )}
      <DockviewReact
        className={phone ? `workbench workbench--phone workbench--${phone}` : 'workbench'}
        theme={themeLight}
        components={{ document: DocPane }}
        tabComponents={{ document: DocTab }}
        watermarkComponent={Overview}
        getTabGroupChipContextMenuItems={() => []}
        onReady={(event) => {
          restore(event.api, self.id)
          const shown = tabOf(event.api.activePanel?.params)
          if (!latest.current.active && shown && !latest.current.phone) latest.current.onActive(shown)
          setApi(event.api)
        }}
      />
    </Collections.Provider>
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

function useListed(tab: Tab) {
  const { collections, selfId, selfName } = useContext(Collections)
  const collection = collections.find((each) => each.id === tab.collectionId) ?? null
  const listHandle = useDoc(collection ? listRoomFor(tab.collectionId) : null, collection ? tab.collectionId : null)
  const listDoc = listHandle?.doc ?? null
  const contents = useContents(listDoc, { id: tab.collectionId, role: collection?.role, writer: selfId })
  const listed = useContentsValue(contents, (read) => read.document(tab.id), null, [tab.id])
  const rename = (title: string) => void reporting(async () => { await contents?.change([{ op: 'change_document', document: tab.id, title }]) })
  return { collection, collections, selfId, selfName, listHandle, listDoc, listed, rename }
}

/** The open document's ⋯ menu, for someone who can change it. */
function TabMenu({ tab, onRename }: { tab: Tab; onRename: () => void }) {
  const { collection, collections, selfId, listDoc, listed } = useListed(tab)
  if (!collection || !listDoc || !listed || !canWrite(collection)) return null
  return (
    // The menu's list is drawn outside the tab but its events still pass through here on their way up.
    <span
      className="doc-tab__menu"
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onAuxClick={(event) => event.stopPropagation()}
    >
      <DocumentMenu
        listed={listed}
        collection={collection}
        collections={collections}
        listDoc={listDoc}
        selfId={selfId}
        onRename={onRename}
        floating
      />
    </span>
  )
}

/**
 * What a phone shows in place of the tab strip: the way back to the tree, the
 * open document's name, and a count of open documents that opens a list of them.
 */
function PhoneBar({
  pane,
  tabs,
  active,
  userId,
  onSnap,
  onBack,
  onShow,
  onClose,
}: {
  pane: PhonePane
  tabs: Tab[]
  active: Tab | null
  userId: string
  onSnap: () => Promise<void>
  onBack: () => void
  onShow: (tab: Tab) => void
  onClose: (tab: Tab) => void
}) {
  const [listing, setListing] = useState(false)
  const count = tabs.length
  useEffect(() => {
    if (count === 0) setListing(false)
  }, [count])
  useEffect(() => {
    if (!listing) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setListing(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [listing])

  if (pane === 'tree' && count === 0) return null
  const label = count === 1 ? '1 open document' : `${count} open documents`

  return (
    <div className={`phone-bar phone-bar--${pane}`}>
      {pane === 'file' && (
        <>
          <button
            type="button"
            className="phone-bar__back"
            aria-label="Back to all documents"
            onClick={() => {
              // The thumbnail is of this screen, so it is taken before leaving, but never holds the way back up for long.
              void Promise.race([onSnap(), new Promise((resolve) => setTimeout(resolve, 250))]).then(onBack)
            }}
          >
            <span aria-hidden="true">‹</span> All
          </button>
          <span className="phone-bar__title">{active && <PhoneTitle key={panelId(active)} tab={active} />}</span>
        </>
      )}
      {count > 0 && (
        <button
          type="button"
          className="phone-bar__open"
          onClick={() => {
            void onSnap()
            setListing(true)
          }}
          aria-haspopup="dialog"
          aria-label={`${label}. Show them.`}
        >
          <span className="phone-bar__count" aria-hidden="true">
            {count}
          </span>
        </button>
      )}
      {listing && (
        <div className="phone-sheet" onClick={() => setListing(false)}>
          <div
            className="phone-sheet__panel"
            role="dialog"
            aria-modal="true"
            aria-label="Open documents"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="phone-sheet__header">
              <strong>Open documents</strong>
              <button type="button" className="button button--ghost" onClick={() => setListing(false)}>
                Done
              </button>
            </header>
            <div className="phone-sheet__groups">
              {byCollection(tabs).map((group) => (
                <section key={group.collectionId}>
                  <h2 className="phone-sheet__collection">
                    <CollectionName id={group.collectionId} />
                  </h2>
                  <ul className="phone-sheet__grid">
                    {group.tabs.map((tab) => (
                      <li
                        key={panelId(tab)}
                        className={active && panelId(active) === panelId(tab) ? 'tab-card is-active' : 'tab-card'}
                      >
                        <button
                          type="button"
                          className="tab-card__show"
                          onClick={() => {
                            setListing(false)
                            onShow(tab)
                          }}
                        >
                          <span className="tab-card__title">
                            <TabName tab={tab} />
                          </span>
                          <Thumbnail userId={userId} tab={tab} />
                        </button>
                        <button
                          type="button"
                          className="tab-card__close"
                          aria-label="Close this document"
                          onClick={() => onClose(tab)}
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** The open document's name on a phone, with its menu, turning into a field while it is renamed. */
function PhoneTitle({ tab }: { tab: Tab }) {
  const { listDoc, listed, rename } = useListed(tab)
  const [renaming, setRenaming] = useState(false)
  if (renaming && listDoc && listed) {
    return (
      <RenameInput
        value={listed.title ?? ''}
        label="Document name"
        onDone={(next) => {
          setRenaming(false)
          if (next !== null) rename(next)
        }}
      />
    )
  }
  return (
    <>
      <TabName tab={tab} />
      <TabMenu tab={tab} onRename={() => setRenaming(true)} />
    </>
  )
}

function TabName({ tab }: { tab: Tab }) {
  const { listed } = useListed(tab)
  return (
    <>
      {listed ? <ShownIcon thing={listed} /> : <span aria-hidden="true">…</span>}
      <span className="phone-bar__name">{listed ? shownTitle(listed) : 'Loading…'}</span>
    </>
  )
}

function CollectionName({ id }: { id: string }) {
  const { collections } = useContext(Collections)
  return <>{collections.find((each) => each.id === id)?.name ?? ''}</>
}

/** The document as it was last seen on this device, or its icon if it has not been seen here. */
function Thumbnail({ userId, tab }: { userId: string; tab: Tab }) {
  const image = useThumbnail(userId, panelId(tab))
  const { listed } = useListed(tab)
  return image ? (
    <img className="tab-card__picture" src={image} alt="" />
  ) : (
    <span className="tab-card__picture tab-card__picture--none" aria-hidden="true">
      {listed ? (listed.icon ?? '⚠') : '…'}
    </span>
  )
}

function DocPane({ params }: IDockviewPanelProps<Tab>) {
  const { collection, collections, selfId, listDoc, listed } = useListed(params)
  const handle = useDoc(listed ? roomFor(listed.type, listed.id) : null, collection?.id ?? null)
  const readOnly = collection !== null && !canWrite(collection)
  // A block is saved for everyone to the document's collection, and for this person alone to their own.
  const own = collections.find((each) => each.personal && each.id !== collection?.id) ?? null
  const ownList = useDoc(own ? listRoomFor(own.id) : null, own?.id ?? null)?.doc ?? null
  const customBlockSources = useMemo(
    (): CollectionCustomBlocksSource[] => [
      ...(collection && listDoc ? [{ collection: collection.id, label: collection.personal ? 'Private' : collection.name, list: listDoc, room: listRoomFor(collection.id), canSave: canWrite(collection), me: selfId }] : []),
      ...(own && ownList ? [{ collection: own.id, label: 'Private', list: ownList, room: listRoomFor(own.id), canSave: true, me: selfId }] : []),
    ],
    [collection, listDoc, own, ownList, selfId],
  )
  useReadOnlyGuard(handle?.doc ?? null, readOnly)
  const history = useHistoryOpen(listed?.id ?? null)

  if (!collection || !listed || !listDoc || !handle) {
    return (
      <div className="boot">
        <span className="boot__spinner" aria-hidden="true" />
        <p>Opening document…</p>
      </div>
    )
  }
  const id = panelId(params)
  return (
    <ReadOnlyProvider value={readOnly}>
      <RoomProvider value={readOnly ? null : handle.fullness}>
        <span
          hidden
          ref={(marker) => {
            if (marker) paneMarkers.set(id, marker)
            else paneMarkers.delete(id)
          }}
        />
        {history ? <HistoryView collectionId={collection.id} listed={listed} live={handle} canRestore={!readOnly} /> : <RecordsView collectionId={collection.id} collectionName={collection.name} listed={listed} handle={handle} listDoc={listDoc} customBlockSources={customBlockSources} />}
      </RoomProvider>
    </ReadOnlyProvider>
  )
}

function DocTab({ api, params }: IDockviewPanelHeaderProps<Tab>) {
  const { collection, listHandle, listDoc, listed, rename } = useListed(params)
  const [renaming, setRenaming] = useState(false)
  const writable = collection !== null && canWrite(collection)
  const title = listed ? shownTitle(listed) : 'Untitled'
  const history = useHistoryOpen(listed?.id ?? null)

  // A tab whose document was deleted closes itself, but only once the server
  // has answered: before that, a document missing from the local cache may
  // simply not have arrived on this device yet.
  const [synced, setSynced] = useState(false)
  useEffect(() => {
    setSynced(false)
    if (!listHandle) return
    let current = true
    void listHandle.whenSynced.then(() => {
      if (current) setSynced(true)
    })
    return () => {
      current = false
    }
  }, [listHandle])
  useEffect(() => {
    if (synced && !listed) api.close()
  }, [synced, listed, api])

  // dockview shows the title while the tab is dragged.
  useEffect(() => {
    if (listed) api.setTitle(title)
  }, [api, listed, title])

  if (renaming && listDoc && listed) {
    return (
      <div className="doc-tab">
        <RenameInput
          value={listed.title ?? ''}
          label="Document name"
          onDone={(next) => {
            setRenaming(false)
            if (next !== null) rename(next)
          }}
        />
      </div>
    )
  }

  return (
    <div
      className="doc-tab"
      title={writable ? `${title}. Double-click to rename.` : title}
      onDoubleClick={() => writable && listed && setRenaming(true)}
      onAuxClick={(event) => {
        if (event.button === 1) api.close()
      }}
    >
      {listed ? <ShownIcon thing={listed} /> : <span aria-hidden="true">…</span>}
      <span className="doc-tab__title">{listed ? title : 'Loading…'}</span>
      {history && <span className="doc-tab__history">History</span>}
      <TabMenu tab={params} onRename={() => setRenaming(true)} />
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

