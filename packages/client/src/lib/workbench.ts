import type { ListedType } from '@mind-meld/document/lib/types'

/** An open document. Its title and icon live in its collection's list. */
export interface Tab {
  collectionId: string
  type: ListedType
  id: string
}

/**
 * The slice of dockview the tab rules need, so they run in tests without a
 * browser. A "pane" is one of dockview's groups: a tab strip with the document
 * it shows. A "tab group" is a labelled run of tabs inside one strip.
 */
export interface TabGroupLike {
  id: string
  label: string
  isEmpty: boolean
  componentParams: Record<string, unknown> | undefined
  setLabel(value: string): void
}

export interface PaneLike {
  id: string
  panels: { id: string; params?: Record<string, unknown> }[]
}

export interface DockLike {
  groups: PaneLike[]
  getTabGroups(options: { groupId: string }): readonly TabGroupLike[]
  getTabGroupForPanel(options: { groupId: string; panelId: string }): TabGroupLike | undefined
  createTabGroup(options: {
    groupId: string
    label?: string
    color?: string
    componentParams?: Record<string, unknown>
  }): TabGroupLike
  addPanelToTabGroup(options: { groupId: string; tabGroupId: string; panelId: string }): void
  dissolveTabGroup(options: { groupId: string; tabGroupId: string }): void
}

export const panelId = (tab: Tab) => `${tab.collectionId}:${tab.id}`

export function tabOf(params: Record<string, unknown> | undefined): Tab | null {
  return typeof params?.collectionId === 'string' && typeof params.id === 'string' && params.type === 'document'
    ? { collectionId: params.collectionId, type: 'document', id: params.id }
    : null
}

/**
 * A layout as it is saved: without the pane a phone has filled the workbench
 * with. That pane is not part of the arrangement, and dockview fails to
 * restore a layout that names one, which would drop every open tab.
 */
export function arrangementOf<Layout extends { grid: object }>(layout: Layout): Layout {
  const { maximizedNode: _, ...grid } = layout.grid as { maximizedNode?: unknown }
  return { ...layout, grid }
}

/** Open documents under their collections, each collection where its first document sits. */
export function byCollection(tabs: readonly Tab[]): { collectionId: string; tabs: Tab[] }[] {
  const groups = new Map<string, Tab[]>()
  for (const tab of tabs) groups.set(tab.collectionId, [...(groups.get(tab.collectionId) ?? []), tab])
  return [...groups].map(([collectionId, grouped]) => ({ collectionId, tabs: grouped }))
}

/** One of `palette` for a collection, the same one on every device and every visit. */
export function colorFor(collectionId: string, palette: readonly string[]): string | undefined {
  let sum = 0
  for (const character of collectionId) sum = (sum * 31 + character.charCodeAt(0)) >>> 0
  return palette[sum % palette.length]
}

/**
 * Put every tab under its own collection's label, in whichever pane it sits.
 * A tab can be dragged anywhere, so this runs after every change: one dropped
 * among another collection's tabs goes back under its own name, and a label
 * with no tabs left goes away.
 */
export function settleTabGroups(
  dock: DockLike,
  nameOf: (collectionId: string) => string | null,
  palette: readonly string[] = [],
): void {
  for (const pane of dock.groups) {
    for (const panel of pane.panels) {
      const collectionId = tabOf(panel.params)?.collectionId
      if (!collectionId) continue
      const current = dock.getTabGroupForPanel({ groupId: pane.id, panelId: panel.id })
      if (current?.componentParams?.collectionId === collectionId) continue
      const home =
        dock.getTabGroups({ groupId: pane.id }).find((group) => group.componentParams?.collectionId === collectionId) ??
        dock.createTabGroup({
          groupId: pane.id,
          label: nameOf(collectionId) ?? '',
          color: colorFor(collectionId, palette),
          componentParams: { collectionId },
        })
      dock.addPanelToTabGroup({ groupId: pane.id, tabGroupId: home.id, panelId: panel.id })
    }
    for (const group of dock.getTabGroups({ groupId: pane.id })) {
      if (group.isEmpty) {
        dock.dissolveTabGroup({ groupId: pane.id, tabGroupId: group.id })
        continue
      }
      const name = typeof group.componentParams?.collectionId === 'string' ? nameOf(group.componentParams.collectionId) : null
      if (name !== null && group.label !== name) group.setLabel(name)
    }
  }
}
