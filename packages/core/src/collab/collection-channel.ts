import type * as Y from 'yjs'
import { makeId } from '../lib/id'
import type { Base, ListedDocument } from '../lib/types'
import type { Consequence } from './consequences'
import { NeedsAccepting, OperationError, type Accepting } from './operations'
import {
  changesOf,
  contentsWhatIf,
  makeContents,
  namesIn,
  readChildren,
  readDocument,
  readDocuments,
  readFolders,
  readSaved,
  readTemplates,
  READ_ONLY_COLLECTION,
  type Child,
  type CollectionChange,
  type ContentsCreated,
  type ContentsWhatIf,
  type Folder,
  type Prepared,
  type Readied,
  type SavedEntry,
  type SavedTemplate,
} from './contents'

/**
 * The one way a collection's contents are read and changed, by the app's
 * screens and an agent's tools alike, as a document's are through its own
 * channel (`channel.ts`).
 *
 * A change is made in the collection's list, which a device holds and changes
 * offline. What some changes need beyond the list, whoever builds the channel
 * supplies (`Beyond`). Everything the list alone would refuse is found before
 * anything beyond it is touched, so a refused list leaves nothing registered
 * or written elsewhere.
 */

/** What lies outside the list, as whoever builds the channel reaches it. A change that needs a part that is not given is refused. */
export interface Beyond {
  /** Count a document about to be listed against its collection, throwing the refusal when the collection has no room for it. */
  register?(document: string): Promise<void>
  /** Everything a document holds now, for a copy of it; throws where it cannot be copied. */
  copy?(source: string): Promise<Uint8Array>
  /** A document's structure and blocks as a template, with the plain kind it comes closest to. */
  template?(source: string): Promise<{ structure: string; base: Base }>
  /** Give a new document its starting contents, in each of the ways it can start. */
  fill?: Fills
  /** Remove a deleted document's storage. */
  remove?(document: string): Promise<void>
}

/** The ways a new document is given its starting contents once it is listed. */
export interface Fills {
  /** One of the system's templates, by its key. */
  template?(document: string, key: string): Promise<void>
  /** A template's structure as JSON. */
  structure?(document: string, structure: string): Promise<void>
  /** Everything a copied document held, as `Beyond.copy` read it. */
  contents?(document: string, contents: Uint8Array): Promise<void>
}

type Starting = { by: 'template'; key: string } | { by: 'structure'; structure: string } | { by: 'contents'; contents: Uint8Array }

/** Where the list is: a device's own copy, or a room asked from afar. */
export interface ListAt {
  whatIf(changes: unknown[], prepared: Prepared): ContentsWhatIf | Promise<ContentsWhatIf>
  make(changes: unknown[], prepared: Prepared, accepting: Accepting): ContentsCreated[] | Promise<ContentsCreated[]>
  templates(): SavedTemplate[] | Promise<SavedTemplate[]>
}

export interface ChannelOptions {
  /** The role of whoever changes through it. A reader's changes are refused. */
  role?: 'editor' | 'reader'
  /** The account a new document is recorded as made by. */
  writer?: string
  beyond?: Beyond
}

export interface CollectionChannel {
  /**
   * Make a list of changes, all of them or none, answering what they
   * created. A list that deletes a document, a saved template or a saved
   * block is refused with a `NeedsAccepting` naming what would go, until it is
   * sent again with `confirm`. Asynchronous because some changes reach beyond
   * the list, and changes to a collection's settings are made online.
   */
  change(changes: CollectionChange[], accepting?: Accepting): Promise<ContentsCreated[]>
  /** What `change` would do with the same list, with nothing made, here or beyond the list. */
  whatIf(changes: CollectionChange[]): Promise<ContentsWhatIf>
}

/** A channel onto a collection's list that this device holds, read as it stands. */
export interface LocalCollection extends CollectionChannel {
  documents(): ListedDocument[]
  document(id: string): ListedDocument | null
  folders(): Folder[]
  children(parent: string | null): Child[]
  templates(): SavedTemplate[]
  saved(): SavedEntry[]
  /** Be told after every change to the list, whoever made it, until the answer is called. */
  watch(changed: () => void): () => void
}

type Args = Record<string, unknown>

const COPYING = 'Copying a document is not offered here.'
const STARTING = 'Making a document with starting contents is not offered here.'

/** Why a change cannot be made with what is given beyond the list, or null where it can. */
function lacking(args: Args, beyond: Beyond): string | null {
  const fill = beyond.fill ?? {}
  switch (args.op) {
    case 'add_document':
      if (args.copy_of !== undefined) return beyond.copy && fill.contents ? null : COPYING
      if (args.template !== undefined) return fill.template ? null : STARTING
      if (args.structure !== undefined || args.saved_template !== undefined) return fill.structure ? null : STARTING
      return null
    case 'save_template':
      return beyond.template ? null : 'Saving a document as a template is not offered here.'
    // Unlisting a document whose storage nothing removes would leave it stored with nothing saying so.
    case 'delete_document':
      return beyond.remove ? null : 'Deleting a document is not offered here.'
    default:
      return null
  }
}

/** The refusal of the first change that needs something beyond the list that is not given, or null. */
function unoffered(changes: unknown[], beyond: Beyond): OperationError | null {
  for (const [at, raw] of changes.entries()) {
    const args = typeof raw === 'object' && raw !== null ? (raw as Args) : {}
    const why = lacking(args, beyond)
    if (why !== null) return new OperationError(`change ${at} (${String(args.op)}): ${why}`, why)
  }
  return null
}

