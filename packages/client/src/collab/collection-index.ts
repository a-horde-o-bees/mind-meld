import * as Y from 'yjs'
import { byOrder, keyBetween } from '../lib/fractional'
import type { ItemType, CollectionItem } from '../lib/types'
import { makeId } from '../lib/id'

/**
 * A collection's index: one small document listing everything in it.
 *
 * Item content lives in its own document, so this stays tiny and loads
 * instantly even when the collection holds large tables nobody has opened.
 */

export const DEFAULT_ICONS: Record<ItemType, string> = {
  doc: '🗂️',
}

export const TYPE_LABELS: Record<ItemType, string> = {
  doc: 'Document',
}

export function itemsMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>('items')
}

function toItem(entry: Y.Map<unknown>): CollectionItem | null {
  const id = entry.get('id')
  const type = entry.get('type')
  if (typeof id !== 'string' || type !== 'doc') return null
  return {
    id,
    type,
    title: (entry.get('title') as string) ?? 'Untitled',
    icon: (entry.get('icon') as string) ?? DEFAULT_ICONS[type],
    order: (entry.get('order') as string) ?? '',
    createdAt: (entry.get('createdAt') as number) ?? 0,
    createdBy: (entry.get('createdBy') as string) ?? '',
    updatedAt: (entry.get('updatedAt') as number) ?? 0,
  }
}

export function listItems(doc: Y.Doc): CollectionItem[] {
  const items: CollectionItem[] = []
  for (const entry of itemsMap(doc).values()) {
    const item = toItem(entry)
    // Skip half-written entries rather than rendering placeholders: a peer may
    // be mid-transaction, and the entry will arrive complete a moment later.
    if (item && item.order !== '') items.push(item)
  }
  return items.sort(byOrder)
}

export function getItem(doc: Y.Doc, id: string): CollectionItem | null {
  const entry = itemsMap(doc).get(id)
  return entry ? toItem(entry) : null
}

export function createItem(
  doc: Y.Doc,
  type: ItemType,
  title: string,
  authorId: string,
): CollectionItem {
  const items = listItems(doc)
  const last = items.at(-1)?.order ?? null
  const now = Date.now()
  const item: CollectionItem = {
    id: makeId(),
    type,
    title,
    icon: DEFAULT_ICONS[type],
    order: keyBetween(last, null),
    createdAt: now,
    createdBy: authorId,
    updatedAt: now,
  }

  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    for (const [key, value] of Object.entries(item)) entry.set(key, value)
    itemsMap(doc).set(item.id, entry)
  })

  return item
}

/** List a document that already exists, as a move from another collection does. It keeps its id and goes last. */
export function adoptItem(doc: Y.Doc, item: CollectionItem): void {
  const last = listItems(doc).filter((other) => other.id !== item.id).at(-1)?.order ?? null
  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    for (const [key, value] of Object.entries({ ...item, order: keyBetween(last, null) })) entry.set(key, value)
    itemsMap(doc).set(item.id, entry)
  })
}

export function updateItem(doc: Y.Doc, id: string, patch: Partial<CollectionItem>): void {
  const entry = itemsMap(doc).get(id)
  if (!entry) return
  doc.transact(() => {
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) entry.set(key, value)
    }
    entry.set('updatedAt', Date.now())
  })
}

export function deleteItem(doc: Y.Doc, id: string): void {
  itemsMap(doc).delete(id)
}

export function moveItem(doc: Y.Doc, id: string, targetIndex: number): void {
  const others = listItems(doc).filter((item) => item.id !== id)
  const index = Math.max(0, Math.min(targetIndex, others.length))
  const before = index > 0 ? others[index - 1]!.order : null
  const after = index < others.length ? others[index]!.order : null
  updateItem(doc, id, { order: keyBetween(before, after) })
}
