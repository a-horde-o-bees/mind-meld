import type * as Y from 'yjs'
import { BASES, type Base, type ListedDocument } from '../lib/types'
import { makeId } from '../lib/id'
import * as list from './collection-list'
import * as saving from './custom-blocks'
import { attempt } from './rollback'
import { NeedsAccepting, OperationError, type Accepting } from './operations'
import type { Consequence } from './consequences'
import { RefusedChange } from './records'
import { TEMPLATES } from './templates'
import { conflictsHeld, contentsConflicts, settleContentsConflict, unsettle, unsettledParts, type CarriedConflict, type ContentsConflict, type Unsettling } from './contents-conflicts'
import { UNSETTLED_WORDS } from '../lib/unsettled'

/**
 * A collection's contents as plain data, and the changes to them as a list of
 * named operations: its documents, folders, custom templates and custom blocks,
 * all held in the collection's list. This is what happens inside that list;
 * what a change needs beyond it, such as a new document's starting contents,
 * is the channel's (`collection-channel.ts`).
 */

/** A change to a collection's contents. `in` is a folder, null for the top of the collection; without `index` a thing goes last there. */
export type CollectionChange =
  /** At most one of `template` (the key of one of the system's templates, or the id of a custom template saved to the collection), `structure` (a template's structure as JSON) and `copy_of` (a document id) says what it starts as; with none it starts empty. */
  | { op: 'add_document'; title?: string; icon?: string; base?: Base; in?: string | null; index?: number; template?: string; structure?: string; copy_of?: string; as?: string }
  | { op: 'change_document'; document: string; title?: string; icon?: string; base?: Base }
  /** Without `in` it stays in the folder it is in. */
  | { op: 'move_document'; document: string; in?: string | null; index?: number }
  | { op: 'delete_document'; document: string }
  | { op: 'add_folder'; title: string; in?: string | null; index?: number; as?: string }
  | { op: 'change_folder'; folder: string; title: string }
  /** Without `in` it stays in the folder it is in. */
  | { op: 'move_folder'; folder: string; in?: string | null; index?: number }
  /** What is inside moves up to where the folder was. */
  | { op: 'delete_folder'; folder: string }
  /** The document's structure and blocks, without its data, offered to everyone in the collection. */
  | { op: 'save_custom_template'; document: string; title?: string; as?: string }
  | { op: 'delete_custom_template'; custom_template: string }
  | { op: 'save_custom_block'; block: saving.CustomBlock; as?: string }
  /** Every copy placed from the custom block then offers the newer version. It is called what `block` is called. */
  | { op: 'save_over_custom_block'; custom_block: string; block: saving.CustomBlock }
  /** Its version and who saved it stay as they are, so no copy is offered a newer version. */
  | { op: 'change_custom_block'; custom_block: string; name: string }
  | { op: 'delete_custom_block'; custom_block: string }
  /** Keep one candidate of a conflict a read lists, `value` being one of its candidates' values. Writing the place in conflict settles it too. */
  | { op: 'settle_conflict'; map: string; id: string; key: string; value: unknown }

/** What a change created: its position in the list, the name it gave it, its id, and for a custom block the version it now holds. */
export interface ContentsCreated {
  change: number
  as?: string
  id: string
  version?: string
}

/** What `contentsWhatIf` answers, in the shapes a document's `whatIf` does. */
export type ContentsWhatIf =
  | { would: 'refuse'; message: string; reason: string }
  | { would: 'need_accepting'; message: string; reason: string; consequences: Consequence[] }
  | { would: 'change_nothing' }
  | { would: 'go_through'; created: ContentsCreated[] }

/** What was read or settled outside the list for one change before it is made: the id a new document was registered under, what a template or a copy was read to hold, and what a copy starts as where its source is listed. */
export interface Readied {
  id?: string
  base?: Base
  structure?: string
  start?: CopyStart
}

