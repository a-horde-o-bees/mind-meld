import { useSyncExternalStore } from 'react'

/**
 * A picture of each open document as it was last seen on this device, kept in
 * local storage so the open-documents view draws from the device alone. A
 * picture is taken of whatever the document's pane holds, so it does not
 * depend on how a document is presented.
 */

const prefix = (userId: string) => `mind-meld:thumbnail:${userId}:`

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

export function readThumbnail(store: Store, userId: string, id: string): string | null {
  return store.getItem(prefix(userId) + id)
}

/** A picture that does not fit is dropped: the card falls back to the document's icon. */
export function writeThumbnail(store: Store, userId: string, id: string, image: string): boolean {
  try {
    store.setItem(prefix(userId) + id, image)
    return true
  } catch {
    return false
  }
}

/** Forget the pictures of documents that are no longer open. */
export function pruneThumbnails(store: Store, userId: string, openIds: readonly string[]): void {
  const mine = prefix(userId)
  const stale: string[] = []
  for (let index = 0; index < store.length; index++) {
    const key = store.key(index)
    if (key?.startsWith(mine) && !openIds.includes(key.slice(mine.length))) stale.push(key)
  }
  stale.forEach((key) => store.removeItem(key))
}

const THUMBNAIL_WIDTH = 320
/** Height over width: the top of a pane, in the shape of a card. */
const THUMBNAIL_SHAPE = 1.15

const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Take and keep a picture of `element`. `still` is asked once the picture is ready, and a false answer discards it. */
export async function captureThumbnail(
  element: HTMLElement,
  userId: string,
  id: string,
  still: () => boolean = () => true,
): Promise<void> {
  const width = element.clientWidth
  const height = Math.min(element.clientHeight, Math.round(width * THUMBNAIL_SHAPE))
  if (width === 0 || height === 0) return
  try {
    const { toJpeg } = await import('html-to-image')
    const image = await toJpeg(element, {
      width,
      height,
      pixelRatio: THUMBNAIL_WIDTH / width,
      quality: 0.7,
      backgroundColor: getComputedStyle(element).getPropertyValue('--bg').trim() || '#fff',
      skipFonts: true,
    })
    if (!still()) return
    if (writeThumbnail(localStorage, userId, id, image)) listeners.forEach((listener) => listener())
  } catch {
    // A pane that cannot be drawn keeps its previous picture.
  }
}

export function useThumbnail(userId: string, id: string): string | null {
  return useSyncExternalStore(subscribe, () => readThumbnail(localStorage, userId, id))
}
