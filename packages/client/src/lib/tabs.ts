import type { ItemType } from './types'

/** An open document. Its title and icon live in its collection's index. */
export interface Tab {
  collectionId: string
  type: ItemType
  id: string
}

export interface TabGroup {
  collectionId: string
  tabs: Tab[]
}

const TYPES: readonly string[] = ['note', 'tasks', 'table', 'doc']

export function sameTab(a: Tab, b: Tab): boolean {
  return a.collectionId === b.collectionId && a.id === b.id
}

export function withTab(tabs: Tab[], tab: Tab): Tab[] {
  return tabs.some((open) => sameTab(open, tab)) ? tabs : [...tabs, tab]
}

/**
 * Tabs gathered under their collection. A group sits where its first tab was
 * opened, so opening a second document from an earlier collection joins that
 * group instead of starting another at the end.
 */
export function groupTabs(tabs: Tab[]): TabGroup[] {
  const groups: TabGroup[] = []
  for (const tab of tabs) {
    const group = groups.find((candidate) => candidate.collectionId === tab.collectionId)
    if (group) group.tabs.push(tab)
    else groups.push({ collectionId: tab.collectionId, tabs: [tab] })
  }
  return groups
}

/**
 * Close a tab. `next` is the tab to show if the closed one was on screen: its
 * right-hand neighbour as displayed, else its left-hand one, else none.
 */
export function withoutTab(tabs: Tab[], tab: Tab): { tabs: Tab[]; next: Tab | null } {
  const shown = groupTabs(tabs).flatMap((group) => group.tabs)
  const position = shown.findIndex((open) => sameTab(open, tab))
  if (position === -1) return { tabs, next: null }
  return {
    tabs: tabs.filter((open) => !sameTab(open, tab)),
    next: shown[position + 1] ?? shown[position - 1] ?? null,
  }
}

export function inCollections(tabs: Tab[], collectionIds: readonly string[]): Tab[] {
  const kept = tabs.filter((tab) => collectionIds.includes(tab.collectionId))
  return kept.length === tabs.length ? tabs : kept
}

const storageKey = (userId: string) => `mind-meld:tabs:${userId}`

export function readTabs(storage: Pick<Storage, 'getItem'>, userId: string): Tab[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(storageKey(userId)) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (tab): tab is Tab =>
        typeof tab?.collectionId === 'string' && typeof tab?.id === 'string' && TYPES.includes(tab?.type),
    )
  } catch {
    return []
  }
}

export function writeTabs(storage: Pick<Storage, 'setItem'>, userId: string, tabs: Tab[]): void {
  storage.setItem(storageKey(userId), JSON.stringify(tabs))
}
