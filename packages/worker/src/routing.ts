/**
 * Room-name rules, kept free of Worker-runtime imports so they can be tested
 * directly.
 *
 * A room name is a Durable Object name and a URL path segment, so it is
 * restricted to exactly the shapes this app creates.
 */
const ROOM_PATTERN = /^(?:index|note|tasks|table|doc)_[A-Za-z0-9_-]{1,48}$/

const INDEX_PREFIX = 'index_'

export function isValidRoom(name: string): boolean {
  return ROOM_PATTERN.test(name)
}

export function indexRoomOf(collectionId: string): string {
  return `${INDEX_PREFIX}${collectionId}`
}

/** The collection an index room lists, or null for a document room. */
export function collectionOfIndexRoom(name: string): string | null {
  return name.startsWith(INDEX_PREFIX) ? name.slice(INDEX_PREFIX.length) : null
}
