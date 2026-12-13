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
import type { CollectionChange, ContentsConflict, ReadDocument, ReadFolder, LocalCollection } from '@mind-meld/core/collab/collection-channel'
import { placeUnsettled } from '@mind-meld/core/collab/contents'
import { UNSETTLED_WORDS } from '@mind-meld/core/lib/unsettled'
import { setTreeDrag } from '../lib/document-drag'
import { reporting } from './DocumentMenu'
import { ConflictMark } from './ContentsConflicts'
import { candidatesAt, shownTitle, ShownIcon, StackedTitles } from './UnsettledNames'

const ROOT = 'root'
/** The group at the top that holds what has no settled place, with what is under it. */
const UNSETTLED = 'unsettled'
const INDENT = 16

/** A document or folder as the tree shows it. */
type Shown = { kind: 'folder'; id: string; folder: ReadFolder } | { kind: 'doc'; id: string; listed: ReadDocument }

/** `gone` stands in for an id the tree still remembers after its entry was deleted. */
type Node = Shown | { kind: 'root' } | { kind: 'unsettled' } | { kind: 'gone' }

const UNPLACED_TITLES = {
  loop: 'Two users moved folders into each other. This one is shown here until a user moves it.',
  orphan: 'The folder this was in has been deleted. It is shown here until a user moves it.',
}

/** Everything the tree asks about, read once for each change to the list. */
export function treeOf(contents: LocalCollection) {
  const nodes = new Map<string, Node>([[ROOT, { kind: 'root' }]])
  const children = new Map<string, string[]>()
  const folders = contents.folders()
  for (const parent of [null, ...folders.map((folder) => folder.id)]) {
    const listed = contents.children(parent)
    children.set(parent ?? ROOT, listed.map((child) => child.id))
    for (const child of listed) nodes.set(child.id, child)
  }
  // What has no settled place is in none of the folders above: it is listed apart, folders first, the same way on every device.
  const unplaced: Shown[] = [
    ...folders.filter(placeUnsettled).map((folder) => ({ kind: 'folder' as const, id: folder.id, folder })),
    ...contents
      .documents()
      .filter(placeUnsettled)
      .map((listed) => ({ kind: 'doc' as const, id: listed.id, listed })),
  ]
  if (unplaced.length > 0) {
    nodes.set(UNSETTLED, { kind: 'unsettled' })
    for (const each of unplaced) nodes.set(each.id, each)
    children.set(UNSETTLED, unplaced.sort((a, b) => (a.kind !== b.kind ? (a.kind === 'folder' ? -1 : 1) : a.id < b.id ? -1 : 1)).map((each) => each.id))
    children.set(ROOT, [UNSETTLED, ...(children.get(ROOT) ?? [])])
  }
  return { nodes, children }
}

function useVersion(contents: LocalCollection): number {
  const [version, bump] = useReducer((count: number) => count + 1, 0)
  useEffect(() => contents.watch(bump), [contents])
  return version
}

const NO_CONFLICTS: readonly ContentsConflict[] = []

/** What a row is called where one label fits. */
const nameOf = (node: Node) => (node.kind === 'folder' ? shownTitle(node.folder) : node.kind === 'doc' ? shownTitle(node.listed) : node.kind === 'unsettled' ? UNSETTLED_WORDS : '')
/** What a row is called as stored, undefined while that is in conflict. */
const titleOf = (node: Node) => (node.kind === 'folder' ? node.folder.title : node.kind === 'doc' ? node.listed.title : undefined)