/** What a copy of a document is listed as unless the change says otherwise, read where the document it copies is listed. */
export interface CopyStart {
  title: string
  icon: string
  base?: Base
}

/**
 * What a copy takes from where the document it copies is listed: its title,
 * with the copy ending or as it is, or nothing where the copy is given a
 * title; and its icon, or nothing where it is given one. Each comes with any
 * conflict kept over it.
 */
export interface Copying {
  source: string
  title: 'copy' | 'same' | null
  icon: boolean
}

/** What a list of changes is made with beyond itself: who makes it, and what was readied for each change by its position. */
export interface Prepared {
  writer?: string
  steps?: (Readied | null | undefined)[]
}

export const TITLE_MOST = 200
export const READ_ONLY_COLLECTION = 'This account can only read that collection.'
const MOST_CHANGES = 500
const TITLE_RULE = `A title is 1 to ${TITLE_MOST} characters.`
const NAME_RULE = `A name is 1 to ${TITLE_MOST} characters.`
const STARTS = ['template', 'structure', 'copy_of'] as const
// The fields that name something, where `@name` stands for what an earlier change of the list created.
const NAMING = ['document', 'folder', 'in', 'template', 'copy_of', 'custom_template', 'custom_block'] as const

type Args = Record<string, unknown>

function text(args: Args, key: string): string {
  const value = args[key]
  if (typeof value !== 'string') throw new OperationError(`"${key}" must be a string`)
  return value
}

const optionalText = (args: Args, key: string): string | undefined => (args[key] === undefined ? undefined : text(args, key))

const COPY = ' copy'

/** What a copy of a document called `of` is called unless it is given a title: its title and " copy", the title cut short where both would not fit. */
export function copyTitle(of: string): string {
  return `${(of.trim() || 'Untitled').slice(0, TITLE_MOST - COPY.length).trimEnd()}${COPY}`
}

/**
 * What a copy of `copying.source`, listed in `list`, starts as, and the
 * conflicts it carries, kept for `copy`: over its title, each candidate given
 * what the title is given, and over its icon, each as it is.
 */
export function copiedFrom(list: Y.Doc, copy: string, copying: Copying): { start: CopyStart; conflicts: CarriedConflict[] } {
  const listed = listedHere(list, copying.source)
  const titled = (value: unknown): unknown => (typeof value !== 'string' ? value : copying.title === 'same' ? value.trim() || 'Untitled' : copyTitle(value))
  const carried = conflictsHeld(list, { documents: [listed.id] }, ({ key }) => (key === 'title' && copying.title !== null) || (key === 'icon' && copying.icon))
  return {
    start: { title: titled(listed.title) as string, icon: listed.icon, ...(listed.base ? { base: listed.base } : {}) },
    conflicts: carried.map((each) => ({ ...each, id: copy, ...(each.key === 'title' ? { value: titled(each.value) } : {}) })),
  }
}

function title(value: string): string {
  const cleaned = value.trim()
  if (cleaned === '' || cleaned.length > TITLE_MOST) throw new OperationError(TITLE_RULE)
  return cleaned
}

function name(value: string): string {
  const cleaned = value.trim()
  if (cleaned === '' || cleaned.length > TITLE_MOST) throw new OperationError(NAME_RULE)
  return cleaned
}

function icon(value: string): string {
  const cleaned = value.trim()
  if (cleaned === '') throw new OperationError('An icon cannot be empty.')
  return cleaned
}

function base(args: Args): Base | undefined {
  if (args.base === undefined) return undefined
  const found = BASES.find((each) => each === args.base)
  if (!found) throw new OperationError(`"base" is one of ${BASES.join(', ')}`)
  return found
}

function index(args: Args): number | undefined {
  const value = args.index
  if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < 0)) throw new OperationError('"index" must be a position counted from 0')
  return value as number | undefined
}

