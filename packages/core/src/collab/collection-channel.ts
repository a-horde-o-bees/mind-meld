import type * as Y from 'yjs'
import { makeId } from '../lib/id'
import type { Base } from '../lib/types'
import type { Consequence } from './consequences'
import { NeedsAccepting, OperationError, type Accepting } from './operations'
import { TEMPLATES } from './templates'
import { kindOf, MIXED, type Online, type OnlineAnswer, type OnlineChange, type OnlineDone, type OnlineRead } from './online'
import {
  changesOf,
  contentsWhatIf,
  makeContents,
  namesIn,
  readChildren,
  readConflicts,
  readDocument,
  readDocuments,
  readFolders,
  readCustomBlocks,
  readTemplates,
  READ_ONLY_COLLECTION,
  type CollectionChange,
  type ContentsConflict,
  type ContentsCreated,
  type ContentsWhatIf,
  type Copying,
  type CopyStart,
  type Prepared,
  type Readied,
  type ReadChild,
  type ReadCustomBlock,
  type ReadDocument,
  type ReadFolder,
  type ReadTemplate,
} from './contents'

/**
 * The one way a collection is read and changed, by the app's screens and an
 * agent's tools alike, as a document is through its own channel
 * (`channel.ts`). It takes two kinds of change, one kind to a list.
 *
 * Its contents are changed in the collection's list, which a device holds and
 * changes offline. What some of those changes need beyond the list, whoever
 * builds the channel supplies (`Beyond`). Everything the list alone would
 * refuse is found before anything beyond it is touched, so a refused list
 * leaves nothing registered or written elsewhere.
 *
 * The online kind (`online.ts`) is carried out where whoever builds the
 * channel sends it (`Online`), only with a connection.
 */

/** What lies outside the list, as whoever builds the channel reaches it. A change that needs a part that is not given is refused. */
export interface Beyond {
  /**
   * Count a document about to be listed against its collection, throwing the
   * refusal when the collection has no room for it. A copy, with `copying`,
   * is also given the conflicts it carries, which only the list's room may
   * write, and is answered with what it starts as, read where the document it
   * copies is listed.
   */
  register?(document: string, copying?: Copying): Promise<CopyStart | void>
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
  templates(): ReadTemplate[] | Promise<ReadTemplate[]>
}

export interface ChannelOptions {
  /** The role of whoever changes through it. A reader's changes to the contents are refused; what a reader may do online, the online side decides. */
  role?: 'editor' | 'reader'
  /** The account a new document is recorded as made by. */
  writer?: string
  beyond?: Beyond
  /** Where the online kind is carried out, and the collection it is carried out on. Without it, online changes and reads are refused. */
  online?: { reach: Online; collection: string }
}

export interface CollectionChannel {
  /**
   * Make a list of changes, all of them or none, answering what they
   * created. A list that deletes a document, a custom template or a custom
   * block is refused with a `NeedsAccepting` naming what would go, until it is
   * sent again with `confirm`. Asynchronous because some changes reach beyond
   * the list.
   */
  change(changes: CollectionChange[], accepting?: Accepting): Promise<ContentsCreated[]>
  /**
   * Make a list of online changes, answering what each did. What is hard to
   * reverse is refused with a `NeedsAccepting` naming what would go, until it
   * is sent again with `confirm`.
   */
  change(changes: OnlineChange[], accepting?: Accepting): Promise<OnlineDone[]>
  /** What `change` would do with the same list, with nothing made, here, beyond the list or online. */
  whatIf(changes: CollectionChange[] | OnlineChange[]): Promise<ContentsWhatIf>
  /** Read what is known of the collection only online. */
  read<R extends OnlineRead>(read: R): Promise<OnlineAnswer<R>>
}

