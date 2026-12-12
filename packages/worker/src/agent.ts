import type * as Y from 'yjs'
import type { History } from './history'
import { adoptListed, DEFAULT_ICONS, getListed, listFolders, listedDocuments, touchListed, updateListed } from '@mind-meld/document/collab/collection-list'
import {
  applyChanges,
  NeedsAccepting,
  OperationError,
  readStructureSummary,
  readPaged,
  readStructure,
  versionsNamed,
  whatIf,
  type ChangeContext,
  type PageQuery,
} from '@mind-meld/document/collab/operations'
import { sizeOf } from '@mind-meld/document/collab/fullness'
import {
  calledAs,
  deleteSaved,
  hasCode,
  saveBlock,
  saveOver,
  liftBlock,
  listSaved,
  originOf,
  readSaved,
  type Origin,
} from '@mind-meld/document/collab/saved-blocks'
import { getBlock } from '@mind-meld/document/collab/blocks'
import { RefusedChange } from '@mind-meld/document/collab/records'
import { TEMPLATES } from '@mind-meld/document/collab/templates'
import type { Base } from '@mind-meld/document/lib/types'
import { UNKNOWN_WRITER } from '@mind-meld/document/lib/writers'

/**
 * What an agent can ask of one room, and the answer. The Worker decides who
 * is asking and what they may do before a call reaches a room; this only
 * carries the call out against the room's document, through the typed layer.
 *
 * Kept free of Worker-runtime imports so it runs against a plain document in
 * tests.
 */
export type RoomCall =
  | { call: 'schema'; full?: boolean; version?: number }
  | { call: 'records'; query: PageQuery; version?: number }
  | { call: 'versions'; before?: number; limit?: number }
  | { call: 'flags'; cursor?: string; limit?: number }
  | { call: 'history' }
  /** `confirm` accepts everything the changes do beyond what they name. */
  | { call: 'change'; changes: unknown; people: Record<string, string>; confirm?: boolean }
  /** What the same `change` would do, with nothing made. */
  | { call: 'what_if'; changes: unknown; people: Record<string, string> }
  | { call: 'template'; key: string }
  | { call: 'items' }
  | { call: 'create_item'; id: string; title: string; author: string; icon?: string; base?: Base }
  | { call: 'rename_item'; id: string; title: string }
  | { call: 'touch_item'; id: string }
  /** A collection's saved blocks: all of them in brief, or one whole. */
  | { call: 'kept'; id?: string }
  | { call: 'keep'; saved: unknown; over?: string }
  | { call: 'drop_kept'; id: string }
  /** A block of a document as it is saved, with what filled its slots. `over` is the saved block it is to be saved over. */
  | { call: 'lift'; block: string; name?: string; over?: { collection: string; block: string } }
  | { call: 'adopt'; block: string; origin: Origin }
  /** The writers the document's history and conflict entries name, which only the room itself keeps a record of. */
  | { call: 'writers' }

const WRITES: RoomCall['call'][] = ['change', 'template', 'create_item', 'rename_item', 'touch_item', 'keep', 'drop_kept', 'adopt']

export function writes(call: RoomCall): boolean {
  return WRITES.includes(call.call)
}

export { NeedsAccepting, OperationError }

/**
 * Answer a call, reading from the document's history where the call asks for the past.
 * Everything the call writes is written inside `writing`, in one synchronous run after its last await.
 * `collectionFull` says why the document's collection takes only removals, while it does.
 */
export async function answerRoomCall(
  doc: Y.Doc,
  call: Exclude<RoomCall, { call: 'writers' }>,
  history: History,
  writing: <T>(write: () => T) => T = (write) => write(),
  collectionFull?: string,
): Promise<unknown> {
  switch (call.call) {
    case 'versions':
      return history.versions(call)
    case 'flags':
      return history.lost(call)
    case 'history': {
      const whole = await history.whole()
      return { ...whole, base: toBase64(whole.base), steps: whole.steps.map((step) => ({ ...step, update: toBase64(step.update) })) }
    }
    case 'schema':
      if (call.version === undefined) return { ...(answerNow(doc, call) as object), size: sizeOf(doc).fullness() }
      return answerNow(await history.at(call.version), call)
    case 'records':
      return answerNow(call.version === undefined ? doc : await history.at(call.version), call)
    case 'change':
    case 'what_if': {
      // A list of changes is made at once, so the versions it restores from are found first. One not kept is left out, and the change naming it refuses.
      const found = await history.pasts(versionsNamed(call.changes))
      return writing(() => answerNow(doc, call, { past: (version) => found.get(version), ...(collectionFull === undefined ? {} : { collectionFull }) }))
    }
    default:
      return writing(() => answerNow(doc, call))
  }
}

