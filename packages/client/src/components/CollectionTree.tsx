import {
  dragAndDropFeature,
  hotkeysCoreFeature,
  keyboardDragAndDropFeature,
  renamingFeature,
  syncDataLoaderFeature,
} from '@headless-tree/core'
import { useTree } from '@headless-tree/react'
import { useEffect, useMemo, useReducer, useState, type ReactNode } from 'react'
import type * as Y from 'yjs'
import type { Child, CollectionChange, Folder, LocalCollection } from '@mind-meld/core/collab/collection-channel'
import { setTreeDrag } from '../lib/document-drag'
import { reporting } from './DocumentMenu'
import type { ListedDocument } from '@mind-meld/core/lib/types'
import { ConflictMark } from './ContentsConflicts'

const ROOT = 'root'
const INDENT = 16

/** `gone` stands in for an id the tree still remembers after its entry was deleted. */
type Node = Child | { kind: 'root' } | { kind: 'gone' }

const UNPLACED_TITLES = {
  loop: 'Two users moved folders into each other. This one is shown here until a user moves it.',
  orphan: 'The folder this was in has been deleted. It is shown here until a user moves it.',
}

/** Everything the tree asks about, read once for each change to the list. */
function snapshot(contents: LocalCollection) {
  const nodes = new Map<string, Node>([[ROOT, { kind: 'root' }]])
  const children = new Map<string, string[]>()
  for (const parent of [null, ...contents.folders().map((folder) => folder.id)]) {
    const listed = contents.children(parent)
    children.set(parent ?? ROOT, listed.map((child) => child.id))
    for (const child of listed) nodes.set(child.id, child)
  }
  return { nodes, children }
}

function useVersion(contents: LocalCollection): number {
  const [version, bump] = useReducer((count: number) => count + 1, 0)
  useEffect(() => contents.watch(bump), [contents])
  return version
}

const NONE: ReadonlySet<string> = new Set()

const nameOf = (node: Node) => (node.kind === 'folder' ? node.folder.title : node.kind === 'doc' ? node.listed.title : '')

/**
 * The folders and documents of one collection as a tree: click to open, drag
 * to reorder or file into a folder, double-click or F2 to rename.
 */