function listedHere(doc: Y.Doc, id: string): ListedDocument {
  const listed = list.getListed(doc, id)
  if (!listed) throw new OperationError(`There is no document ${id} in this collection.`)
  return listed
}

function folderHere(doc: Y.Doc, id: string): list.Folder {
  const folder = list.listFolders(doc).find((each) => each.id === id)
  if (!folder) throw new OperationError(`There is no folder ${id} in this collection.`)
  return folder
}

/** The folder `in` names, null for the top, or `kept` where it is left out. */
function within(doc: Y.Doc, args: Args, kept: string | null): string | null {
  if (args.in === undefined) return kept
  if (args.in === null) return null
  return folderHere(doc, text(args, 'in')).id
}

function customBlockHere(doc: Y.Doc, id: string): saving.CustomBlockEntry {
  const entry = saving.listCustomBlocks(doc).find((each) => each.id === id)
  if (!entry) throw new OperationError(`There is no custom block ${id} in this collection.`)
  return entry
}

function customBlockOf(args: Args): saving.CustomBlock {
  const block = saving.readCustomBlock(args.block)
  if (!block) throw new OperationError('"block" is not a custom block.')
  return block
}

/** What a new document starts as, of the ways `add_document` takes, with what it is called and shown as unless the change says otherwise. */
type Start = { title: string; icon: string; base?: Base }

function startOf(doc: Y.Doc, args: Args, step: Readied): Start {
  if (args.saved_template !== undefined) throw new OperationError('"saved_template" is not taken: give a custom template’s id as "template".')
  const given = STARTS.filter((key) => args[key] !== undefined)
  if (given.length > 1) throw new OperationError(`Give at most one of ${STARTS.join(', ')}.`)
  const plain = { title: 'Untitled', icon: list.DEFAULT_ICONS.document }
  switch (given[0]) {
    case undefined:
    default:
      return plain
    case 'template': {
      const key = text(args, 'template')
      const template = TEMPLATES.find((each) => each.key === key) ?? readTemplates(doc).find((each) => each.id === key)
      if (!template) throw new OperationError(`There is no template ${key} in this collection: give one of ${TEMPLATES.map((each) => each.key).join(', ')}, or the id of a custom template saved to it.`)
      if ('unsettled' in template && template.unsettled) throw new OperationError(UNSETTLED_TEMPLATE)
      return { title: template.title ?? UNSETTLED_WORDS, icon: template.icon ?? plain.icon, base: template.base }
    }
    case 'structure': {
      let structure: unknown
      try {
        structure = JSON.parse(text(args, 'structure'))
      } catch {
        structure = null
      }
      if (typeof structure !== 'object' || structure === null || Array.isArray(structure)) throw new OperationError('"structure" must be a template’s structure as JSON.')
      return plain
    }
    case 'copy_of': {
      if (step.start) return step.start
      const source = readDocument(doc, text(args, 'copy_of'))
      return { title: copyTitle(source ? shownTitle(source) : ''), icon: source?.icon ?? plain.icon, ...(source?.base ? { base: source.base } : {}) }
    }
  }
}

/** The structure a custom template holds, from where the list was readied, or a stand-in while the list is only tried. */
function readiedStructure(step: Readied, trial: boolean): { structure: string; base?: Base } {
  if (step.structure !== undefined) return { structure: step.structure, ...(step.base ? { base: step.base } : {}) }
  if (trial) return { structure: '{}' }
  throw new OperationError('The document’s structure was not read, so no template was saved.')
}

