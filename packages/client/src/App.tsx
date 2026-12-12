import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { AuthScreens } from './components/AuthScreens'
import { DefunctOrigin, useOriginStatus } from './components/DefunctOrigin'
import { Settings } from './components/Settings'
import { Sidebar } from './components/Sidebar'
import { Workbench } from './components/Workbench'
import { applyKeptAppearance, readAppearance } from './lib/appearance'
import { useSession } from './lib/auth-client'
import { useCollections, type Collection } from './lib/collections'
import { phonePane, usePhone } from './lib/phone'
import { useRoute } from './lib/router'
import { clampSidebarWidth, SIDEBAR_DEFAULT } from './lib/sidebar-width'
import type { Tab } from './lib/workbench'
import type { Person, CollectionItem } from '@mind-meld/document/lib/types'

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
  useEffect(() => {
    applyKeptAppearance()
    // Offline, what this device last knew stands.
    readAppearance().catch(() => {})
  }, [self.id])
  const { collections, invitations, refresh } = useCollections(self.id)
  const collection = collections?.find((candidate) => candidate.id === route.collectionId) ?? null
  const collectionId = collection?.id ?? null

  const open = (target: Collection, next: CollectionItem) =>
    navigate({ collectionId: target.id, type: next.type, id: next.id })

  const active = useMemo<Tab | null>(
    () => (collectionId && route.type && route.id ? { collectionId, type: route.type, id: route.id } : null),
    [collectionId, route.type, route.id],
  )

  const inSettings = route.page === 'settings'
  // Where Done in settings goes back to.
  const lastTab = useRef<Tab | null>(null)
  if (active) lastTab.current = active

  const sidebar = useSidebarWidth()
  const phone = usePhone() ? phonePane(route) : null

  if (!collections) {
    return (
      <div className="boot">
        <span className="boot__spinner" aria-hidden="true" />
        <p>Loading your collections…</p>
      </div>
    )
  }

  return (
    <div className={phone ? `shell shell--phone shell--${phone}` : 'shell'} style={{ '--sidebar-width': `${sidebar.width}px` } as React.CSSProperties}>
      <Sidebar
        collections={collections}
        invitations={invitations}
        self={self}
        activeId={active?.id ?? null}
        onOpen={open}
        onChanged={refresh}
        onClosed={(closed) => {
          if (closed === collectionId) navigate({})
        }}
        onSettings={() => navigate({ page: 'settings' })}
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
        <Workbench
          self={self}
          collections={collections}
          active={active}
          phone={phone}
          onBack={() => navigate({})}
          onActive={(tab) => {
            lastTab.current = tab
            // The workbench stays mounted under settings, and must not take the address back.
            // The tab already at the address may have a record open, which the tab does not carry.
            const here = tab !== null && tab.collectionId === route.collectionId && tab.id === route.id
            if (!inSettings && !here) navigate(tab ?? {})
          }}
        />
        {inSettings && <Settings self={self} onClose={() => navigate(lastTab.current ?? {})} />}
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