export function CollectionTree({
  doc,
  contents,
  collectionId,
  label,
  writable,
  activeId,
  onOpen,
  listedMenu,
  folderMenu,
  conflicted = NONE,
  onConflict,
}: {
  /** The list itself, which a drag to another collection carries. */
  doc: Y.Doc
  contents: LocalCollection
  collectionId: string
  label: string
  writable: boolean
  activeId: string | null
  onOpen: (listed: ListedDocument) => void
  listedMenu: (listed: ListedDocument, rename: () => void) => ReactNode
  folderMenu: (folder: Folder, rename: () => void) => ReactNode
  /** The documents and folders with something in conflict, each marked. */
  conflicted?: ReadonlySet<string>
  /** Open the collection's conflicts at a document's or folder's, as `map|id`. */
  onConflict?: (thing: string) => void
}) {
  const version = useVersion(contents)
  const data = useMemo(() => snapshot(contents), [contents, version])

  // Folders are open unless closed here. Remembering the open ones would show
  // every folder closed until the list has arrived from the server.
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set())
  const folderIds = useMemo(() => [...data.nodes].filter(([, node]) => node.kind === 'folder').map(([id]) => id), [data])
  const expandedItems = useMemo(() => folderIds.filter((id) => !closed.has(id)), [folderIds, closed])

  const tree = useTree<Node>({
    rootItemId: ROOT,
    state: { expandedItems },
    setExpandedItems: (next) => {
      const open = new Set(typeof next === 'function' ? next(expandedItems) : next)
      setClosed(new Set(folderIds.filter((id) => !open.has(id))))
    },
    getItemName: (item) => nameOf(item.getItemData()),
    isItemFolder: (item) => item.getItemData().kind === 'folder' || item.getItemData().kind === 'root',
    dataLoader: {
      getItem: (id) => data.nodes.get(id) ?? { kind: 'gone' },
      getChildren: (id) => data.children.get(id) ?? [],
    },
    indent: INDENT,
    canReorder: true,
    canDrag: () => writable,
    canDrop: (_items, target) => target.item.isFolder(),
    onDrop: (items, target) => {
      const parent = target.item.getId() === ROOT ? null : target.item.getId()
      // Dropped onto a folder rather than between two rows, an entry goes last.
      const start = 'insertionIndex' in target ? target.insertionIndex : Number.MAX_SAFE_INTEGER
      // A folder dropped inside itself stays where it is, and the rest still move.
      const parents = new Map(contents.folders().map((folder) => [folder.id, folder.parent]))
      const inside = (id: string) => {
        for (let at = parent; at !== null; at = parents.get(at) ?? null) if (at === id) return true
        return false
      }
      const moves = items.flatMap((item, offset): CollectionChange[] => {
        const node = item.getItemData()
        if (node.kind === 'folder' && inside(node.id)) return []
        if (node.kind === 'doc') return [{ op: 'move_document', document: node.id, in: parent, index: start + offset }]
        if (node.kind === 'folder') return [{ op: 'move_folder', folder: node.id, in: parent, index: start + offset }]
        return []
      })
      if (moves.length > 0) void reporting(async () => { await contents.change(moves) })
      if (parent !== null) target.item.expand()
    },
    canRename: () => writable,
    onRename: (item, value) => {
      const node = item.getItemData()
      const name = value.trim()
      if (name === '' || name === nameOf(node)) return
      if (node.kind === 'doc') void reporting(async () => { await contents.change([{ op: 'change_document', document: node.id, title: name }]) })
      if (node.kind === 'folder') void reporting(async () => { await contents.change([{ op: 'change_folder', folder: node.id, title: name }]) })
    },
    onPrimaryAction: (item) => {
      const node = item.getItemData()
      if (node.kind === 'doc') onOpen(node.listed)
    },
    features: [syncDataLoaderFeature, hotkeysCoreFeature, dragAndDropFeature, keyboardDragAndDropFeature, renamingFeature],
  })

  useEffect(() => {
    tree.rebuildTree()
  }, [data, expandedItems])

  return (
    <div {...tree.getContainerProps(label)} className="tree">
      {tree.getItems().map((row) => {
        const node = row.getItemData()
        if (node.kind === 'root' || node.kind === 'gone') return null
        const rename = () => row.startRenaming()
        return (
          <div
            key={row.getId()}
            className={[
              'sidebar__item',
              node.kind === 'doc' && node.id === activeId ? 'is-active' : '',
              row.isUnorderedDragTarget() ? 'is-drop-target' : '',
            ].join(' ')}
            style={{ paddingLeft: row.getItemMeta().level * INDENT }}
          >
            {row.isRenaming() ? (
              <input
                {...row.getRenameInputProps()}
                className="inline-text__input rename-input"
                aria-label={node.kind === 'doc' ? 'Document name' : 'Folder name'}
                // Clicking away keeps the name, as it does everywhere else a name is edited in place.
                onBlur={() => tree.completeRenaming()}
              />
            ) : (
              <button
                {...row.getProps()}
                type="button"
                className="sidebar__open"
                title={writable ? 'Double-click to rename, drag to move' : undefined}
                onDoubleClick={rename}
                onDragStartCapture={() =>
                  writable && setTreeDrag({ collectionId, list: doc, entry: node.kind === 'doc' ? { kind: 'doc', listed: node.listed } : { kind: 'folder', folder: node.folder } })
                }
                onDragEndCapture={() => setTreeDrag(null)}
              >
                <span aria-hidden="true">{node.kind === 'doc' ? node.listed.icon : row.isExpanded() ? '▾' : '▸'}</span>
                {node.kind === 'folder' && node.folder.unplaced && (
                  <span className="records__unplaced" title={UNPLACED_TITLES[node.folder.unplaced]}>
                    ⚠
                  </span>
                )}
                <span className="sidebar__item-title">{nameOf(node) || 'Untitled'}</span>
              </button>
            )}
            {conflicted.has(node.id) && onConflict && <ConflictMark name={nameOf(node)} onOpen={() => onConflict(`${node.kind === 'doc' ? 'documents' : 'folders'}|${node.id}`)} />}
            {writable && (node.kind === 'doc' ? listedMenu(node.listed, rename) : folderMenu(node.folder, rename))}
          </div>
        )
      })}
      <div style={tree.getDragLineStyle()} className="tree__drag-line" />
    </div>
  )
}
