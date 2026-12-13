import * as Y from 'yjs'
import type { History, HistoryMark } from './history'
import type { ContentsBefore, ContentsHistory } from './collection-history'
import { contentsWhatIf, copiedFrom, makeContents, placeable, readDocument, readConflicts, readDocuments, readFolders, readCustomBlocks, readTemplates, type Copying, type Prepared } from '@mind-meld/core/collab/contents'
import { carryConflicts, type CarriedConflict } from '@mind-meld/core/collab/contents-conflicts'
import {
  applyChanges,
  NeedsAccepting,
  OperationError,
  readDocumentSummary,
  readPaged,
  readStructure,
  searchRecords,
  takenFrom,
  versionsNamed,
  whatIf,
  type ChangeContext,
  type PageQuery,
  type Past,
  type RecordSearch,
} from '@mind-meld/core/collab/operations'
import { COPY_TOO_LARGE, DOCUMENT_LIMIT, sizeOf } from '@mind-meld/core/collab/fullness'
import { calledAs, hasCode, liftBlock, originOf, type Origin } from '@mind-meld/core/collab/custom-blocks'
import { getBlock, hasStructure } from '@mind-meld/core/collab/blocks'
import { RefusedChange } from '@mind-meld/core/collab/records'
import { applyTemplate, applyTemplateStructure, inferBase, readTemplateStructure, seedCopy, TEMPLATES, type TemplateStructure } from '@mind-meld/core/collab/templates'
import { arriving, copyingOut, letGo, movingOut, takeIn, type Moving } from '@mind-meld/core/collab/online'
import { SYSTEM_WRITER, UNKNOWN_WRITER } from '@mind-meld/core/lib/writers'

/**
 * What an agent can ask of one room, and the answer. The Worker decides who
 * is asking and what they may do before a call reaches a room; this only
 * carries the call out against the room's document, through the typed layer.
 *
 * Kept free of Worker-runtime imports so it runs against a plain document in
 * tests.
 */
export type RoomCall =
  | { call: 'structure'; full?: boolean; version?: number }
  | { call: 'records'; query: PageQuery; version?: number }
  /** The records that hold every word looked for, with the people a person field may name. */
  | { call: 'search'; query: RecordSearch; people: Record<string, string> }
  | { call: 'history_page'; before?: number; limit?: number }
  | { call: 'lost'; cursor?: string; limit?: number }
  /** When the document last changed, from its history: see `History.changedAt`. */
  | { call: 'last_changed' }
  /** A page of the history for a device to download: see `History.stepsPage`. */
  | { call: 'history_steps'; after?: number; mark?: HistoryMark }
  /** `confirm` accepts everything the changes do beyond what they name. */
  | { call: 'change'; changes: unknown; people: Record<string, string>; confirm?: boolean }
  /** What the same `change` would do, with nothing made. */
  | { call: 'what_if'; changes: unknown; people: Record<string, string> }
  /** Give a new document one of the system's templates, by its key. */
  | { call: 'template'; key: string }
  /** Everything the document holds now, for a copy of it, in base64. */
  | { call: 'copy' }
  /** The document's structure and blocks as a template's structure, as JSON, with the plain kind it comes closest to. */
  | { call: 'as_template' }
  /** Give a new document a template's structure, as JSON. */
  | { call: 'fill_structure'; structure: string }
  /** Give a new document everything a copied one held, as `copy` answered it. */
  | { call: 'fill_contents'; contents: string }
  /** A list of changes to a collection's contents, made in its list as its channel readied it (`collection-channel.ts`), or with `what_if` only tried. */
  | { call: 'change_contents'; changes: unknown; prepared: Prepared; confirm?: boolean; what_if?: boolean }
  /** A collection's contents: its documents with its folders and what is in conflict, or one document, its custom templates, or its custom blocks, all in brief or one whole. */
  | { call: 'read_contents'; of: 'documents' | 'templates' | 'custom_blocks'; id?: string }
  /** What a move to another collection takes from this list: a document, or a folder with everything under it. */
  | { call: 'read_moving'; document?: string; folder?: string }
  /** What a copy of a folder takes from this list, by id: see `copyingOut`. */
  | { call: 'read_copying'; folder: string }
  /** List here what a move brings from another collection, answering the documents as listed. */
  | ({ call: 'take_moved' } & Moving)
  /** Unlist what a move took to another collection. */
  | { call: 'let_go'; folders: string[]; documents: string[] }
  /** What a copy listed elsewhere, as `copy`, starts as and the conflicts it carries, read from this list, where the document it copies is listed. */
  | ({ call: 'read_copied'; copy: string } & Copying)
  /** Keep in this list the conflicts a copy not yet listed here carries, as `read_copied` answered them. */
  | { call: 'carry'; copy: string; conflicts: CarriedConflict[] }
  /** A block of a document as it is saved, with what filled its slots. `over` is the custom block it is to be saved over. */
  | { call: 'lift'; block: string; name?: string; over?: { collection: string; block: string } }
  | { call: 'adopt'; block: string; origin: Origin }
  /** The writers the document's history and conflict entries name, which only the room itself keeps a record of. */
  | { call: 'writers' }
  /** A collection's list alone: its part of a page of the collection's history (`collection-history.ts`). */
  | { call: 'contents_history'; since: number; limit: number; before?: ContentsBefore; mark?: string; titled?: string[] }

