import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { AuthScreens } from './components/AuthScreens'
import { ChooseName } from './components/ChooseName'
import { CollectionHistory } from './components/CollectionHistory'
import { DefunctOrigin, useOriginStatus } from './components/DefunctOrigin'
import { FreeStorage } from './components/FreeStorage'
import { RefusalNotice } from './components/RefusalNotice'
import { Settings } from './components/Settings'
import { Sidebar } from './components/Sidebar'
import { Workbench } from './components/Workbench'
import { needsName } from './lib/account'
import { applyKeptAppearance, readAppearance } from './lib/appearance'
import { useSession } from './lib/auth-client'
import { canWrite, useCollections, type Collection } from './lib/collections'
import { phonePane, usePhone } from './lib/phone'
import { buildHash, useRoute } from './lib/router'
import { clampSidebarWidth, SIDEBAR_DEFAULT } from './lib/sidebar-width'
import type { Tab } from './lib/workbench'
import type { Person } from '@mind-meld/core/lib/types'
import type { ReadDocument } from '@mind-meld/core/collab/collection-channel'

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
  if (needsName(session.user)) return <ChooseName email={session.user.email} />

  const self: Person = {
    id: session.user.id,
    name: session.user.name,
    email: session.user.email,
    image: session.user.image ?? null,
  }

  return <SignedIn self={self} />
}

function SignedIn({ self }: { self: Person }) {
  const [route, navigate] = useRoute()
  useEffect(() => {
    applyKeptAppearance()
    // Offline, what this device last knew stands.
    readAppearance().catch(() => {})
  }, [self.id])
  const { collections, invites, refresh } = useCollections(self.id)
  const collection = collections?.find((candidate) => candidate.id === route.collectionId) ?? null
  const collectionId = collection?.id ?? null

  const open = (target: Collection, next: ReadDocument) =>
    navigate({ collectionId: target.id, type: next.type, id: next.id })

  const active = useMemo<Tab | null>(
    () => (collectionId && route.type && route.id ? { collectionId, type: route.type, id: route.id } : null),
    [collectionId, route.type, route.id],
  )

  const inSettings = route.page === 'settings'
  // Settings, the storage page and a collection's history stand over the workbench, which must not take the address back meanwhile.
  const onPage = route.page !== undefined
  // Where Done in settings goes back to.
  const lastTab = useRef<Tab | null>(null)
  if (active) lastTab.current = active
  // Where Done on the storage page goes back to: settings when it was opened from there.
  const beforeStorage = useRef<string | null>(null)
  const previousHash = useRef(location.hash)
  useEffect(() => {
    if (route.page === 'storage' && !previousHash.current.startsWith('#/storage/')) beforeStorage.current = previousHash.current
    previousHash.current = location.hash
  }, [route])
  const freeing = route.page === 'storage' ? collections?.find((candidate) => candidate.id === route.collectionId) ?? null : null
  const reviewing = route.page === 'history' ? collections?.find((candidate) => candidate.id === route.collectionId) ?? null : null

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
        invites={invites}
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
            if (!onPage && !here) navigate(tab ?? {})
          }}
        />
        {inSettings && <Settings self={self} collections={collections} onClose={() => navigate(lastTab.current ?? {})} />}
        {route.page === 'history' &&
          (reviewing ? (
            <CollectionHistory key={reviewing.id} collection={reviewing} onClose={() => navigate(lastTab.current ?? {})} />
          ) : (
            <section className="settings" aria-label="History">
              <div className="settings__page">
                <p className="detail__hint">This account is not a member of that collection.</p>
                <div>
                  <button type="button" className="button" onClick={() => navigate(lastTab.current ?? {})}>
                    Done
                  </button>
                </div>
              </div>
            </section>
          ))}
        {route.page === 'storage' &&
          (freeing && canWrite(freeing) ? (
            <FreeStorage
              key={freeing.id}
              collection={freeing}
              onClose={() => {
                const back = beforeStorage.current
                location.hash = back && back !== '#/' ? back : buildHash(lastTab.current ?? {})
              }}
            />
          ) : (
            <section className="settings" aria-label="Free up storage">
              <div className="settings__page">
                <p className="detail__hint">Only an editor of a collection can free its storage.</p>
                <div>
                  <button type="button" className="button" onClick={() => navigate(lastTab.current ?? {})}>
                    Done
                  </button>
                </div>
              </div>
            </section>
          ))}
      </main>
      <RefusalNotice collections={collections} />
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
