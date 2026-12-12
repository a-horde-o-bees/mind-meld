/**
 * Room-name rules, kept free of Worker-runtime imports so they can be tested
 * directly.
 *
 * A room name is a Durable Object name and a URL path segment, so it is
 * restricted to exactly the shapes this app creates.
 */
const ROOM_PATTERN = /^(?:collection|document)_[A-Za-z0-9_-]{1,48}$/

const LIST_PREFIX = 'collection_'

export function isValidRoom(name: string): boolean {
  return ROOM_PATTERN.test(name)
}

export function listRoomOf(collectionId: string): string {
  return `${LIST_PREFIX}${collectionId}`
}

/** The collection a list room lists, or null for a document room. */
export function collectionOfListRoom(name: string): string | null {
  return name.startsWith(LIST_PREFIX) ? name.slice(LIST_PREFIX.length) : null
}