const WRITES: RoomCall['call'][] = ['change', 'template', 'fill_structure', 'fill_contents', 'change_contents', 'adopt', 'take_moved', 'let_go', 'carry']

export function writes(call: RoomCall): boolean {
  return WRITES.includes(call.call) && !(call.call === 'change_contents' && call.what_if === true)
}

export { NeedsAccepting, OperationError }

/** The versions of the document a call reads: none for one that reads only the document as it is. */
export function versionsRead(call: RoomCall): number[] {
  if (call.call === 'structure' || call.call === 'records') return call.version === undefined ? [] : [call.version]
  if (call.call === 'change' || call.call === 'what_if') return versionsNamed(call.changes)
  return []
}

/**
 * What a call reads of the document's past, kept as it is answered so the
 * versions it was read from can be let go first: a read's whole answer, or
 * what the restores of a list of changes read of each version they name.
 */
export type PastRead = { answer: unknown } | { found: Map<number, Past> }

/** Read what a call that reads the document at past versions (`versionsRead`) reads of them, building one version at a time. */
export async function readPast(call: RoomCall, history: History): Promise<PastRead> {
  switch (call.call) {
    case 'structure':
    case 'records':
      if (call.version === undefined) break
      return { answer: answerNow((await history.past(call.version)).doc, call) }
    case 'change':
    case 'what_if':
      return { found: await history.taken(versionsNamed(call.changes), (past, version) => takenFrom(past, version, call.changes)) }
  }
  throw new Error(`a ${call.call} call reads no past`)
}

/**
 * Answer a call, reading from the document's history where the call asks for
 * the past, or from `read`, what it read of the past already (`readPast`).
 * `contents` is a collection's list's own, which a document's room has none of.
 * Everything the call writes is written inside `writing`, in one synchronous run after its last await,
 * as the caller unless it names the system: what only the room may write, such as a conflict entry.
 * `collectionFull` says why the document's collection takes only removals, while it does.
 */