/** A channel onto a collection's list that this device holds, read as it stands: a part of a thing that is in conflict is left out of it and named under its `unsettled`. */
export interface LocalCollection extends CollectionChannel {
  documents(): ReadDocument[]
  document(id: string): ReadDocument | null
  folders(): ReadFolder[]
  /** What a folder, or the top with null, holds. A thing whose place is unsettled is in none. */
  children(parent: string | null): ReadChild[]
  templates(): ReadTemplate[]
  customBlocks(): ReadCustomBlock[]
  /** What two people changed in the contents without seeing each other's change, each with every candidate. */
  conflicts(): ContentsConflict[]
  /** Be told after every change to the list, whoever made it, until the answer is called. */
  watch(changed: () => void): () => void
}

type Args = Record<string, unknown>

const COPYING = 'Copying a document is not offered here.'
const ONLINE_UNOFFERED = 'Changing a collection online is not offered here.'
const CONTENTS_UNOFFERED = 'Changing a collection’s contents is not offered here.'
const STARTING = 'Making a document with starting contents is not offered here.'

const isSystemTemplate = (key: unknown): key is string => TEMPLATES.some((each) => each.key === key)

/** What a new document takes from the one it copies, where it is a copy: each of its title and icon it is not given. */
function copyingOf(args: Args): Copying | null {
  if (typeof args.copy_of !== 'string') return null
  return { source: args.copy_of, title: args.title === undefined ? 'copy' : null, icon: args.icon === undefined }
}