/** Make one change in the list, answering what it created. */
function make(doc: Y.Doc, op: string, args: Args, step: Readied, writer: string, trial: boolean): { id: string; version?: string } | null {
  switch (op) {
    case 'add_document': {
      const start = startOf(doc, args, step)
      const folder = within(doc, args, null)
      const at = index(args)
      const id = step.id ?? makeId()
      if (list.getListed(doc, id)) throw new OperationError(`A document ${id} is already listed in this collection.`)
      const given = optionalText(args, 'icon')
      const kind = base(args) ?? start.base
      list.listDocument(doc, 'document', title(optionalText(args, 'title') ?? start.title), writer, folder, given === undefined ? start.icon : icon(given), kind, id)
      if (at !== undefined) list.moveListed(doc, id, at, folder)
      return { id }
    }
    case 'change_document': {
      const listed = listedHere(doc, text(args, 'document'))
      const [named, shown, kind] = [optionalText(args, 'title'), optionalText(args, 'icon'), base(args)]
      if (named === undefined && shown === undefined && kind === undefined) throw new OperationError('Give a title, an icon or a base to change.')
      list.updateListed(doc, listed.id, { ...(named === undefined ? {} : { title: title(named) }), ...(shown === undefined ? {} : { icon: icon(shown) }), ...(kind === undefined ? {} : { base: kind }) })
      return null
    }
    case 'move_document': {
      const listed = listedHere(doc, text(args, 'document'))
      list.moveListed(doc, listed.id, index(args) ?? Number.MAX_SAFE_INTEGER, within(doc, args, listed.folder))
      return null
    }
    case 'delete_document':
      list.deleteListed(doc, listedHere(doc, text(args, 'document')).id)
      return null
    case 'add_folder': {
      const named = title(text(args, 'title'))
      const parent = within(doc, args, null)
      const at = index(args)
      const folder = list.createFolder(doc, named, parent)
      if (at !== undefined) list.moveFolder(doc, folder.id, parent, at)
      return { id: folder.id }
    }
    case 'change_folder': {
      const folder = folderHere(doc, text(args, 'folder'))
      list.renameFolder(doc, folder.id, title(text(args, 'title')))
      return null
    }
    case 'move_folder': {
      const folder = folderHere(doc, text(args, 'folder'))
      const parent = within(doc, args, folder.parent)
      const byId = new Map(list.listFolders(doc).map((each) => [each.id, each]))
      for (let at = parent; at !== null; at = byId.get(at)?.parent ?? null) if (at === folder.id) throw new OperationError('A folder cannot be moved inside itself or a folder inside it.')
      list.moveFolder(doc, folder.id, parent, index(args) ?? Number.MAX_SAFE_INTEGER)
      return null
    }
    case 'delete_folder': {
      const folder = folderHere(doc, text(args, 'folder')).id
      refuseUnsettledIn(doc, folder, 'delete')
      list.deleteFolder(doc, folder)
      return null
    }
    case 'save_custom_template': {
      const listed = readDocument(doc, listedHere(doc, text(args, 'document')).id)!
      const named = title(optionalText(args, 'title') ?? shownTitle(listed))
      const read = readiedStructure(step, trial)
      return { id: list.saveTemplate(doc, { ...(step.id ? { id: step.id } : {}), title: named, icon: listed.icon ?? list.DEFAULT_ICONS.document, base: listed.base ?? read.base ?? 'table', structure: read.structure }).id }
    }
    case 'delete_custom_template': {
      const id = text(args, 'custom_template')
      if (!list.listTemplates(doc).some((each) => each.id === id)) throw new OperationError(`There is no custom template ${id} in this collection.`)
      list.deleteTemplate(doc, id)
      return null
    }
    case 'save_custom_block': {
      const { id, version } = saving.saveBlock(doc, customBlockOf(args))
      return { id, version }
    }
    case 'save_over_custom_block': {
      const entry = customBlockHere(doc, text(args, 'custom_block'))
      const { id, version } = saving.saveOver(doc, entry.id, customBlockOf(args))
      return { id, version }
    }
    case 'change_custom_block': {
      const entry = customBlockHere(doc, text(args, 'custom_block'))
      const open = contentsConflicts(doc).some((each) => each.map === 'blocks' && each.id === entry.id && each.key === 'name')
      saving.renameCustomBlock(doc, entry.id, name(text(args, 'name')), open)
      return null
    }
    case 'delete_custom_block':
      saving.deleteCustomBlock(doc, customBlockHere(doc, text(args, 'custom_block')).id)
      return null
    case 'settle_conflict': {
      const place = { map: text(args, 'map'), id: text(args, 'id'), key: text(args, 'key') }
      const open = contentsConflicts(doc).find((each) => each.map === place.map && each.id === place.id && each.key === place.key)
      if (!open) throw new OperationError('no conflict is open there')
      const kept = open.candidates.find((each) => JSON.stringify(each.value) === JSON.stringify(args.value ?? null))
      if (!kept) throw new OperationError('"value" must be one of the conflict\'s candidates')
      settleContentsConflict(doc, place, kept.value)
      return null
    }
    default:
      throw new OperationError(`there is no operation ${op} on a collection`)
  }
}