export async function answerRoomCall(
  doc: Y.Doc,
  call: Exclude<RoomCall, { call: 'writers' }>,
  history: History,
  writing: <T>(write: () => T, writer?: typeof SYSTEM_WRITER) => T = (write) => write(),
  collectionFull?: string,
  read?: PastRead,
  contents?: ContentsHistory | null,
): Promise<unknown> {
  if (read && 'answer' in read) return read.answer
  switch (call.call) {
    case 'contents_history':
      if (!contents) throw new OperationError('Only a collection’s list keeps a history of its contents.')
      return contents.page(call)
    case 'history_page':
      return history.versions(call)
    case 'lost':
      return history.lost(call)
    case 'last_changed':
      return history.changedAt()
    case 'history_steps': {
      const page = await history.stepsPage(call)
      if ('changed' in page) return page
      return { ...page, steps: page.steps.map(({ update, ...step }) => (update === null ? step : { ...step, update: toBase64(update) })) }
    }
    case 'structure':
      if (call.version === undefined) return { ...(answerNow(doc, call) as object), size: sizeOf(doc).fullness() }
      return answerNow(await history.at(call.version), call)
    case 'records':
      return answerNow(call.version === undefined ? doc : await history.at(call.version), call)
    case 'change':
    case 'what_if': {
      // A list of changes is made at once, so the versions it restores from are found first. One not kept is left out, and the change naming it refuses.
      const found = read?.found ?? (await history.pasts(versionsNamed(call.changes)))
      return writing(() => answerNow(doc, call, { past: (version) => found.get(version), ...(collectionFull === undefined ? {} : { collectionFull }) }))
    }
    case 'take_moved': {
      // The conflicts first, so the step that lists what arrived reads it as it arrives, a title in conflict as unsettled.
      const { folders, conflicts } = arriving(call)
      writing(() => carryConflicts(doc, conflicts), SYSTEM_WRITER)
      return writing(() => takeIn(doc, { folders: call.folders, documents: call.documents }, folders))
    }
    case 'carry': {
      // Only a copy about to be listed carries conflicts, and only over its own title and icon.
      if (readDocument(doc, call.copy)) throw new OperationError(`A document ${call.copy} is already listed in this collection.`)
      const carried = call.conflicts.filter((each) => each.map === 'documents' && each.id === call.copy && (each.key === 'title' || each.key === 'icon'))
      writing(() => carryConflicts(doc, carried), SYSTEM_WRITER)
      return null
    }
    default:
      return writing(() => answerNow(doc, call))
  }
}

/**
 * A document is filled directly only as it is made, so a fill refuses one that
 * holds anything. A record always sits in a table, so one that holds a record
 * holds a table.
 */
function filling(doc: Y.Doc, fill: () => void): null {
  if (hasStructure(doc)) throw new OperationError('starting contents go only into a new document, and this one already holds tables, fields or blocks')
  fill()
  return null
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at)
  return bytes
}