/** Why a change cannot be made with what is given beyond the list, or null where it can. */
function lacking(args: Args, beyond: Beyond): string | null {
  const fill = beyond.fill ?? {}
  switch (args.op) {
    case 'add_document':
      if (args.copy_of !== undefined) return beyond.copy && fill.contents ? null : COPYING
      if (args.template !== undefined) return (isSystemTemplate(args.template) ? fill.template : fill.structure) ? null : STARTING
      if (args.structure !== undefined) return fill.structure ? null : STARTING
      return null
    case 'save_custom_template':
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

/** The kind a list is of, refusing a list that mixes them, and one of a kind that is not offered. */
function kindHere(changes: unknown, list: ListAt | null, online: ChannelOptions['online']): 'contents' | 'online' {
  const kind = kindOf(changesOf(changes))
  if (kind === 'mixed') throw new OperationError(MIXED)
  if (kind === 'online' && !online) throw new OperationError(ONLINE_UNOFFERED)
  if (kind === 'contents' && !list) throw new OperationError(CONTENTS_UNOFFERED)
  return kind
}

const refused = (err: unknown): ContentsWhatIf => {
  if (err instanceof OperationError) return { would: 'refuse', message: err.message, reason: err.reason }
  throw err
}

/** A channel onto a collection: its list where one is given, and its online side where that is. */
export function collectionChannel(list: ListAt | null, { role = 'editor', writer = '', beyond = {}, online }: ChannelOptions = {}): CollectionChannel {
  const refusal = (changes: unknown): OperationError | null => {
    if (role === 'reader') return new OperationError(READ_ONLY_COLLECTION)
    return unoffered(changesOf(changes), beyond)
  }

  const contents = (at: ListAt) => ({
    whatIf: async (changes: unknown): Promise<ContentsWhatIf> => {
      try {
        const refused = refusal(changes)
        if (refused) return { would: 'refuse', message: refused.message, reason: refused.reason }
      } catch (err) {
        if (err instanceof OperationError) return { would: 'refuse', message: err.message, reason: err.reason }
        throw err
      }
      return at.whatIf(changes as unknown[], { writer })
    },

    change: async (changes: unknown, accepting: Accepting = {}): Promise<ContentsCreated[]> => {
      const refused = refusal(changes)
      if (refused) throw refused
      const all = changes as unknown[]
      // A new document is registered under the id it is listed under, and a template made in the list may start one, so their ids are chosen first.
      const steps: Readied[] = all.map((raw) => (['add_document', 'save_custom_template'].includes((raw as Args)?.op as string) ? { id: makeId() } : {}))
      const prepared: Prepared = { writer, steps }
      const tried = await at.whatIf(all, prepared)
      if (tried.would === 'refuse') throw new OperationError(tried.message, tried.reason)
      if (tried.would === 'need_accepting' && accepting.confirm !== true) throw new NeedsAccepting(tried.consequences)

      // What the list reads outside itself is read before anything is registered or made.
      const named = namesIn(all, steps.map((step) => step.id))
      const made = new Map(steps.flatMap((step, at) => (step.id ? [[step.id, at] as const] : [])))
      const starts = new Map<number, Starting>()
      for (const [index, args] of named.entries()) {
        const source = args.op === 'add_document' ? args.copy_of : args.op === 'save_custom_template' ? args.document : undefined
        if (typeof source === 'string' && made.has(source) && named[made.get(source)!]!.op === 'add_document') throw new OperationError(`change ${index} (${String(args.op)}): a document made in the same list holds nothing yet`, 'A document made in the same list holds nothing yet.')
        if (args.op === 'save_custom_template') steps[index] = { ...steps[index], ...(await beyond.template!(source as string)) }
        if (args.op !== 'add_document') continue
        if (isSystemTemplate(args.template)) starts.set(index, { by: 'template', key: args.template })
        else if (typeof args.template === 'string') {
          const earlier = made.get(args.template)
          const structure = earlier !== undefined ? steps[earlier]!.structure : (await at.templates()).find((each) => each.id === args.template)?.structure
          if (structure !== undefined) starts.set(index, { by: 'structure', structure })
        } else if (typeof args.structure === 'string') starts.set(index, { by: 'structure', structure: args.structure })
        else if (typeof source === 'string') starts.set(index, { by: 'contents', contents: await beyond.copy!(source) })
      }
      // A refusal after some are registered takes those back, so a list not made leaves none registered.
      const registered: string[] = []
      let created: ContentsCreated[]
      try {
        for (const [index, step] of steps.entries()) {
          const args = named[index]!
          if (args.op !== 'add_document' || !beyond.register) continue
          const copying = copyingOf(args)
          const start = await beyond.register(step.id!, ...(copying ? [copying] : []))
          registered.push(step.id!)
          if (copying && start) steps[index] = { ...step, start }
        }
        created = await at.make(all, prepared, accepting)
      } catch (err) {
        for (const id of registered.reverse()) await beyond.remove?.(id).catch(() => {})
        throw err
      }

      for (const [index, starting] of starts) {
        const id = steps[index]!.id!
        if (starting.by === 'template') await beyond.fill!.template!(id, starting.key)
        else if (starting.by === 'structure') await beyond.fill!.structure!(id, starting.structure)
        else await beyond.fill!.contents!(id, starting.contents)
      }
      for (const args of named) if (args.op === 'delete_document' && typeof args.document === 'string') await beyond.remove?.(args.document)
      return created
    },
  })


  return {
    whatIf: async (changes) => {
      let kind: 'contents' | 'online'
      try {
        kind = kindHere(changes, list, online)
      } catch (err) {
        return refused(err)
      }
      if (kind === 'contents') return contents(list!).whatIf(changes)
      try {
        return await online!.reach.whatIf(online!.collection, changes as unknown[])
      } catch (err) {
        return refused(err)
      }
    },

    change: (async (changes: unknown, accepting: Accepting = {}) => {
      if (kindHere(changes, list, online) === 'contents') return contents(list!).change(changes, accepting)
      return online!.reach.change(online!.collection, changes as unknown[], accepting)
    }) as CollectionChannel['change'],

    read: async (read) => {
      if (!online) throw new OperationError(ONLINE_UNOFFERED)
      return online.reach.read(online.collection, read)
    },
  }
}

/** A channel onto a collection's online side alone, for a screen that holds no list. Changes to its contents are refused. */
export function onlineCollection(reach: Online, collection: string): CollectionChannel {
  return collectionChannel(null, { online: { reach, collection } })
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
    customBlocks: () => readCustomBlocks(doc),
    conflicts: () => readConflicts(doc),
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

export type { CollectionChange, Copying, CopyStart, ContentsConflict, ContentsCreated, ContentsWhatIf, ReadChild, ReadCustomBlock, ReadDocument, ReadFolder, ReadTemplate }
export type { Online, OnlineChange, OnlineDone, OnlineRead, OnlineAnswer }
