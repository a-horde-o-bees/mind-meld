/**
 * Word from the server that this account's list of collections changed:
 * someone shared one, removed the account, changed its role, renamed or
 * deleted one. It arrives on the sockets already open, so nothing has to ask.
 */
const COLLECTIONS_MESSAGE = 'collections'

const listeners = new Set<() => void>()

export function onCollectionsChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Pass on a message a room sent; anything but the notice is ignored. */
export function hearRoomMessage(message: string): void {
  if (message !== COLLECTIONS_MESSAGE) return
  for (const listener of [...listeners]) listener()
}