const UNSETTLED_GROUP_NOTE = 'Moved at the same time, each without seeing the other. Each stays here, with what is in it, until a place is kept or it is moved.'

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
  conflicts = NO_CONFLICTS,
  onConflict,
}: {
  /** The list itself, which a drag to another collection carries. */
  doc: Y.Doc
  contents: LocalCollection
  collectionId: string
  label: string
  writable: boolean
  activeId: string | null
  onOpen: (listed: ReadDocument) => void
  listedMenu: (listed: ReadDocument, rename: () => void) => ReactNode
  folderMenu: (folder: ReadFolder, rename: () => void) => ReactNode
  /** What is in conflict in the collection's contents: each document and folder with something in conflict is marked. */
  conflicts?: readonly ContentsConflict[]
  /** Open the collection's conflicts at a document's or folder's, as `map|id`. */
  onConflict?: (thing: string) => void
}) {
  const version = useVersion(contents)
  const data = useMemo(() => treeOf(contents), [contents, version])
  const conflicted = useMemo(() => new Set(conflicts.filter((each) => each.map === 'documents' || each.map === 'folders').map((each) => each.id)), [conflicts])

  // Folders are open unless closed here. Remembering the open ones would show
  // every folder closed until the list has arrived from the server.
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set())
  const folderIds = useMemo(() => [...data.nodes].filter(([, node]) => node.kind === 'folder' || node.kind === 'unsettled').map(([id]) => id), [data])
  const expandedItems = useMemo(() => folderIds.filter((id) => !closed.has(id)), [folderIds, closed])

  const tree = useTree<Node>({
    rootItemId: ROOT,
    state: { expandedItems },
    setExpandedItems: (next) => {
      const open = new Set(typeof next === 'function' ? next(expandedItems) : next)
      setClosed(new Set(folderIds.filter((id) => !open.has(id))))
    },
    getItemName: (item) => nameOf(item.getItemData()),
    isItemFolder: (item) => ['folder', 'root', 'unsettled'].includes(item.getItemData().kind),
    dataLoader: {
      getItem: (id) => data.nodes.get(id) ?? { kind: 'gone' },
      getChildren: (id) => data.children.get(id) ?? [],
    },
    indent: INDENT,
    canReorder: true,
    canDrag: (items) => writable && items.every((item) => item.getItemData().kind !== 'unsettled'),
    // Nothing is put into the group of what has no settled place: a thing leaves it by being given one.
    canDrop: (_items, target) => target.item.isFolder() && target.item.getId() !== UNSETTLED,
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
    canRename: (item) => writable && (item.getItemData().kind === 'doc' || item.getItemData().kind === 'folder'),
    onRename: (item, value) => {
      const node = item.getItemData()
      const name = value.trim()
      // A name in conflict is written whatever it is called, which settles it.
      if (name === '' || name === titleOf(node)) return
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
        if (node.kind === 'unsettled') {
          return (
            <div key={row.getId()} className="sidebar__item sidebar__unsettled-group" style={{ paddingLeft: row.getItemMeta().level * INDENT }}>
              <button {...row.getProps()} type="button" className="sidebar__open" title={UNSETTLED_GROUP_NOTE}>
                <span aria-hidden="true">{row.isExpanded() ? '▾' : '▸'}</span>
                <span className="records__unsettled" aria-hidden="true">
                  ⚠
                </span>
                <span className="sidebar__item-title">{UNSETTLED_WORDS}</span>
              </button>
            </div>
          )
        }
        const rename = () => {
          row.startRenaming()
          // A name in conflict has nothing to start from.
          if (titleOf(node) === undefined) tree.applySubStateUpdate('renamingValue', '')
        }
        const map = node.kind === 'doc' ? 'documents' : 'folders'
        const titles = titleOf(node) === undefined ? candidatesAt(conflicts, map, node.id, 'title') : []
        const mark = conflicted.has(node.id) && onConflict ? <ConflictMark name={nameOf(node)} words={titles.length > 0 ? 'Changed at the same time' : undefined} onOpen={() => onConflict(`${map}|${node.id}`)} /> : null
        const open = (title: ReactNode) => (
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
            {node.kind === 'doc' ? <ShownIcon thing={node.listed} /> : <span aria-hidden="true">{row.isExpanded() ? '▾' : '▸'}</span>}
            {node.kind === 'folder' && node.folder.unplaced && (
              <span className="records__unplaced" title={UNPLACED_TITLES[node.folder.unplaced]}>
                ⚠
              </span>
            )}
            {title}
          </button>
        )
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
            ) : titles.length > 0 ? (
              // Every title it could settle to, one per line under one mark, as a value in conflict is shown in a document.
              <div className="records__conflict sidebar__conflicted">
                {mark ?? <span className="records__conflict-note">⚠</span>}
                {open(<StackedTitles candidates={titles} />)}
              </div>
            ) : (
              open(<span className="sidebar__item-title">{nameOf(node)}</span>)
            )}
            {titles.length === 0 && mark}
            {writable && (node.kind === 'doc' ? listedMenu(node.listed, rename) : folderMenu(node.folder, rename))}
          </div>
        )
      })}
      <div style={tree.getDragLineStyle()} className="tree__drag-line" />
    </div>
  )
}
