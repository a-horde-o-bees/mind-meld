import { useEffect, useMemo } from 'react'
import { indexRoomFor, roomFor } from './collab/docs'
import { useDoc, useYValue } from './collab/hooks'
import { ReadOnlyProvider, useReadOnlyGuard } from './collab/read-only'
import { seedTable } from './collab/table'
import { getItem, itemsMap, TYPE_LABELS } from './collab/collection-index'
import { AuthScreens } from './components/AuthScreens'
import { DefunctOrigin, useOriginStatus } from './components/DefunctOrigin'
import { NoteView } from './components/NoteView'
import { Sidebar } from './components/Sidebar'
import { TableView } from './components/TableView'
import { TaskListView } from './components/TaskListView'
import { EmptyState } from './components/ui'
import { useSession } from './lib/auth-client'
import { canWrite, useCollections, type Collection } from './lib/collections'
import { useRoute } from './lib/router'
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

  useEffect(() => {
    if (item?.type === 'table' && handle && !readOnly) {
      // Only seed once the server's state has arrived. Seeding on the local
      // cache alone would give a second person opening the table a duplicate
      // set of columns, because their cache starts empty.
      void handle.whenSynced.then(() => {
        if (handle.doc.isDestroyed) return
        seedTable(handle.doc)
      })
    }
  }, [item?.type, handle, readOnly])

  const open = (target: Collection, next: CollectionItem) =>
    navigate({ collectionId: target.id, type: next.type, id: next.id })

  if (!collections) {
    return (
      <div className="boot">
        <span className="boot__spinner" aria-hidden="true" />
        <p>Loading your collections…</p>
      </div>
    )
  }

  return (
    <div className="shell">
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

      <main className="shell__main">
        <ReadOnlyProvider value={readOnly}>
          {!item || !indexDoc ? (
            <Overview />
          ) : !handle ? (
            <div className="boot">
              <span className="boot__spinner" aria-hidden="true" />
              <p>Opening {TYPE_LABELS[item.type].toLowerCase()}…</p>
            </div>
          ) : item.type === 'note' ? (
            <NoteView item={item} handle={handle} indexDoc={indexDoc} self={self} />
          ) : item.type === 'tasks' ? (
            <TaskListView
              item={item}
              handle={handle}
              indexDoc={indexDoc}
              self={self}
              openTaskId={route.taskId}
              onOpenTask={(taskId) =>
                navigate({ collectionId, type: item.type, id: item.id, taskId: taskId ?? null })
              }
            />
          ) : (
            <TableView item={item} handle={handle} indexDoc={indexDoc} self={self} />
          )}
        </ReadOnlyProvider>
      </main>
    </div>
  )
}

function Overview() {
  const tips = useMemo(
    () => [
      ['📝 Notes', 'Rich text that several people can edit at once, with everyone’s cursor visible.'],
      ['✅ Task lists', 'Drag to reorder, or Alt+↑ / Alt+↓. Open a task for description, checklist and comments.'],
      ['🌳 Tables', 'Group rows by any column to turn the table into a searchable tree.'],
    ],
    [],
  )

  return (
    <div className="overview">
      <EmptyState
        title="Pick something from the sidebar"
        hint="Or create a note, task list or table to get started."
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