/** What a deletion takes that it does not name: everything in a document, or the custom template or custom block itself. Null for any other change, and for one that will be refused. */
function foresee(doc: Y.Doc, op: string, args: Args): Omit<Consequence, 'change' | 'op'> | null {
  const id = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : '')
  switch (op) {
    case 'delete_document': {
      const listed = readDocument(doc, id('document'))
      return listed ? { of: { kind: 'document', id: listed.id, name: shownTitle(listed) } } : null
    }
    case 'delete_custom_template': {
      const template = readTemplates(doc).find((each) => each.id === id('custom_template'))
      return template ? { of: { kind: 'template', id: template.id, name: shownTitle(template) } } : null
    }
    case 'delete_custom_block': {
      const entry = readCustomBlocks(doc).find((each) => each.id === id('custom_block'))
      return entry ? { of: { kind: 'custom block', id: entry.id, name: customBlockName(entry) } } : null
    }
    default:
      return null
  }
}

function object(value: unknown): Args {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new OperationError('a change must be an object')
  return value as Args
}

/** A change with each `@name` it names swapped for the id an earlier change of the list created under that name. */
function resolved(args: Args, named: Map<string, string>): Args {
  const swapped = { ...args }
  for (const key of NAMING) {
    const value = swapped[key]
    if (typeof value === 'string' && value.startsWith('@') && named.has(value.slice(1))) swapped[key] = named.get(value.slice(1))
  }
  return swapped
}

/** The list a call gives, refused when it is not one or holds too many. */
export function changesOf(changes: unknown): unknown[] {
  if (!Array.isArray(changes) || changes.length === 0) throw new OperationError('give at least one change')
  if (changes.length > MOST_CHANGES) throw new OperationError(`at most ${MOST_CHANGES} changes at a time`)
  return changes
}

/** The ids each change of a list names with `@name`, settled against the names the list gives what it creates, with the id each creates where that is known before it is made. */
export function namesIn(changes: unknown[], ids: (string | undefined)[]): Args[] {
  const named = new Map<string, string>()
  return changes.map((raw, at) => {
    const args = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? resolved(raw as Args, named) : {}
    if (typeof args.as === 'string' && ids[at] !== undefined) named.set(args.as, ids[at]!)
    return args
  })
}

function makeAll(doc: Y.Doc, changes: unknown[], prepared: Prepared, trial: boolean, found?: Consequence[]): ContentsCreated[] {
  const named = new Map<string, string>()
  const created: ContentsCreated[] = []
  changes.forEach((raw, change) => {
    let op = '?'
    try {
      const args = resolved(object(raw), named)
      op = text(args, 'op')
      const as = optionalText(args, 'as')
      const consequence = found ? foresee(doc, op, args) : null
      const made = make(doc, op, args, prepared.steps?.[change] ?? {}, prepared.writer ?? '', trial)
      if (consequence) found!.push({ change, op, ...consequence })
      if (made) created.push({ change, ...(as === undefined ? {} : { as }), ...made })
      if (made && as !== undefined) named.set(as, made.id)
    } catch (err) {
      if (err instanceof OperationError || err instanceof RefusedChange) {
        throw new OperationError(`change ${change} (${op}): ${err.message}`, err instanceof OperationError ? err.reason : err.message)
      }
      throw err
    }
  })
  return created
}