export function collectionChannel(list: ListAt, { role = 'editor', writer = '', beyond = {} }: ChannelOptions = {}): CollectionChannel {
  const refusal = (changes: unknown): OperationError | null => {
    if (role === 'reader') return new OperationError(READ_ONLY_COLLECTION)
    return unoffered(changesOf(changes), beyond)
  }

  return {
    whatIf: async (changes) => {
      try {
        const refused = refusal(changes)
        if (refused) return { would: 'refuse', message: refused.message, reason: refused.reason }
      } catch (err) {
        if (err instanceof OperationError) return { would: 'refuse', message: err.message, reason: err.reason }
        throw err
      }
      return list.whatIf(changes, { writer })
    },

    change: async (changes, accepting = {}) => {
      const refused = refusal(changes)
      if (refused) throw refused
      const all = changes as unknown[]
      // A new document is registered under the id it is listed under, and a template made in the list may start one, so their ids are chosen first.
      const steps: Readied[] = all.map((raw) => (['add_document', 'save_template'].includes((raw as Args)?.op as string) ? { id: makeId() } : {}))
      const prepared: Prepared = { writer, steps }
      const tried = await list.whatIf(all, prepared)
      if (tried.would === 'refuse') throw new OperationError(tried.message, tried.reason)
      if (tried.would === 'need_accepting' && accepting.confirm !== true) throw new NeedsAccepting(tried.consequences)

      // What the list reads outside itself is read before anything is registered or made.
      const named = namesIn(all, steps.map((step) => step.id))
      const made = new Map(steps.flatMap((step, at) => (step.id ? [[step.id, at] as const] : [])))
      const starts = new Map<number, Starting>()
      for (const [at, args] of named.entries()) {
        const source = args.op === 'add_document' ? args.copy_of : args.op === 'save_template' ? args.document : undefined
        if (typeof source === 'string' && made.has(source) && named[made.get(source)!]!.op === 'add_document') throw new OperationError(`change ${at} (${String(args.op)}): a document made in the same list holds nothing yet`, 'A document made in the same list holds nothing yet.')
        if (args.op === 'save_template') steps[at] = { ...steps[at], ...(await beyond.template!(source as string)) }
        if (args.op !== 'add_document') continue
        if (typeof args.template === 'string') starts.set(at, { by: 'template', key: args.template })
        else if (typeof args.structure === 'string') starts.set(at, { by: 'structure', structure: args.structure })
        else if (typeof source === 'string') starts.set(at, { by: 'contents', contents: await beyond.copy!(source) })
        else if (typeof args.saved_template === 'string') {
          const earlier = made.get(args.saved_template)
          const structure = earlier !== undefined ? steps[earlier]!.structure : (await list.templates()).find((each) => each.id === args.saved_template)?.structure
          if (structure !== undefined) starts.set(at, { by: 'structure', structure })
        }
      }
      // A refusal after some are registered takes those back, so a list not made leaves none registered.
      const registered: string[] = []
      let created: ContentsCreated[]
      try {
        for (const [at, step] of steps.entries()) {
          if (named[at]!.op !== 'add_document' || !beyond.register) continue
          await beyond.register(step.id!)
          registered.push(step.id!)
        }
        created = await list.make(all, prepared, accepting)
      } catch (err) {
        for (const id of registered.reverse()) await beyond.remove?.(id).catch(() => {})
        throw err
      }

      for (const [at, starting] of starts) {
        const id = steps[at]!.id!
        if (starting.by === 'template') await beyond.fill!.template!(id, starting.key)
        else if (starting.by === 'structure') await beyond.fill!.structure!(id, starting.structure)
        else await beyond.fill!.contents!(id, starting.contents)
      }
      for (const args of named) if (args.op === 'delete_document' && typeof args.document === 'string') await beyond.remove?.(args.document)
      return created
    },
  }
}

/** The list a device holds, as a channel reaches it. */
function listHere(doc: Y.Doc): ListAt {
  return {
    whatIf: (changes, prepared) => contentsWhatIf(doc, changes, prepared),
    make: (changes, prepared, accepting) => makeContents(doc, changes, prepared, accepting),
    templates: () => readTemplates(doc),
  }
}

/** The channel onto a collection's list that this device holds. */
export function localCollection(doc: Y.Doc, options: ChannelOptions = {}): LocalCollection {
  return {
    ...collectionChannel(listHere(doc), options),
    documents: () => readDocuments(doc),
    document: (id) => readDocument(doc, id),
    folders: () => readFolders(doc),
    children: (parent) => readChildren(doc, parent),
    templates: () => readTemplates(doc),
    saved: () => readSaved(doc),
    watch: (changed) => {
      const heard = () => changed()
      doc.on('update', heard)
      return () => doc.off('update', heard)
    },
  }
}

/**
 * Make a list of changes the way a person makes one: sent as it is, and where
 * the channel answers with what it would take beyond itself, put to them by
 * `ask` and sent again accepting it only if they agree. Answers with what the
 * changes created, or null when they were not made.
 */
export async function changeAsking(channel: CollectionChannel, changes: CollectionChange[], ask: (consequences: Consequence[]) => boolean): Promise<ContentsCreated[] | null> {
  try {
    return await channel.change(changes)
  } catch (refused) {
    if (!(refused instanceof NeedsAccepting)) throw refused
    return ask(refused.consequences) ? channel.change(changes, { confirm: true }) : null
  }
}

export type { CollectionChange, ContentsCreated, ContentsWhatIf, Folder, Child, SavedTemplate, SavedEntry }