/** Binary carried in a JSON answer. Built in slices: spreading a large array into one call overflows the stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(binary)
}

function answerNow(doc: Y.Doc, call: Exclude<RoomCall, { call: 'history_page' | 'lost' | 'last_changed' | 'history_steps' | 'contents_history' | 'take_moved' | 'carry' }>, context: ChangeContext = {}): unknown {
  switch (call.call) {
    case 'structure':
      return call.full ? readStructure(doc) : readDocumentSummary(doc)
    case 'records':
      return readPaged(doc, call.query)
    case 'search':
      return searchRecords(doc, call.query, { people: call.people })
    case 'change':
      return applyChanges(doc, call.changes, { people: call.people, ...context }, { confirm: call.confirm === true })
    case 'what_if':
      return whatIf(doc, call.changes, { people: call.people, ...context })
    case 'template': {
      const template = TEMPLATES.find((each) => each.key === call.key)
      if (!template) throw new OperationError(`no template "${call.key}"`)
      return filling(doc, () => applyTemplate(doc, template))
    }
    case 'copy':
      if (sizeOf(doc).wouldPass(0, DOCUMENT_LIMIT)) throw new OperationError(COPY_TOO_LARGE)
      return toBase64(Y.encodeStateAsUpdate(doc))
    case 'as_template':
      return { structure: JSON.stringify(readTemplateStructure(doc)), base: inferBase(doc) }
    case 'fill_structure':
      return filling(doc, () => applyTemplateStructure(doc, JSON.parse(call.structure) as TemplateStructure))
    case 'fill_contents':
      return filling(doc, () => seedCopy(fromBase64(call.contents), doc))
    case 'change_contents':
      return call.what_if ? contentsWhatIf(doc, call.changes, call.prepared) : makeContents(doc, call.changes, call.prepared, { confirm: call.confirm === true })
    case 'read_contents':
      return readContents(doc, call)
    case 'read_moving':
      return movingOut(doc, call.document !== undefined ? { document: call.document } : { folder: call.folder ?? '' })
    case 'read_copying':
      return copyingOut(doc, call.folder)
    case 'read_copied':
      return copiedFrom(doc, call.copy, { source: call.source, title: call.title, icon: call.icon })
    case 'let_go':
      letGo(doc, call)
      return null
    case 'lift':
      return withRefusal(() => {
        const origin = originOf(doc, call.block)
        const same = origin !== null && call.over !== undefined && origin.collection === call.over.collection && origin.block === call.over.block
        const { customBlock, wired, pieces } = liftBlock(doc, call.block, same ? origin.filling : {})
        const called = calledAs(customBlock, call.name || getBlock(doc, call.block)?.name || 'Custom block')
        // A name given calls it so whatever the block itself is called.
        return { customBlock: call.name ? { ...called, name: call.name } : called, wired, pieces }
      })
    case 'adopt':
      applyOne(doc, { op: 'set_origin', block: call.block, origin: call.origin })
      return null
  }
}

/** What a `read_contents` call answers. Who saved a custom block is the writer the room recorded, for the Worker to name. */
function readContents(doc: Y.Doc, call: Extract<RoomCall, { call: 'read_contents' }>): unknown {
  switch (call.of) {
    case 'documents':
      if (call.id !== undefined) return readDocument(doc, call.id)
      return { documents: readDocuments(doc), folders: readFolders(doc), conflicts: readConflicts(doc) }
    case 'templates':
      return readTemplates(doc)
    case 'custom_blocks': {
      const entries = readCustomBlocks(doc)
      if (call.id === undefined)
        return entries.map(({ id, version, name, customBlock, by, unsettled }) => {
          // A part in conflict is left out: its name, or what it holds, which is what it needs and whether it holds code.
          const left = [...(name === undefined ? ['name'] : []), ...(customBlock === undefined ? ['needs'] : [])]
          return {
            id,
            version,
            ...(name === undefined ? {} : { name }),
            ...(customBlock === undefined ? {} : { needs: customBlock.slots, ...(hasCode({ ...customBlock, name: '' }) ? { code: true, saver: { by: by ?? UNKNOWN_WRITER } } : {}) }),
            ...(unsettled ? { unsettled: left } : {}),
          }
        })
      const one = entries.find((each) => each.id === call.id)
      if (!one) throw new OperationError(`no custom block ${call.id} in that collection`)
      // Put together to be placed, with nothing to place while what it holds is in conflict.
      const whole = placeable(one)
      return { id: one.id, version: one.version, ...(one.name === undefined ? {} : { name: one.name }), ...(whole ? { customBlock: whole.customBlock } : {}) }
    }
  }
}

/** Make one change that the agent asked for as a call of its own, not in a list of changes, so a refusal says why without a place in a list. */
function applyOne(doc: Y.Doc, change: Record<string, unknown>): void {
  try {
    applyChanges(doc, [change])
  } catch (err) {
    if (err instanceof OperationError) throw new OperationError(err.reason)
    throw err
  }
}

/** Answer with what a change to the document gives, and say in words why when the document refuses it. */
function withRefusal<T>(run: () => T): T {
  try {
    return run()
  } catch (err) {
    if (err instanceof RefusedChange) throw new OperationError(err.message)
    throw err
  }
}