// The contents as they read.
function asRead(doc: Y.Doc): string {
  return JSON.stringify({
    documents: list.listedDocuments(doc),
    folders: list.listFolders(doc),
    templates: list.listTemplates(doc),
    customBlocks: saving.listCustomBlocks(doc).map(({ by: _by, ...rest }) => rest),
    conflicts: contentsConflicts(doc),
  })
}

function attemptList(doc: Y.Doc, changes: unknown[], prepared: Prepared, wanted: { keep: boolean; consequences: boolean }) {
  const consequences: Consequence[] = []
  const before = wanted.keep ? '' : asRead(doc)
  let after = ''
  const created = attempt(
    doc,
    () => makeAll(doc, changes, prepared, !wanted.keep, wanted.consequences ? consequences : undefined),
    () => {
      if (!wanted.keep) after = asRead(doc)
      return wanted.keep && consequences.length === 0
    },
  )
  return { created, consequences, unchanged: before === after }
}

/**
 * Make a list of changes in a collection's list, all of them or none: the
 * first that cannot be made leaves the list as it was. A change that creates
 * something may name it with `as`, and later changes refer to it as `@name`.
 * A list that deletes a document, a custom template or a custom block is
 * refused with what would go, unless the call carries `confirm`.
 */
export function makeContents(doc: Y.Doc, changes: unknown, prepared: Prepared = {}, accepting: Accepting = {}): ContentsCreated[] {
  const { created, consequences } = attemptList(doc, changesOf(changes), prepared, { keep: true, consequences: accepting.confirm !== true })
  if (consequences.length > 0) throw new NeedsAccepting(consequences)
  return created
}

/** What `makeContents` would do with the same list, with nothing made. What was to be read outside the list for it need not have been. */
export function contentsWhatIf(doc: Y.Doc, changes: unknown, prepared: Prepared = {}): ContentsWhatIf {
  try {
    const { created, consequences, unchanged } = attemptList(doc, changesOf(changes), prepared, { keep: false, consequences: true })
    if (consequences.length > 0) {
      const held = new NeedsAccepting(consequences)
      return { would: 'need_accepting', message: held.message, reason: held.reason, consequences }
    }
    return unchanged ? { would: 'change_nothing' } : { would: 'go_through', created }
  } catch (err) {
    if (err instanceof OperationError) return { would: 'refuse', message: err.message, reason: err.reason }
    throw err
  }
}

/** The parts of a listed document that can be in conflict, as its read names them. */
export type DocumentPart = 'title' | 'icon' | 'folder' | 'order'
export type FolderPart = 'title' | 'parent' | 'order'
export type TemplatePart = 'title' | 'icon' | 'structure'

/** A listed document as it reads: a part in conflict is left out and named under `unsettled`. */
export type ReadDocument = Unsettling<ListedDocument, DocumentPart>
/** A folder as it reads. One whose place is unsettled is not `unplaced`: it is shown apart until it is settled. */
export type ReadFolder = Unsettling<list.Folder, FolderPart>
export type ReadTemplate = Unsettling<list.CustomTemplate, TemplatePart>
/**
 * A custom block as it reads: its name beside what it holds, as the list
 * stores them, each left out while in conflict. One whose name alone is in
 * conflict can be placed; one whose contents are cannot.
 */
export type ReadCustomBlock = Unsettling<Omit<saving.CustomBlockEntry, 'customBlock'> & { name: string; customBlock: Omit<saving.CustomBlock, 'name'> }, 'name' | 'customBlock'>
/** One thing a folder, or the top of the collection, holds, as it reads. Only things whose place is settled are inside anything. */
export type ReadChild = { id: string; order: string } & ({ kind: 'folder'; folder: ReadFolder } | { kind: 'doc'; listed: ReadDocument })

