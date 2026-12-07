import type * as Y from 'yjs'
import type { History } from './history'
import {
  adoptItem,
  applyChanges,
  applyTemplate,
  DEFAULT_ICONS,
  getItem,
  listFolders,
  listItems,
  OperationError,
  readOutline,
  readPaged,
  readSchema,
  TEMPLATES,
  touchItem,
  updateItem,
  type Base,
  type PageQuery,
} from './typed-layer'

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
  | { call: 'change'; changes: unknown; people: Record<string, string> }
  | { call: 'template'; key: string }
  | { call: 'items' }
  | { call: 'create_item'; id: string; title: string; author: string; icon?: string; base?: Base }
  | { call: 'rename_item'; id: string; title: string }
  | { call: 'touch_item'; id: string }

const WRITES: RoomCall['call'][] = ['change', 'template', 'create_item', 'rename_item', 'touch_item']

export function writes(call: RoomCall): boolean {
  return WRITES.includes(call.call)
}

export { OperationError }

/** Answer a call, reading from the document's history where the call asks for the past. */
export async function answerRoomCall(doc: Y.Doc, call: RoomCall, history: History): Promise<unknown> {
  switch (call.call) {
    case 'versions':
      return history.versions(call)
    case 'flags':
      return history.flags(call)
    case 'history': {
      const whole = await history.whole()
      return { ...whole, base: toBase64(whole.base), steps: whole.steps.map((step) => ({ ...step, update: toBase64(step.update) })) }
    }
    case 'schema':
    case 'records':
      return answerNow(call.version === undefined ? doc : await history.at(call.version), call)
    default:
      return answerNow(doc, call)
  }
}

/** Binary carried in a JSON answer. Built in slices: spreading a large array into one call overflows the stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(binary)
}

function answerNow(doc: Y.Doc, call: Exclude<RoomCall, { call: 'versions' | 'flags' | 'history' }>): unknown {
  switch (call.call) {
    case 'schema':
      return call.full ? readSchema(doc) : readOutline(doc)
    case 'records':
      return readPaged(doc, call.query)
    case 'change':
      return applyChanges(doc, call.changes, { people: call.people })
    case 'template': {
      const template = TEMPLATES.find((each) => each.key === call.key)
      if (!template) throw new OperationError(`no template "${call.key}"`)
      applyTemplate(doc, template)
      return null
    }
    case 'items': {
      const folders = new Map(listFolders(doc).map((folder) => [folder.id, folder]))
      // `listFolders` has already broken any loop, so this walk ends.
      const path = (id: string | null): string[] => {
        const folder = id === null ? undefined : folders.get(id)
        return folder ? [...path(folder.parent), folder.title] : []
      }
      return listItems(doc).map(({ id, title, icon, folder }) => ({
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
      // registered against its creator's storage before it is listed.
      adoptItem(doc, { id: call.id, type: 'doc', title: call.title, icon, order: '', folder: null, createdAt: now, createdBy: call.author, updatedAt: now, ...(call.base ? { base: call.base } : {}) })
      return { id: call.id, title: call.title, icon }
    }
    case 'touch_item':
      touchItem(doc, call.id)
      return null
    case 'rename_item':
      if (!getItem(doc, call.id)) throw new OperationError('That document is not listed in its collection.')
      updateItem(doc, call.id, { title: call.title })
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
