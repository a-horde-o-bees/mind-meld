import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type * as Y from 'yjs'
import type { Glow } from './highlights'
import { SAVING, type Saving } from '../lib/saving'
import { acquireDoc, releaseDoc, statusOf, type ConnectionStatus, type DocHandle } from './docs'

export function useDoc(room: string | null, collectionId: string | null): DocHandle | null {
  const [handle, setHandle] = useState<DocHandle | null>(null)

  useEffect(() => {
    if (!room || !collectionId) {
      setHandle(null)
      return
    }
    const opened = acquireDoc(room, collectionId)
    setHandle(opened)
    return () => {
      releaseDoc(room)
    }
  }, [room, collectionId])

  return handle && handle.room === room ? handle : null
}

/**
 * Derive a plain value from a Yjs type and re-render when it changes.
 *
 * `select` runs on every observed change, so it should be cheap and must return
 * a value comparable with `Object.is` or a freshly built object — React
 * re-renders on identity change, which is what we want for lists rebuilt from
 * the document.
 */
export function useYValue<T>(
  // Yjs event types make AbstractType invariant in its parameter, so a
  // Y.Map<Y.Map<unknown>> is not assignable to AbstractType<unknown>. The
  // observers here only need the subscription methods.
  target: Y.AbstractType<any> | null | undefined,
  select: () => T,
  /**
   * Values the selector reads besides the document itself — an item id, say.
   * The cached snapshot is only recomputed when the document changes or one of
   * these does, so a selector whose inputs changed without any edit (opening a
   * different item) must list them here or it will return the previous answer.
   */
  deps: readonly unknown[] = [],
  deep = true,
): T {
  const selectRef = useRef(select)
  selectRef.current = select

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!target) return () => {}
      const handler = () => onChange()
      if (deep) target.observeDeep(handler)
      else target.observe(handler)
      return () => {
        if (deep) target.unobserveDeep(handler)
        else target.unobserve(handler)
      }
    },
    [target, deep],
  )

  // Cache the snapshot so getSnapshot stays stable between real changes;
  // useSyncExternalStore loops forever if it returns a new object each call.
  const cache = useRef<{ value: T; dirty: boolean }>({ value: undefined as T, dirty: true })
  const version = useRef(0)

  const getSnapshot = useCallback(() => {
    if (cache.current.dirty) {
      cache.current = { value: selectRef.current(), dirty: false }
    }
    return cache.current.value
  }, [])

  const subscribeAndInvalidate = useCallback(
    (onChange: () => void) =>
      subscribe(() => {
        cache.current.dirty = true
        version.current += 1
        onChange()
      }),
    [subscribe],
  )

  // A changed target or dependency means the cached snapshot answers the wrong
  // question — recompute it on the next read.
  useMemo(() => {
    cache.current.dirty = true
  }, [target, ...deps])

  return useSyncExternalStore(subscribeAndInvalidate, getSnapshot, getSnapshot)
}

export function useConnectionStatus(handle: DocHandle | null): ConnectionStatus {
  const [status, setStatus] = useState<ConnectionStatus>(() =>
    handle ? statusOf(handle) : 'connecting',
  )

  useEffect(() => {
    if (!handle) return
    const update = () => setStatus(statusOf(handle))
    update()
    handle.provider.on('status', update)
    handle.provider.on('connection-close', update)
    handle.provider.on('connection-error', update)
    return () => {
      handle.provider.off('status', update)
      handle.provider.off('connection-close', update)
      handle.provider.off('connection-error', update)
    }
  }, [handle])

  return status
}

/** Whether the document's room takes the changes made here, as it last said; re-renders when it says otherwise. */
export function useSaving(handle: DocHandle | null): Saving {
  const subscribe = useCallback((onChange: () => void) => handle?.saving.subscribe(onChange) ?? (() => {}), [handle])
  const read = useCallback(() => handle?.saving.current() ?? SAVING, [handle])
  return useSyncExternalStore(subscribe, read, read)
}

export function useDebounced<T>(value: T, delay = 150): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

const NO_GLOWS: ReadonlyMap<string, Glow> = new Map()

/** What someone else has just changed in a document; re-renders as highlights start and end. */
export function useGlows(handle: DocHandle | null): ReadonlyMap<string, Glow> {
  const subscribe = useCallback((onChange: () => void) => handle?.highlights.subscribe(onChange) ?? (() => {}), [handle])
  const read = useCallback(() => handle?.highlights.glows() ?? NO_GLOWS, [handle])
  return useSyncExternalStore(subscribe, read, read)
}