const readListed = (listed: ListedDocument, parts: Map<string, string[]>): ReadDocument => unsettle(listed, parts.get(`documents|${listed.id}`))

function readFolder(folder: list.Folder, parts: Map<string, string[]>): ReadFolder {
  const unsettled = parts.get(`folders|${folder.id}`)
  return unsettle(unsettled?.includes('parent') ? { ...folder, unplaced: null } : folder, unsettled)
}

/** Whether where a thing sits is unsettled. */
export const placeUnsettled = (thing: { unsettled?: readonly string[] }): boolean => thing.unsettled?.includes('order') === true

/** What a document, a folder or a template is called where one label is shown: "Unsettled" while its title is in conflict. */
export const shownTitle = (thing: { title?: string }): string => (thing.title === undefined ? UNSETTLED_WORDS : thing.title || 'Untitled')

/** What a custom block is called where one label is shown: "Unsettled" while its name is in conflict. */
export const customBlockName = (entry: { name?: string }): string => (entry.name === undefined ? UNSETTLED_WORDS : entry.name || 'Untitled')

/** A custom block as it reads, put back together to be placed: null while what it holds is in conflict, and named "" while its name is. */
export function placeable(read: ReadCustomBlock): saving.CustomBlockEntry | null {
  const { unsettled: _unsettled, name, customBlock, ...entry } = read
  return customBlock ? { ...entry, customBlock: { ...customBlock, name: name ?? '' } } : null
}

/** Why a custom template in conflict cannot be started from. */
export const UNSETTLED_TEMPLATE = 'That template is in conflict until one of its versions is kept in the collection’s conflicts.'

/** Why a custom block in conflict cannot be placed. */
export const UNSETTLED_CUSTOM_BLOCK = 'That custom block is in conflict until one of its versions is kept in the collection’s conflicts.'

/** The documents of a collection, in the order the list shows them. */
export function readDocuments(doc: Y.Doc): ReadDocument[] {
  const parts = unsettledParts(doc)
  return list.listedDocuments(doc).map((each) => readListed(each, parts))
}

export function readDocument(doc: Y.Doc, id: string): ReadDocument | null {
  const listed = list.getListed(doc, id)
  return listed ? readListed(listed, unsettledParts(doc)) : null
}

export function readFolders(doc: Y.Doc): ReadFolder[] {
  const parts = unsettledParts(doc)
  return list.listFolders(doc).map((each) => readFolder(each, parts))
}

/** What a folder holds, or the top of the collection with null: folders and documents together in their order. A thing whose place is unsettled is in none. */
export function readChildren(doc: Y.Doc, parent: string | null): ReadChild[] {
  const parts = unsettledParts(doc)
  return list.listChildren(doc, parent).flatMap((child): ReadChild[] => {
    if (child.kind === 'folder') {
      const folder = readFolder(child.folder, parts)
      return placeUnsettled(folder) ? [] : [{ ...child, folder }]
    }
    const listed = readListed(child.listed, parts)
    return placeUnsettled(listed) ? [] : [{ ...child, listed }]
  })
}

export function readTemplates(doc: Y.Doc): ReadTemplate[] {
  const parts = unsettledParts(doc)
  return list.listTemplates(doc).map((each) => unsettle(each, parts.get(`templates|${each.id}`)))
}

export function readCustomBlocks(doc: Y.Doc): ReadCustomBlock[] {
  const parts = unsettledParts(doc)
  return saving.listCustomBlocks(doc).map(({ customBlock: { name, ...held }, ...each }) => unsettle({ ...each, name, customBlock: held }, parts.get(`blocks|${each.id}`)))
}

type Inside = 'yes' | 'no' | 'unsettled'

