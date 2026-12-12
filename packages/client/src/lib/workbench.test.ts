import { describe, expect, it } from 'vitest'
import { arrangementOf, byCollection, colorFor, panelId, settleTabGroups, tabOf, type DockLike, type TabGroupLike } from './workbench'

interface FakeGroup extends TabGroupLike {
  panels: string[]
}

/** A stand-in for dockview: panes of tabs, with labelled groups of those tabs. */
function dock(panes: Record<string, string[]>) {
  const groups: Record<string, FakeGroup[]> = {}
  let made = 0
  const api: DockLike = {
    groups: Object.entries(panes).map(([id, tabs]) => ({
      id,
      panels: tabs.map((tab) => {
        const [collectionId, doc] = tab.split(':')
        return { id: tab, params: { collectionId, type: 'document', id: doc } }
      }),
    })),
    getTabGroups: ({ groupId }) => groups[groupId] ?? [],
    getTabGroupForPanel: ({ groupId, panelId: id }) => (groups[groupId] ?? []).find((group) => group.panels.includes(id)),
    createTabGroup: ({ groupId, label = '', componentParams }) => {
      const group: FakeGroup = {
        id: `g${made++}`,
        label,
        componentParams,
        panels: [],
        get isEmpty() {
          return this.panels.length === 0
        },
        setLabel(value) {
          this.label = value
        },
      }
      ;(groups[groupId] ??= []).push(group)
      return group
    },
    addPanelToTabGroup: ({ groupId, tabGroupId, panelId: id }) => {
      for (const group of groups[groupId] ?? []) group.panels = group.panels.filter((panel) => panel !== id)
      groups[groupId]!.find((group) => group.id === tabGroupId)!.panels.push(id)
    },
    dissolveTabGroup: ({ groupId, tabGroupId }) => {
      groups[groupId] = groups[groupId]!.filter((group) => group.id !== tabGroupId)
    },
  }
  const shown = () =>
    Object.fromEntries(Object.entries(groups).map(([pane, list]) => [pane, list.map((group) => [group.label, ...group.panels])]))
  return { api, groups, shown }
}

const names: Record<string, string> = { home: 'Home', work: 'Work' }
const nameOf = (id: string) => names[id] ?? null

describe('tabs under their collection', () => {
  it('gathers the tabs of each pane under one label per collection', () => {
    const { api, shown } = dock({ left: ['home:a', 'work:b', 'home:c'], right: ['home:d'] })
    settleTabGroups(api, nameOf)
    expect(shown()).toEqual({ left: [['Home', 'home:a', 'home:c'], ['Work', 'work:b']], right: [['Home', 'home:d']] })
  })

  it("moves a tab dropped among another collection's tabs back under its own", () => {
    const { api, groups, shown } = dock({ left: ['home:a', 'work:b'] })
    settleTabGroups(api, nameOf)
    api.addPanelToTabGroup({ groupId: 'left', tabGroupId: groups.left![0]!.id, panelId: 'work:b' })
    settleTabGroups(api, nameOf)
    expect(shown()).toEqual({ left: [['Home', 'home:a'], ['Work', 'work:b']] })
  })

  it('drops a label once none of its tabs are left', () => {
    const { api, groups, shown } = dock({ left: ['home:a', 'work:b'] })
    settleTabGroups(api, nameOf)
    groups.left![1]!.panels = []
    api.groups[0]!.panels.pop()
    settleTabGroups(api, nameOf)
    expect(shown()).toEqual({ left: [['Home', 'home:a']] })
  })

  it('follows a collection that is renamed', () => {
    const { api, shown } = dock({ left: ['home:a'] })
    settleTabGroups(api, nameOf)
    settleTabGroups(api, () => 'House')
    expect(shown()).toEqual({ left: [['House', 'home:a']] })
  })

  it('changes nothing when every tab is already in place', () => {
    const { api, shown } = dock({ left: ['home:a', 'work:b'] })
    settleTabGroups(api, nameOf)
    const before = JSON.stringify(shown())
    api.addPanelToTabGroup = () => {
      throw new Error('moved a settled tab')
    }
    settleTabGroups(api, nameOf)
    expect(JSON.stringify(shown())).toBe(before)
  })

  it('gives a collection the same colour every time', () => {
    const palette = ['red', 'green', 'blue']
    expect(colorFor('home', palette)).toBe(colorFor('home', palette))
    expect(palette).toContain(colorFor('work', palette))
    expect(colorFor('home', [])).toBeUndefined()
  })

  it('reads a tab back from what a panel was opened with', () => {
    const tab = { collectionId: 'home', type: 'document' as const, id: 'a' }
    expect(tabOf({ ...tab })).toEqual(tab)
    expect(tabOf({ collectionId: 'home' })).toBeNull()
    expect(panelId(tab)).toBe('home:a')
  })
})

describe('arrangementOf', () => {
  it('saves a layout without the pane a phone has filled the workbench with', () => {
    const layout = { grid: { root: { type: 'branch' }, width: 390, maximizedNode: { location: [0] } }, panels: { a: {} } }
    expect(arrangementOf(layout)).toEqual({ grid: { root: { type: 'branch' }, width: 390 }, panels: { a: {} } })
  })
})

describe('byCollection', () => {
  it('gathers open documents under their collections, in the order the collections first appear', () => {
    const tab = (collectionId: string, id: string) => ({ collectionId, type: 'document' as const, id })
    expect(byCollection([tab('b', '1'), tab('a', '2'), tab('b', '3')])).toEqual([
      { collectionId: 'b', tabs: [tab('b', '1'), tab('b', '3')] },
      { collectionId: 'a', tabs: [tab('a', '2')] },
    ])
  })
})
