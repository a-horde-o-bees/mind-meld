import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { indexRoomFor, roomFor } from './collab/docs'
import { useDoc, useYValue } from './collab/hooks'
import { ReadOnlyProvider, useReadOnlyGuard } from './collab/read-only'
import { RecordsView } from './components/RecordsView'
import { getItem, itemsMap } from './collab/collection-index'
import { AuthScreens } from './components/AuthScreens'
import { DefunctOrigin, useOriginStatus } from './components/DefunctOrigin'
import { Sidebar } from './components/Sidebar'
import { TabBar } from './components/TabBar'
import { EmptyState } from './components/ui'
import { useSession } from './lib/auth-client'
import { canWrite, useCollections, type Collection } from './lib/collections'
import { useRoute } from './lib/router'
import { clampSidebarWidth, SIDEBAR_DEFAULT } from './lib/sidebar-width'
import { inCollections, readTabs, sameTab, withoutTab, withTab, writeTabs, type Tab } from './lib/tabs'
import type { Person, CollectionItem } from './lib/types'

export function App() {
  const originStatus = useOriginStatus()
  const { data: session, isPending } = useSession()

  // A cached copy whose origin no longer serves the app says so instead of
  // pretending. `pending` and `offline` change nothing: offline-first is a
  // feature, and the probe never delays the boot.
  if (originStatus === 'defunct') return <DefunctOrigin origin={window.location.origin} />

  if (isPending) {
    return (
      <div className="boot">
        <span className="boot__spinner" aria-hidden="true" />
        <p>Opening Mind Meld…</p>
      </div>
    )
  }

  if (!session?.user) return <AuthScreens />

  const self: Person = {
    id: session.user.id,
    name: session.user.name || session.user.email,
    email: session.user.email,
    image: session.user.image ?? null,
  }

  return <Workspace self={self} />
}

function Workspace({ self }: { self: Person }) {
  const [route, navigate] = useRoute()
  const { collections, refresh } = useCollections(self.id)
  const collection = collections?.find((candidate) => candidate.id === route.collectionId) ?? null
  const collectionId = collection?.id ?? null

  const index = useDoc(collectionId ? indexRoomFor(collectionId) : null, collectionId)
  const indexDoc = index?.doc ?? null

  const item = useYValue(
    indexDoc ? itemsMap(indexDoc) : null,
    () => (indexDoc && route.id ? getItem(indexDoc, route.id) : null),
    [indexDoc, route.id],
  )

  const room = item ? roomFor(item.type, item.id) : null
  const handle = useDoc(room, collectionId)
  const readOnly = collection !== null && !canWrite(collection)
  useReadOnlyGuard(handle?.doc ?? null, readOnly)

  const open = (target: Collection, next: CollectionItem) =>
    navigate({ collectionId: target.id, type: next.type, id: next.id })

  const [tabs, setTabs] = useState<Tab[]>(() => readTabs(localStorage, self.id))
  const active = useMemo<Tab | null>(
    () => (collectionId && route.type && route.id ? { collectionId, type: route.type, id: route.id } : null),
    [collectionId, route.type, route.id],
  )

  useEffect(() => {
    if (active) setTabs((current) => withTab(current, active))
  }, [active])

  useEffect(() => {
    if (collections) setTabs((current) => inCollections(current, collections.map((each) => each.id)))
  }, [collections])

  useEffect(() => writeTabs(localStorage, self.id, tabs), [self.id, tabs])

  const closeTab = useCallback(
    (tab: Tab) => {
      const { tabs: remaining, next } = withoutTab(tabs, tab)
      setTabs(remaining)
      if (active && sameTab(active, tab)) navigate(next ?? {})
    },
    [tabs, active, navigate],
  )

  const sidebar = useSidebarWidth()

  if (!collections) {
    return (
      <div className="boot">
        <span className="boot__spinner" aria-hidden="true" />
        <p>Loading your collections…</p>
      </div>
    )
  }

  return (
    <div className="shell" style={{ '--sidebar-width': `${sidebar.width}px` } as React.CSSProperties}>
      <Sidebar
        collections={collections}
        self={self}
        activeId={item?.id ?? null}
        onOpen={open}
        onChanged={refresh}
        onClosed={(closed) => {
          if (closed === collectionId) navigate({})
        }}
      />

      <div
        className="shell__resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the sidebar"
        aria-valuenow={sidebar.width}
        tabIndex={0}
        title="Drag to resize. Double-click to reset."
        {...sidebar.handle}
      />

      <main className="shell__main">
        <TabBar
          tabs={tabs}
          collections={collections}
          active={active}
          onSelect={(tab) => navigate(tab)}
          onClose={closeTab}
        />
        <div className="shell__content">
          <ReadOnlyProvider value={readOnly}>
            {!item || !indexDoc ? (
              <Overview />
            ) : !handle ? (
              <div className="boot">
                <span className="boot__spinner" aria-hidden="true" />
                <p>Opening document…</p>
              </div>
            ) : (
              <RecordsView collectionId={collectionId!} item={item} handle={handle} indexDoc={indexDoc} self={self} />
            )}
          </ReadOnlyProvider>
        </div>
      </main>
    </div>
  )
}

const SIDEBAR_WIDTH_KEY = 'mind-meld:sidebar-width'

function useSidebarWidth() {
  const [width, setWidth] = useState(() =>
    clampSidebarWidth(Number(localStorage.getItem(SIDEBAR_WIDTH_KEY) ?? SIDEBAR_DEFAULT), window.innerWidth),
  )

  const set = useCallback((next: number) => {
    const clamped = clampSidebarWidth(next, window.innerWidth)
    setWidth(clamped)
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clamped))
  }, [])

  return {
    width,
    handle: {
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => event.currentTarget.setPointerCapture(event.pointerId),
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) set(event.clientX)
      },
      onDoubleClick: () => set(SIDEBAR_DEFAULT),
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'ArrowLeft') set(width - 16)
        if (event.key === 'ArrowRight') set(width + 16)
      },
    },
  }
}

function Overview() {
  const tips = [
    ['🗂️ Documents', 'Start from a task list, a list, a table or notes, then add, rename and reorder fields to make it yours.'],
    ['↻ Schedules', 'A schedule field repeats on a pattern. Tick an occurrence off and the next one appears under Upcoming.'],
    ['🔗 Links', 'Relate records to each other, or paste another document’s address to link to it.'],
  ]

  return (
    <div className="overview">
      <EmptyState
        title="Pick something from the sidebar"
        hint="Or press + beside a collection to create a document."
      />
      <ul className="overview__tips">
        {tips.map(([title, body]) => (
          <li key={title}>
            <strong>{title}</strong>
            <span>{body}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