/**
 * The things whose being inside a folder, or a folder under it, turns on a
 * conflict over where they sit: each has such a conflict of its own, and its
 * candidates do not all put it inside, or all outside. A folder whose
 * candidates disagree leaves what is in it unsettled too, but only the folder
 * is named, since settling it settles them. Folders come first, each list in
 * the order the collection shows it.
 */
export function unsettledIn(doc: Y.Doc, root: string): (ReadFolder | ReadDocument)[] {
  const conflicts = contentsConflicts(doc)
  const candidatesAt = (map: string, id: string, key: string) => conflicts.find((each) => each.map === map && each.id === id && each.key === key)?.candidates.map((each) => each.value)
  const folders = readFolders(doc)
  const parentOf = new Map(list.listFolders(doc).map((folder) => [folder.id, folder.parent]))
  const known = new Map<string, Inside>()
  const visiting = new Set<string>()

  // `looped` says the answer met a folder still being worked out, so it holds only from where the walk started and is not kept.
  const folderInside = (id: string): { inside: Inside; looped: boolean } => {
    if (id === root) return { inside: 'yes', looped: false }
    const found = known.get(id)
    if (found) return { inside: found, looped: false }
    // A folder met again on the way up is in a loop, which leaves it at the top.
    if (visiting.has(id)) return { inside: 'no', looped: true }
    visiting.add(id)
    const answer = agreed(candidatesAt('folders', id, 'parent') ?? [parentOf.get(id) ?? null])
    visiting.delete(id)
    if (!answer.looped) known.set(id, answer.inside)
    return answer
  }
  // A folder that is not there leaves what names it at the top.
  const valueInside = (value: unknown) => (typeof value === 'string' && parentOf.has(value) ? folderInside(value) : { inside: 'no' as const, looped: false })
  function agreed(values: unknown[]): { inside: Inside; looped: boolean } {
    const each = values.map(valueInside)
    const kinds = new Set(each.map((one) => one.inside))
    return { inside: kinds.size === 1 ? [...kinds][0]! : 'unsettled', looped: each.some((one) => one.looped) }
  }

  const named: (ReadFolder | ReadDocument)[] = []
  for (const folder of folders) {
    const values = folder.id === root ? undefined : candidatesAt('folders', folder.id, 'parent')
    if (values && agreed(values).inside === 'unsettled') named.push(folder)
  }
  for (const listed of readDocuments(doc)) {
    const values = candidatesAt('documents', listed.id, 'folder')
    if (values && agreed(values).inside === 'unsettled') named.push(listed)
  }
  return named
}

const quoted = (thing: { title?: string }) => `“${shownTitle(thing)}”`

/** Refuse what would be done to a folder while it is unsettled whether something is inside it, naming up to three such things and how many more. */
export function refuseUnsettledIn(doc: Y.Doc, folder: string, verb: 'move' | 'copy' | 'delete'): void {
  const named = unsettledIn(doc, folder)
  if (named.length === 0) return
  const shown = named.slice(0, 3).map(quoted)
  const more = named.length - shown.length
  const who = named.length === 1 ? shown[0]! : more > 0 ? `${shown.join(', ')} and ${more} more` : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)!}`
  const of = quoted(readFolders(doc).find((each) => each.id === folder) ?? {})
  throw new OperationError(
    named.length === 1
      ? `${who} is in conflict over whether it is in ${of}. Settle where it sits, then ${verb} the folder.`
      : `${who} are in conflict over whether they are in ${of}. Settle where each sits, then ${verb} the folder.`,
  )
}

/** Every place of the contents that people set without seeing each other's change, with every candidate. */
export const readConflicts = (doc: Y.Doc): ContentsConflict[] => contentsConflicts(doc)

export type { Folder, Child, CustomTemplate } from './collection-list'
export type { CustomBlockEntry, CustomBlock } from './custom-blocks'
export type { ContentsConflict } from './contents-conflicts'
export { DEFAULT_ICONS, TYPE_LABELS } from './collection-list'