/** Binary carried in a JSON answer. Built in slices: spreading a large array into one call overflows the stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(binary)
}

function answerNow(doc: Y.Doc, call: Exclude<RoomCall, { call: 'versions' | 'flags' | 'history' }>, context: ChangeContext = {}): unknown {
  switch (call.call) {
    case 'schema':
      return call.full ? readStructure(doc) : readStructureSummary(doc)
    case 'records':
      return readPaged(doc, call.query)
    case 'change':
      return applyChanges(doc, call.changes, { people: call.people, ...context }, { confirm: call.confirm === true })
    case 'what_if':
      return whatIf(doc, call.changes, { people: call.people, ...context })
    case 'template':
      applyOne(doc, { op: 'apply_template', template: call.key })
      return null
    case 'items': {
      const folders = new Map(listFolders(doc).map((folder) => [folder.id, folder]))
      // `listFolders` has already broken any loop, so this walk ends.
      const path = (id: string | null): string[] => {
        const folder = id === null ? undefined : folders.get(id)
        return folder ? [...path(folder.parent), folder.title] : []
      }
      return listedDocuments(doc).map(({ id, title, icon, folder }) => ({
        id,
        title,
        icon,
        ...(path(folder).length > 0 ? { folder: path(folder).join(' / ') } : {}),
      }))
    }
    case 'create_item': {
      const now = Date.now()
      const icon = call.icon ?? DEFAULT_ICONS.doc
      // Listed under an id the Worker chose, because the document is
      // registered against its collection's storage before it is listed.
      adoptListed(doc, { id: call.id, type: 'doc', title: call.title, icon, order: '', folder: null, createdAt: now, createdBy: call.author, updatedAt: now, ...(call.base ? { base: call.base } : {}) })
      return { id: call.id, title: call.title, icon }
    }
    case 'touch_item':
      touchListed(doc, call.id)
      return null
    case 'kept': {
      const entries = listSaved(doc)
      // Who saved one is the writer the room recorded, for the Worker to name.
      if (call.id === undefined) return entries.map(({ id, version, saved, by }) => ({ id, version, name: saved.name, needs: saved.slots, ...(hasCode(saved) ? { code: true, saver: { by: by ?? UNKNOWN_WRITER } } : {}) }))
      const one = entries.find((each) => each.id === call.id)
      if (!one) throw new OperationError(`no saved block ${call.id} in that collection`)
      return one
    }
    case 'keep': {
      const saved = readSaved(call.saved)
      if (!saved) throw new OperationError('that is not a saved block')
      return withRefusal(() => {
        const { id, version } = call.over === undefined ? saveBlock(doc, saved) : saveOver(doc, call.over, saved)
        return { id, version, name: saved.name, needs: saved.slots }
      })
    }
    case 'drop_kept':
      deleteSaved(doc, call.id)
      return null
    case 'lift':
      return withRefusal(() => {
        const origin = originOf(doc, call.block)
        const same = origin !== null && call.over !== undefined && origin.collection === call.over.collection && origin.block === call.over.block
        const { saved, wired, pieces } = liftBlock(doc, call.block, same ? origin.filling : {})
        return { saved: calledAs(saved, call.name || getBlock(doc, call.block)?.name || 'Saved block'), wired, pieces }
      })
    case 'adopt':
      applyOne(doc, { op: 'set_origin', block: call.block, origin: call.origin })
      return null
    case 'rename_item':
      if (!getListed(doc, call.id)) throw new OperationError('That document is not listed in its collection.')
      updateListed(doc, call.id, { title: call.title })
      return null
  }
}

export const TEMPLATE_KEYS = TEMPLATES.map((template) => template.key)

export function templateIcon(key: string): string | undefined {
  return TEMPLATES.find((template) => template.key === key)?.icon
}

export function templateBase(key: string): Base | undefined {
  return TEMPLATES.find((template) => template.key === key)?.base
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
