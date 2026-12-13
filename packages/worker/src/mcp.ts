import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { fromBase64, NeedsAccepting, OperationError, toBase64, type RoomCall } from './agent'
import { canWrite, CollectionError, membership, nameOf, registerDocument, resolveRoomAccess, type Role, type RoomAccess } from './collections'
import { collectionChannel, type CollectionChange, type CollectionChannel, type ContentsConflict, type ContentsCreated, type ContentsWhatIf, type ReadDocument, type ReadFolder, type ReadTemplate } from '@mind-meld/core/collab/collection-channel'
import { changesOf, shownTitle, TITLE_MOST, UNSETTLED_CUSTOM_BLOCK } from '@mind-meld/core/collab/contents'
import type { Base } from '@mind-meld/core/lib/types'
import { BASES } from '@mind-meld/core/lib/types'
import type { CustomBlock } from '@mind-meld/core/collab/custom-blocks'
import { kindOf, type OnlineAnswer, type OnlineRead } from '@mind-meld/core/collab/online'
import type { CollectionHistoryPage } from '@mind-meld/core/collab/collection-history'
import { MOST_ONLINE, online, Refusal, removeDocument, type Runtime } from './online'
import { listRoomOf, isValidRoom } from './routing'
import { DOCUMENT_LIMIT } from '@mind-meld/core/collab/fullness'
import { TEMPLATES } from '@mind-meld/core/collab/templates'
import { writerName } from '@mind-meld/core/lib/writers'
import { RETENTION_MOST_DAYS } from './history'
import { RATES } from './limits'
import { namesOf } from './history-names'
import { carryCopy } from './copying'

/**
 * The tools an agent has, each acting as the account that authorised it. An
 * agent can do what that person can in each collection, apart from changing
 * their account settings, and reads and changes documents and collections
 * only through their channels, as the app does.
 *
 * Kept free of Worker-runtime imports: `rooms` is how a call reaches a room,
 * so the tools run against plain documents and a real SQLite database in tests.
 */
export interface AgentAccess {
  db: D1Database
  userId: string
  /** The address people open the app at, for links to what a tool made. */
  origin?: string
  rooms: (room: string, call: RoomCall) => Promise<unknown>
  /** What the online kind of a collection's channel reaches, for the account's agent. */
  runtime: Runtime
}

/** What the online kind reads of a collection, as the account reads it, its refusals said in words. */
async function readOnline<R extends OnlineRead>(access: AgentAccess, collectionId: string, read: R): Promise<OnlineAnswer<R>> {
  try {
    return await online(access.db, access.userId, access.runtime).read(collectionId, read)
  } catch (err) {
    if (err instanceof Refusal) throw new ToolError(err.reason)
    throw err
  }
}

/**
 * A refusal the agent is told about in words, so it can correct itself, with
 * what the changes would do where that is why. A room's refusal reaches the
 * online kind as one, which it takes as any refusal.
 */
export class ToolError extends OperationError {
  constructor(
    message: string,
    readonly consequences?: unknown[],
    reason?: string,
  ) {
    super(message, reason)
  }
}

const MB = 1024 * 1024

const READ_ONLY_DOCUMENT = 'This account can only read that document.'
const NO_COLLECTION = 'No such collection.'
const NO_DOCUMENT = 'No such document.'

function documentRoom(id: string): string {
  const room = `document_${id}`
  // A document nobody may open answers exactly like one that does not exist.
  if (!isValidRoom(room)) throw new ToolError(NO_DOCUMENT)
  return room
}

async function documentAccess(access: AgentAccess, id: string, write: boolean): Promise<{ room: string } & RoomAccess> {
  const room = documentRoom(id)
  const granted = await resolveRoomAccess(access.db, access.userId, room, null)
  if (!granted) throw new ToolError(NO_DOCUMENT)
  if (write && !canWrite(granted.role)) throw new ToolError(READ_ONLY_DOCUMENT)
  return { room, ...granted }
}

/** The people a person field may name: the collection's members, by account id. */
async function peopleOf(access: AgentAccess, collectionId: string): Promise<Record<string, string>> {
  const { members } = await readOnline(access, collectionId, { of: 'members' })
  return Object.fromEntries(members.map((member) => [member.userId, member.name]))
}

/**
 * A list of changes as a room takes it, with the people a person field may
 * name. A custom block is saved to a collection, so a change that places one is
 * handed what the collection holds.
 */
async function prepared(access: AgentAccess, collectionId: string, given: Record<string, unknown>[]): Promise<{ changes: Record<string, unknown>[]; people: Record<string, string> }> {
  const people = await peopleOf(access, collectionId)
  const changes = await Promise.all(
    given.map(async (change, at) => {
      if (change.op !== 'place_block' || typeof change.custom_block !== 'string') return change
      const from = typeof change.collection === 'string' ? change.collection : collectionId
      await collectionRole(access, from)
      const entry = (await access.rooms(listRoomOf(from), { call: 'read_contents', of: 'custom_blocks', id: change.custom_block })) as { id: string; version: string; customBlock?: unknown }
      if (entry.customBlock === undefined) throw new ToolError(`change ${at} (place_block): ${UNSETTLED_CUSTOM_BLOCK}`, undefined, UNSETTLED_CUSTOM_BLOCK)
      return { ...change, custom_block: entry.customBlock, from: { collection: from, block: entry.id, version: entry.version } }
    }),
  )
  return { changes, people }
}

async function collectionRole(access: AgentAccess, id: string): Promise<Role> {
  const member = await membership(access.db, access.userId, id)
  if (!member) throw new ToolError(NO_COLLECTION)
  return member.role
}

/**
 * The channel onto a collection as the account changes it: its list is a
 * room, a new document is registered against the collection before it is
 * listed, its starting contents are written in its own room, and what it
 * starts from is read in the rooms of documents the account may read. A
 * deleted document goes as it does from the app. Its online kind is carried
 * out as the account's (`online.ts`), which decides who may do what there.
 */
export function contentsOf(access: AgentAccess, collectionId: string, role: Role): CollectionChannel {
  const room = listRoomOf(collectionId)
  return collectionChannel(
    {
      whatIf: async (changes, prepared) => (await access.rooms(room, { call: 'change_contents', changes, prepared, what_if: true })) as ContentsWhatIf,
      make: async (changes, prepared, accepting) => (await access.rooms(room, { call: 'change_contents', changes, prepared, ...(accepting.confirm ? { confirm: true } : {}) })) as ContentsCreated[],
      templates: async () => (await access.rooms(room, { call: 'read_contents', of: 'templates' })) as ReadTemplate[],
    },
    {
      role,
      writer: access.userId,
      online: { reach: online(access.db, access.userId, access.runtime), collection: collectionId },
      beyond: {
        register: async (id, copying) => {
          const registered = await registerDocument(access.db, access.userId, documentRoom(id), collectionId)
          if (copying) return carryCopy(access.db, access.userId, access.rooms, id, registered, copying)
        },
        copy: async (source) => fromBase64((await access.rooms((await documentAccess(access, source, false)).room, { call: 'copy' })) as string),
        template: async (source) => (await access.rooms((await documentAccess(access, source, false)).room, { call: 'as_template' })) as { structure: string; base: Base },
        fill: {
          template: async (id, key) => {
            await access.rooms(documentRoom(id), { call: 'template', key })
          },
          structure: async (id, structure) => {
            await access.rooms(documentRoom(id), { call: 'fill_structure', structure })
          },
          contents: async (id, contents) => {
            await access.rooms(documentRoom(id), { call: 'fill_contents', contents: toBase64(contents) })
          },
        },
        remove: async (id) => {
          try {
            await removeDocument(access.db, access.userId, documentRoom(id), access.runtime)
          } catch (err) {
            // A document listed before it ever reached the server has no registration or storage to remove, as the app finds too.
            if (!(err instanceof CollectionError && err.status === 404)) throw err
          }
        },
      },
    },
  )
}

/** A refusal from a collection's channel or a room, said to the agent in words: `whole` for the message that places it in the list, or only why. */
function told(err: unknown, whole = true): unknown {
  if (err instanceof NeedsAccepting) return new ToolError(err.message, err.consequences)
  if (err instanceof ToolError) return err
  if (err instanceof OperationError) return new ToolError(whole ? err.message : err.reason)
  if (err instanceof CollectionError) return new ToolError(err.message)
  return err
}

/** Make one change to a collection that a tool asked for on its own, saying only why when it is refused. */
async function changeOne(access: AgentAccess, collectionId: string, role: Role, change: CollectionChange | { op: 'delete_collection' }, confirm = false): Promise<unknown[]> {
  try {
    return await contentsOf(access, collectionId, role).change([change] as CollectionChange[], { confirm })
  } catch (err) {
    throw told(err, false)
  }
}

function cleanName(name: string): string {
  const cleaned = name.trim()
  if (cleaned === '' || cleaned.length > TITLE_MOST) throw new ToolError(`A name is 1 to ${TITLE_MOST} characters.`)
  return cleaned
}

/** Where each document of a collection is filed, as the path of folder titles down to it. A folder whose place is unsettled starts its path, and one whose title is unsettled is called "Unsettled". */
function pathsOf(folders: ReadFolder[]): (id: string | null | undefined) => string | undefined {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  // The folders as read have already had any loop broken, so this walk ends.
  const path = (id: string | null | undefined): string[] => {
    const folder = id === null || id === undefined ? undefined : byId.get(id)
    return folder ? [...path(folder.parent), shownTitle(folder)] : []
  }
  return (id) => (path(id).length > 0 ? path(id).join(' / ') : undefined)
}

async function listed(access: AgentAccess, collectionId: string): Promise<{ documents: ReadDocument[]; folders: ReadFolder[]; conflicts?: ContentsConflict[] }> {
  return (await access.rooms(listRoomOf(collectionId), { call: 'read_contents', of: 'documents' })) as { documents: ReadDocument[]; folders: ReadFolder[]; conflicts?: ContentsConflict[] }
}

/** The documents of a collection as an agent reads them: each with the path of the folder it is filed in, if any, and the parts of it in conflict, which it is read without. */
function documentsListed({ documents, folders }: { documents: ReadDocument[]; folders: ReadFolder[] }) {
  const path = pathsOf(folders)
  return documents.map(({ id, title, icon, folder, unsettled }) => ({ id, title, icon, ...(path(folder) === undefined ? {} : { folder: path(folder) }), ...(unsettled ? { unsettled } : {}) }))
}

/** What saving a block named in an update list needs, read before the list is made. */
interface Lifted {
  at: number
  room: string
  block: string
  wired: Record<string, string>
  pieces: string[]
}

/**
 * An update list with each `save_custom_block` an agent sends, which names a block
 * of a document, made the change the channel takes: the block lifted from its
 * document, saved new or over the custom block `over` names. Lifting reads the
 * document and changes nothing.
 */
async function lifting(access: AgentAccess, collectionId: string, changes: Record<string, unknown>[]): Promise<{ changes: Record<string, unknown>[]; lifted: Lifted[] }> {
  const lifted: Lifted[] = []
  const list = listRoomOf(collectionId)
  const made = await Promise.all(
    changes.map(async (change, at) => {
      if (change.op !== 'save_custom_block') return change
      try {
        const { document, block, name, over, as } = change
        if (typeof document !== 'string') throw new ToolError('"document" is the id of the document the block is in.')
        if (typeof block !== 'string') throw new ToolError('"block" is the id of the block to save.')
        if (over !== undefined && typeof over !== 'string') throw new ToolError('"over" is the id of a custom block.')
        if (name !== undefined && typeof name !== 'string') throw new ToolError('"name" is what to call the custom block.')
        const { room } = await documentAccess(access, document, true)
        // Saved over another, it keeps what that one is called unless it is given a name.
        const called = name !== undefined ? cleanName(name) : over !== undefined ? ((await access.rooms(list, { call: 'read_contents', of: 'custom_blocks', id: over })) as { name?: string }).name : undefined
        const lift = (await access.rooms(room, { call: 'lift', block, ...(called ? { name: called } : {}), ...(over !== undefined ? { over: { collection: collectionId, block: over } } : {}) })) as { customBlock: CustomBlock; wired: Record<string, string>; pieces: string[] }
        lifted.push({ at, room, block, wired: lift.wired, pieces: lift.pieces })
        return over !== undefined ? { op: 'save_over_custom_block', custom_block: over, block: lift.customBlock } : { op: 'save_custom_block', block: lift.customBlock, ...(as === undefined ? {} : { as }) }
      } catch (err) {
        if (err instanceof OperationError) throw new ToolError(`change ${at} (save_custom_block): ${err.reason}`, undefined, err.reason)
        throw err
      }
    }),
  )
  return { changes: made, lifted }
}

/** The operations made only by create and delete, each refused in an update list with the tool that makes it. */
const ELSEWHERE: Record<string, string> = {
  add_document: 'A document is made with create, not in an update list.',
  delete_document: 'A document is deleted with delete, not in an update list.',
  delete_collection: 'A collection is deleted with delete, not in an update list.',
}

function madeElsewhere(changes: Record<string, unknown>[]): OperationError | null {
  for (const [at, change] of changes.entries()) {
    const why = typeof change.op === 'string' ? ELSEWHERE[change.op] : undefined
    if (why) return new OperationError(`change ${at} (${change.op as string}): ${why}`, why)
  }
  return null
}

/**
 * The channel onto a collection an update list goes to, with the list as it
 * takes it. Someone outside the collection is answered as if it were not
 * there, except for an online list: who may do what online, the joining and
 * declining of an invited account among it, is the online kind's to say.
 */
async function collectionList(access: AgentAccess, collectionId: string, given: Record<string, unknown>[]): Promise<{ channel: CollectionChannel; changes: Record<string, unknown>[]; lifted: Lifted[] }> {
  const member = await membership(access.db, access.userId, collectionId)
  let kind: ReturnType<typeof kindOf>
  try {
    kind = kindOf(changesOf(given))
  } catch (err) {
    throw told(err)
  }
  if (!member && kind !== 'online') throw new ToolError(NO_COLLECTION)
  const channel = contentsOf(access, collectionId, member?.role ?? 'reader')
  // A reader's list goes to the channel as it is, to be refused there.
  if (kind !== 'contents' || !member || !canWrite(member.role)) return { channel, changes: given, lifted: [] }
  return { channel, ...(await lifting(access, collectionId, given)) }
}

/**
 * What to call each writer a history names, by the id it records. A name
 * lookup that fails leaves each account unnamed, never taken for one that is gone.
 */
async function namesFor(access: AgentAccess, writers: string[]): Promise<Record<string, string>> {
  const ids = [...new Set(writers)]
  let people: Record<string, string> = {}
  let looked = true
  try {
    people = await namesOf(access.db, ids)
  } catch (err) {
    console.error('[mcp] could not name who wrote a history:', err)
    looked = false
  }
  return Object.fromEntries(ids.map((id) => [id, writerName(id, people, looked)]))
}

/** Every writer and account a page of a collection's history names. */
function namedIn(page: CollectionHistoryPage): string[] {
  return page.entries.flatMap((entry) => {
    if (entry.kind === 'contents') return [...entry.writers, ...entry.differences.flatMap((each) => ('candidates' in each ? each.candidates.map((candidate) => candidate.by) : []))]
    const each = [entry.writer]
    if ('member' in entry) each.push(entry.member)
    if ('invited' in entry && 'member' in entry.invited) each.push(entry.invited.member)
    return each
  })
}

/**
 * An answer with each candidate of a conflict named, beside the writer id the
 * room recorded: a conflict's candidates sit in a list under `candidates`, and
 * a record's under its `conflicts`, by field.
 */
async function named(access: AgentAccess, answer: unknown): Promise<unknown> {
  const candidates: { by: string; name?: string }[] = []
  const isCandidate = (each: unknown): each is { by: string } => typeof each === 'object' && each !== null && typeof (each as { by?: unknown }).by === 'string'
  const walk = (node: unknown, key: string | null): void => {
    if (Array.isArray(node)) {
      if (key === 'candidates') candidates.push(...node.filter(isCandidate))
      else for (const each of node) walk(each, null)
    } else if (typeof node === 'object' && node !== null) {
      for (const [inner, value] of Object.entries(node)) {
        if (key === 'conflicts' && Array.isArray(value)) walk(value, 'candidates')
        else walk(value, inner)
      }
    }
  }
  walk(answer, null)
  if (candidates.length === 0) return answer
  const names = await namesFor(access, candidates.map((each) => each.by))
  for (const each of candidates) each.name = names[each.by]!
  return answer
}

/** A collection's custom blocks as listed, each saver of one that holds code named as they are called now. */
async function customBlocks(access: AgentAccess, collectionId: string): Promise<unknown[]> {
  const listed = (await access.rooms(listRoomOf(collectionId), { call: 'read_contents', of: 'custom_blocks' })) as { saver?: { by: string; name?: string } }[]
  const savers = listed.flatMap((each) => (each.saver ? [each.saver] : []))
  if (savers.length === 0) return listed
  const names = await namesFor(access, savers.map((each) => each.by))
  for (const each of savers) each.name = names[each.by]!
  return listed
}

const version = z.number().optional().describe('A version, as read with history gives them, to read the document as it stood then.')

const CHANGES =
  'The changes, made in order, all or none. Each is { "op": name, ...fields }. Call guide for the operations and their fields before the first change of a kind you have not made yet.'

const HOW_CHANGES_WORK = `A list of changes goes to update with either a document's id or a collection's, and acts inside that one document or collection. All of the changes in one call are made or none: the first that cannot be made stops the list and nothing is changed. A change that creates something may carry "as": "name", and later changes in the same list refer to what it made as "@name" wherever an id goes. A call whose changes do more than they name makes nothing and answers with every such consequence under "consequences", each with "change", its position in the list from 0, and what it would do: in a document, deleting a table, field, choice or block, always; deleting a record that takes records belonging to it or empties references to it; changing a field so that values no longer fit its kind, references keep only their first record or point into a table it no longer points at, or its rules flag values they did not; stopping a calculated field or leaving a block lacking what it uses; replacing a placed copy, losing what was changed in it; in a collection, deleting a custom template or a custom block, keeping less history, discarding a document's history, or the last editor leaving. Each is measured after the changes before it in the list. Repeat the same call with "confirm": true once all of it is meant. A document holds at most ${DOCUMENT_LIMIT / MB} MB, and read with its id answers how full it is. While a document is full, or its collection stores all it may, only removals are made: deleting a record, field, table, block, choice or link, clearing a schedule's outcome, setting values to null, and clearing text or cutting words from it. Any other change is refused with the reason, and so is a list that would take a document past its limit, whole. A list for a collection holds changes to its contents (guide collection) or online changes (guide online), never both. To test a list without making it, send it to whatif, which takes the same changes, makes nothing and answers whether update would refuse it and why, what it would do beyond what it names, that it would change nothing, or what it would create; send it to update to make it.`

/** What each kind of change takes, given to an agent when it asks and not before. */
const REFERENCE = {
  structure: `Tables, fields and choices. A document keeps its records in tables: one table for each kind of thing it keeps track of, tied together by reference fields. Every field and every record belongs to exactly one table.
- add_table { name }, change_table { table, name }, delete_table { table } which removes its fields and records too.
- add_field { table, name, kind, target?, several?, listed?, owned?, choices?, hidden?, unique?, calc? } kind is one of text, number, checkbox, date, choice, richtext, link, document, schedule, counter, calculated, person, reference. table is the id of the table whose records get the field. A reference field holds one record of a table: target is that table's id, its own included. With several true it holds any number of them, each a link (tasks and the people assigned to them); a table between the two is only for a link that needs fields of its own. Setting several back to false keeps the first each record pointed at and removes the rest. With listed true, the page of the record it points at shows a list of the records pointing there (a restaurant's page lists its orders); nothing is listed otherwise. With owned true its record belongs to the record it points at and delete_record on that one deletes it too, at every depth (an order goes with its restaurant); otherwise deleting what it points at only leaves the field empty. An owned field that holds several deletes its record once the last record it points at is deleted. There is no field that holds a list of records: what a record has many of is a table of its own with an owned reference back (each order belongs to a restaurant). choices is a list of names for a choice field.
- change_field { field, name?, kind?, index?, target?, several?, listed?, owned?, hidden?, unique?, calc? } index is its position among its sibling fields, from 0. kind changes a field between text, number, checkbox, date, link and choice: values that read as the new kind are converted, and the rest are no longer values of the record but stay stored, listed under unfit when records are read, until set_values writes or clears that field. required (a value is expected), description (what the field is for), default (the value a new record starts with, null for none) and limits ({ min?, max? } on a number, { minLength?, maxLength?, pattern? } on text, null for none) are rules: a value that breaks one is flagged to whoever reads it and never refused. add_field takes them too. calc is { over, sum } on a calculated field: over is a reference field, in any table, that points at this field's records, and each record then shows how many point at it (a restaurant's count of orders), or with sum, a number field of those records, their total.
- delete_field { field } removes the field and every value in it.
- add_choice { field, name }, rename_choice { choice, name }, delete_choice { choice }
- name_records_by { of, field } says which text field the records of a table are called by wherever one is referred to: in a reference, a breadcrumb, a conflict or history. of is the table's id. Without it they are called by their first text field. read gives the field in use as "nameBy".
- settle_conflict { map, id, key, value } says which value holds where read lists a conflict of a document: an entry of its conflicts, each { map, id, key, standing?, candidates: [{ value, by, name }] }, is a name, part of a configuration or a place that users set at the same time without seeing each other's change. Configuration in conflict takes no effect until it is settled: the field or table reads as if it were not set, leaves it out of its structure and lists it under its "unsettled", so a field is not hidden, required, unique, limited, described, owned or unlisted by it, a new record gets no default from it, a calculation whose source is in conflict has no value on any record, and a table whose naming field is in conflict has no nameBy and every record's name is unsettled. Writing that part of the configuration with change_field or name_records_by settles it too. A name, a type, what a reference points at, whether it holds several, and a position stand as combining the changes left them meanwhile, and standing is that value. value must be one of the candidates' values. A conflict over a record's own value is on the record instead, listed under its conflicts when records are read, and is settled with settle_conflict { record, field, value }, value one of that field's candidates, or by writing the field with set_values.`,
  blocks: `Blocks: everything a document shows of its tables. Copying a block and placing a custom one are under custom_blocks, and a block with a script of its own under code.
- add_block { block, in?, index?, id? }, change_block { block, set }, move_block { block, in?, index? }, delete_block { block } keep the document's blocks. A block is one thing the document shows, stored on its own and naming the block it sits in. Blocks are everything a document shows: one that holds none shows nothing. read with full lists them under "blocks" from the top down, each before what it holds, with "in" the block it sits in (null: the top of the document). add_block answers the new block's id; give "id" to choose it, which is how a block names one made later in the same list. "in" is the block to put it inside, "index" its place among the blocks there, from 0, and without it the block goes last. change_block sets only the parts of its configuration given in "set" and clears one given as null; a block keeps its kind. move_block with "in" null puts a block at the top. delete_block removes a block with everything inside it, and a row that opened any of them then opens nothing. block is one of:
  { kind: "table", name?, of, fields, through?, opens?, nestBy?, children?, aggregates?, search?, readOnly?, filters?, sort?, groupBy? } records of the table "of" as rows of cells edited in place. fields is "all", every field the table has with new ones included, or a list of field ids in the order shown. With nestBy it shows one level at a time, the top first, and filters, sort, groupBy and aggregates apply to the level on show. Each row has a button that shows the records under it in the same table, under a trail that leads back up. children is the heading of a column that takes that button's place and counts the records under each row; it is never needed to reach them.
  { kind: "list", name?, of, fields, through?, opens?, nestBy?, tick?, numbering?, emptyGroups?, search?, readOnly?, filters?, sort?, groupBy? } a line for each record, the first field what it is called. The line's fields are edited where they are, and opens adds a button to the line that opens it. A line is added by typing what it is called. tick is a checkbox field drawn as a box at the start of each line, which makes the list a checklist. With nestBy each line stands indented under the one it points at, the whole tree at once, and is moved in and out by indenting, outdenting or dragging. numbering numbers the lines by where they stand: a list of { style, joined? } for each depth from the top, the last serving every deeper one, with style one of "1", "A", "a", "I", "i", "none" and joined true putting the number of the line above before it (1.2.3). An outline is a list with nestBy and numbering. With groupBy there is a line for each group instead.
  { kind: "upcoming", name?, of, field, days?, through?, opens?, readOnly?, filters? } what is coming for the records of the table "of" by its schedule field "field": the occurrence due now for each record, overdue or not, and the ones its pattern yields over the next days (60 unless given), soonest first. The occurrence due now is marked done from its line unless readOnly. filters say which records it covers, through narrows it as it does a table, and opens is a record block of the same table at the top of the document that a line opens. It has no sort or groupBy: it is in date order. read with that block reads the records that have a schedule there, each with what is due.
  { kind: "record", name?, of } lays out one record of the table "of": the blocks inside it are handed that record. At the top of the document it is a page a row opens.
  { kind: "field", field, readOnly? } one field of the record it is handed, so it sits inside a record block of that field's table, straight in it or inside a stack, tabs or columns there.
  { kind: "text", name?, editable?, plain? } formatted text of its own. editable true lets users type into it while using the document; without it, it is fixed wording.
  { kind: "stack", name?, heading? } the blocks inside it one under another, under the heading. { kind: "tabs", name?, heading? } the blocks inside it one at a time, each tab called by its block's name. { kind: "columns", name?, heading? } the blocks inside it side by side, each as wide as the others, and one under another on a narrow screen.
  A stack, tabs, columns or record block passes on the record it was handed, and may carry filters, sort and groupBy that reach the tables and lists inside it, as a query run on another's results; of these an upcoming block takes the filters. through, on a table or list inside a block that hands it a record, is a reference field of its own table: it then shows only the records pointing at that record through it, and a record added there points at it too. opens is the id of a block at the top of the document that a row opens: a record block of the same table, handed the row's record, or on a grouped list a table or list of the same table, narrowed to the group. Opening is a button added to the row, and what the row shows stays edited where it is. Without opens a row opens nothing. A list of changes that makes a row open a block that does not exist is refused, and a row already opening one, as combining users' changes can leave it, is left for a user to settle: read with full marks its block opensMissing true, and change_block setting opens to another block or null settles it. nestBy is a reference field of the block's table that points at that same table and holds one record: each record is then drawn under the one it points at. Nothing about the table nests it, and another block may show the same records flat or nested by another field. Records that point at each other in a circle are drawn once, with a pointer back where the circle closes. filters is [{ field, test, value? }] with test one of empty, filled, contains, is, isNot, below, above, and keeps only records that pass every one. sort is [{ field, descending }], each key ordering within the one before, and is the order the records are always drawn in, in place of the order set by hand. groupBy is a list of field ids whose values gather the records, each within the one before: under headings on a table, and on a list as a line for each group, where a field the list is not grouped by shows that field of every record in the group. emptyGroups true keeps the line of a group whose records the filters all leave out. aggregates, on a table, is [{ field, kind }] with kind one of sum, count, average, min, max, each shown under each group and under everything shown: count is of the records holding anything in the field and the rest read number fields. search true puts a box above the records that narrows them to those holding what is typed. readOnly true makes the block only show: nothing in it can be changed and no record added. A stack, tabs or record block skips any filter, sort or group on a field the records of a block inside it lack, and a block a row opens is not inside the block the row is on and takes nothing from it. Inside a record or stack, a table or list stands under its name. The document opens on the first block at its top that no row opens and is not a record block, and offers the others like it in its menu; the first is called Default until it is named. Example, orders under their restaurant: add_block { id: "places", block: { kind: "list", name: "Restaurants", of: restaurants, fields: [name], opens: "place" } }, add_block { id: "place", block: { kind: "record", of: restaurants } }, add_block { in: "place", block: { kind: "field", field: name } }, add_block { in: "place", block: { kind: "table", name: "Orders", of: orders, through: order's restaurant field, fields: "all" } }.`,
  custom_blocks: `Copies of blocks, and custom blocks: blocks saved to a collection to be placed again.
- duplicate_block { block } places a second copy of a block beside it, with the blocks inside it and those its rows open, wired to the same tables and fields. place_block { custom_block, collection?, filling?, make?, unwired?, in?, index?, replace? } places a copy of a custom block: custom_block is its id, as read with a collection and custom_blocks lists them, and collection the collection it is saved to, the document's own when left out. A block is saved to a collection with save_custom_block, a change to the collection (guide collection). A person's own Private collection holds the custom blocks saved for them alone. A custom block that holds a coded block is listed by read with custom_blocks with code true and saver { by, name }: by is the writer id Mind Meld recorded sending what it holds now, as read with history gives writers (guide history), and name is what to call it today, "Unknown" where nobody was recorded. Its copy says so where it is placed. A custom block holds no data and names no table or field: each it needs is a slot, a table slot such as "t1" and its field slots such as "t1.f1". Slots are filled unasked by the table of the same name, or the only table with every field the slot needs, and its fields of the same name and kind. filling { slot: id } says the rest, or anything else. make lists slots to make something for instead: a table slot gets a new table with every field it needs, a field slot a new field in the table that fills its table slot. The change is refused, saying which, while a slot is neither filled nor made, unless unwired is true: the copy is then placed lacking those, its blocks that name them show nothing but what they lack, and read with full lists that under each such block as "lacks". Placing it again with replace, filled or made, wires it. replace is the id of a copy placed earlier from the same custom block, which the newer version takes the place of, wired as the copy was. Both answer the id of the new copy's own block.
- set_origin { block, origin } records which custom block a block is a copy of, which is what offers it the newer version once that is saved over: origin is { collection, block, version, filling, pieces }, with filling { slot: id } and pieces the ids of the copy's blocks, its own first. Saving a block with save_custom_block already records this for the block saved.`,
  code: `Coded blocks: a block with markup and a script of its own, for what no other block shows, such as a chart, a board or a calculator. It is added, changed, moved and deleted as any block is (see blocks).
  { kind: "code", name?, uses?, html?, script?, readOnly? } uses is { name: { table, fields?: { name: field id } } }: the tables its script reaches and the fields of each, under the names the script calls them. A name is letters, digits and _, not starting with a digit. The script is told of nothing else in the document, so wire every field it shows or sets. change_block sets uses whole. html is the markup shown before the script draws and script is JavaScript, each at most 100000 characters. readOnly true leaves the script able to read and unable to change.
- Where it runs: apart from the app, in a worker of its own. There is no document, window, network, import or storage there, and nothing of the page around the block. The script is the body of an async function, so it may await at its top, and is handed three things: data, render and on. If it throws, the block stops and shows the message.
- data.tables is { name: { name, fields: { name: { name, kind, choices?, target?, several? } } } } by the names in uses: the inner name is what users call the table or field, choices is [{ id, name }], and target is the name in uses of the table a reference field points at, when that table is wired too. data.record is the id of the record the block is handed inside a record block, or null. data.readOnly is true where nothing can be changed: the block is readOnly, the reader cannot change the document, or it is being edited or looked at in history.
- await data.read(table name) answers every record of that table, each { id, values, due?, outcomes?, unfit?, conflicts? (each field's candidates { value, by, name }) } keyed by the field names in uses, with values in the forms read gives them.
- await data.change(change or [changes]) makes changes to records, all or none, and answers [{ change, as?, id }] for what they created. The changes are those of the records topic with table and field names from uses in place of ids: adding, setting, moving and deleting records, counting, adding and removing a link, and schedule outcomes. A record id is still a record id. Anything else is refused, as is a record of a table that is not wired, and the promise rejects with an Error saying why. A script cannot accept what its changes do beyond what they name, such as a delete that takes other records with it: the person in front of the block is asked, and the promise rejects if they decline.
- data.watch(fn) calls fn after anybody changes the document, the script included. Read again and draw again there.
- render(html, selector?) draws markup in the block, or inside the one element the selector finds, replacing what was there. Markup keeps structure, text, tables, form controls, inline style, <style> and SVG. Scripts, frames, forms, on... attributes and anything loaded from an address are taken out: a picture is an img or SVG image with a data: address, and a link leads nowhere, so hear its click with on. The block is as wide as its place and as tall as what is drawn.
- on(type, selector, handler) hears type on any element matching selector, drawn now or later. type is one of click, dblclick, input, change, keydown, keyup, pointerdown, pointerup, pointermove, focusin, focusout. handler gets { type, target, inputs, key?, x?, y?, shift, ctrl, alt, meta }: target is the matched element as { id, name, value?, checked?, data } with its data- attributes under data, and inputs is what every control with a name holds, by name. Put a record's id in data-id to know which row was acted on.
- Example of such a block, tasks counted by status with a box that adds one: { kind: "code", name: "Tally", uses: { tasks: { table: tasks table id, fields: { title: its name field id, status: its choice field id } } }, html: "<ul id=tally></ul><input name=title><button id=add>Add</button>", script: "const draw = async () => { const rows = await data.read('tasks'); render(data.tables.tasks.fields.status.choices.map((c) => '<li>' + c.name + ': ' + rows.filter((r) => r.values.status === c.id).length + '</li>').join(''), '#tally') }; on('click', '#add', (e) => data.change({ op: 'add_record', table: 'tasks', values: { title: e.inputs.title } })); data.watch(draw); await draw()" }. Text from records goes into markup as markup, so replace & and < in it first.`,
  records: `Records:
- add_record { table, values? } table is the id of the table the record is added to.
- set_values { record, values } values is { field id: value }. null clears a value. Writing a field settles a conflict on it: a record read with conflicts { field id: [{ value, by, name }] } has fields that users set at the same time without seeing each other's value, where none of the values stands until one is written. In every conflict, by is the writer id Mind Meld recorded setting that value, as read with history gives writers (guide history), and name is what to call it today, "Unknown" where nobody was recorded. text: string, which may run over several lines. number: number. checkbox: boolean. date: "YYYY-MM-DD". choice: a choice id, from read with full. link: an http(s) address. document: "document_" followed by a document id. person: an account id from read with members, or of someone the document already names who has since left. reference: the id of a record of the field's target, or where the field holds several, the list of every id it points at, in order. richtext: Markdown, replacing the whole text. schedule: { start: "YYYY-MM-DD", repeat, until?, time?: "HH:MM", zone?: IANA zone } where repeat is { kind: "none" } | { kind: "daily" | "monthly" | "yearly", every } | { kind: "weekly", every, days: [0-6, Sunday is 0] } | { kind: "after", every, unit: "day" | "week" | "month" | "year" }.
- move_record { record, index, among?, nestBy? } index is its position among all the records of its table, from 0. With among, a list of record ids, it is its position among those: the rows of a block as it shows them, top to bottom, so the records the block does not show keep their places around it. A record is put beneath another by setting the reference field its block nests by, with set_values (null for the top). With among and nestBy, that field, the record takes the place of the row it lands on, under whatever that row is under, and the records under it come along.
- delete_record { record } removes it and every record owned by it, at every depth.
- count { record, field, by } adds to a counter field.
- add_link { field, from, to, index? }, move_link { field, from, to, index }, remove_link { field, from, to } add, place and remove one record a reference field that holds several points at: from is the record holding the field, to the record pointed at.
- set_outcome { record, field, scheduled, state, on?, movedTo? } records what happened to the occurrence of a schedule that falls on the date "scheduled": state is done, skipped or open. clear_outcome { record, field, scheduled } forgets it.`,
  text: `Text: a record's richtext field, named by record and field, or a text block's own words, named by block in their place. A text or markdown document is one text block, and read with that block reads it.
- edit_text { record, field, find, replace } or { block, find, replace } replaces the one place the Markdown "find" occurs. Prefer this for small edits.
- write_text { record, field, markdown, base? } or { block, markdown, base? } stores new Markdown. Pass as "base" the Markdown you read before editing, so only the parts you changed are touched and other users' typing elsewhere is kept; the write is refused if they changed the same part, and you should read the text again.`,
  reading: `Reading a document, with read and its id, and finding records in it with search. Nothing here is a change.
- read with a document alone answers its title, icon and collection, under tables each table with its fields by id, name and kind, and its naming field as nameBy, and under blocks an outline of the blocks it shows, each with its id, kind, name and the block it is in. A reference field's target is the table it points into. A field or table lists under "unsettled" the parts of its configuration that are in conflict, which take no effect until settled and are absent from its structure: settle_conflict in the structure topic says more. Anything in conflict is under "conflicts". Read as the document is now, it says under "size" how full it is: { bytes, limit, full }, bytes being what its contents take and full true once they reach the limit, after which it takes only removals. With full it gives instead every detail: the ids of each choice, the other details of a field, and each block's configuration under "blocks".
- With table, block or record it answers a page of records, each with all its values keyed by field id, with "total" and, when there are more, "next" to pass as cursor; limit is how many to a page, 50 unless given and at most 200. With table, that table's records. With block, what that table or list block shows: the records passing its filters and those of the blocks around it, in its order, with only the fields it shows, and for a text block its words as { text } in Markdown. With record, that one record and, under "referring" for each reference field pointing at it, the id and name of the first records there.
- In values, rich text is Markdown, a reference that holds several is the ids it points at, and a schedule is its pattern, with "due" giving its next open date. The records topic says what form each kind of value takes.
- A value in conflict has no value until it is settled, and nothing worked out from it has one either. A record lists under "unsettled" the ids of its fields with no value for that reason, each absent from values: a field in conflict, whose candidates are under "conflicts", each { value, by, name } as set_values in the records topic says, and a calculated field that counts or adds up a value in conflict, or records whose reference in conflict could settle on this one. A record named by a field that is unsettled has "nameUnsettled": true, and its name is "Unsettled". A block or a list under "referring" reads apart, under "unplaced", the records it cannot place: those whose reference to the record handed, value a filter tests, value it sorts by or schedule is unsettled. A filter places a record whose candidates all pass, and leaves out one whose candidates all fail. unplaced is not paged and not counted in total.
- version, from read with history, reads the document alone, with full, or with table, block or record as it stood then.
- search with words and a document answers a page of the records holding every word among their values, case ignored, each { id, table, name, matched }: matched is the fields a word was found in. A value is looked through as the app shows it, a choice, a person or a record referred to by name. A checkbox, a schedule and a document's address hold no words, and a value in conflict matches none of its candidates.`,
  history: `Reading the past, with read and history, and putting it back with update.
- read with a document and history true answers with sessions, newest first: stretches of work with less than an hour of quiet inside them, each { from, to, by, structure, steps }, and a page counts steps, so a session can run on into the next page. Steps: each is { version, from, to, by, structure, seen? }. by is the writer ids of who made it: an account id for a person, "agent:" before an account id for that person's agent, "agent" for an agent acting for nobody, "system" for Mind Meld itself flagging values users set without seeing each other's, and "unknown" when nobody can be told. The answer's names gives, for each id in the page, what to call it as it is called today: the person's name, "Agent of" and their name, "Deleted account" or "Agent of deleted account" for an account that is gone, "An agent", "Mind Meld" or "Unknown". It names former members of the collection too. seen is what its author had on screen as they made it, { block?, record?, where? }: the block the document was open on, the record it was opened on and the values its records were narrowed to. It is missing where Mind Meld was not told, as for an agent's change or one made offline. One user's changes to one field are one step, as is a single change made to several places at once, and older steps are combined a day at a time. structure is true when fields, choices or tables changed in the step rather than records only. "oldest" is the earliest state still kept, itself a version. History is kept for a number of days that a collection's editors set, or else that the person who created the document set as their default.
- read with a collection and history true answers the collection's history, newest first, a page at a time: every change to its contents and every change made to it online, each with who made it and when, as "entries". Every member reads it, and nothing in it can be restored. Each entry has kind. kind "contents" is a step of its contents, { version, from, at, writers, differences }: at is when Mind Meld stored it, which for a change made offline is when it arrived; a step older than the detailed history is a whole day's changes from from, by everyone who made them, as what the day changed overall. Each difference is { thing, id, name, change }, thing one of document, folder, template or block, name what it was called, "Unsettled" while that was in conflict, as is a folder's title in a place, and change one of: added, with after; deleted, with before, each { name, icon?, place? }; renamed and icon, with before and after; moved, with before and after, each a place { folder, title }, both null at the top of the collection; reordered, with place and between, the names either side of it there, null at an end; saved_over, with the custom block's name before and after; left, with before and to, and arrived, with after and from, for what a move to or from another collection took out or brought in, to and from being { id, name? }, named only where this account is a member of it; conflict_kept, with part and candidates [{ value, by }], where users changed one thing at the same time without seeing each other's change; conflict_settled, with part, candidates and kept, the candidate that stands. kind "online" is a change made online as the collection records it, { id, at, writer, op } and what it changed, "was" beside what replaced it: op one of make_collection, rename_collection, keep_history, invite, change_invite_role, cancel_invite, join, decline, change_role, remove_member, move_document_to and move_folder_to. member is an account id; invited is { member } once someone joined by the invite, and until then { invite }, with email only for the account that sent it while it waits; a move lists its documents and folders by id, with titles, what each was called here. names gives what to call each writer id and account id of the page, as for a document's steps. next, while older entries remain, is the cursor of the next page. An answer of changed true says the history was thinned since the page before: read it again without cursor, from the newest. History is kept for as many days as the collection keeps its documents' history.
- Pass a version to read with the document, alone, with full, or with table, block or record, to read the document as it stood after that step. The version just before a step with structure true shows the old structure with the data that was in it, which is what to read when moving changes made against the old structure into the new one.
- Four changes put back what a version held, each made with update like any other and recorded in history as one change on top of everything since, by you as the person's agent. version is a number: a step's version from read with history, or the number it gives as oldest, and it means the document as it stood after that step, or the oldest state kept. To undo what a step did, restore from the version before it, which is the step listed after it in the history (it is older), or the oldest number for the first step kept. A version older than what history keeps, or one that never was, is refused. A restore that finds the document already as the version had it changes nothing.
- restore_version { version } makes the whole document, its structure and everything in it, what it was at that version, and history marks the step as restoring it. It is refused for the oldest number, the state no step made.
- restore_record { version, record } brings back a record the version held, with the records that belonged to it. It is refused when the version does not hold it, while it is in the document, or when its table has since been removed.
- restore_field { version, record, field } puts one field of one record back the way the version had it. It is refused when the record has since been deleted, the field removed or made a different kind, or the choice or record it held has since been deleted.
- restore_removed_field { version, field } brings back a field the version held, with its choices and what each record still in the document held in it. It is refused when the version does not hold it, while it is in the document, or when its table has since been removed.
- read with a document and lost true answers under "lost" the places where combining users' changes lost something, each { kind, version, at, where, kept?, dropped, reason? }. kind "conflict": two users set the same value without seeing each other's; kept is the value left stored and dropped the other, each { by, value }, by a writer id named under names as for steps; on a record's field both stay flagged under the record's conflicts until a user writes the field. kind "late": a value written, usually offline, into something deleted meanwhile; with reason "removed" its record or entry was gone and the value was discarded, and with reason "no field" its field was gone and the value is stored where nothing shows it. where is { map, id, key }: the map ("records", "fields" and so on), the id of the entry in it and the key written, which for a record is a field id; null when that could not be told. version is the step the change arrived in: read the version before it to see what the value was written against.`,
  collection: `A collection's contents: the folders its documents are filed in, what each document is called and where it sits, and the custom templates and custom blocks saved to it. Each is a change in an update list given the collection's id, and read with that id shows them. Making a document, new, from a template or as a copy, is create, and deleting one is delete: neither goes in a list. Who can reach the collection and what it keeps are online changes (guide online), and a list holds changes of one kind only. An account that can only read the collection can make none of these.
- change_document { document, title?, icon?, base? } renames a document, gives it another icon, or says which plain kind it is a version of, base one of ${BASES.join(', ')}. A title is 1 to ${TITLE_MOST} characters.
- move_document { document, in?, index? } in is a folder's id, null for the top of the collection; without in it stays in the folder it is in. index is its place there, from 0, and without it it goes last.
- add_folder { title, in?, index? } makes a folder and answers its id. change_folder { folder, title } renames one, move_folder { folder, in?, index? } moves it with everything in it, never into itself or a folder inside it, and delete_folder { folder } removes it, what was inside moving up to where it was. Deleting a folder, like moving it to another collection, is refused while a conflict over where something sits leaves it unsettled whether that thing is inside the folder, until where it sits is settled. read with the collection lists its folders with their ids.
- save_custom_template { document, title? } offers the tables, fields, choices and blocks of one of the collection's documents, none of its records, to everyone in the collection as a custom template, called by the document's title unless given one. create with its id as template starts a document from it, and read with templates lists every template the collection can use, the system's and its custom ones. delete_custom_template { custom_template } removes a custom template, and needs confirm.
- save_custom_block { document, block, name?, over? } saves a block of a document, with the blocks inside it and those its rows open, to the collection, to be placed again as a custom block (guide custom_blocks): block is the block's id in the document, which then records that it is a copy of what was saved. It is called by name, or else by the block's own name. With over, the id of a custom block, it replaces that one instead, keeping what it is called unless given a name, and the copies placed from it then offer the newer version. A custom block holds no data and names no table or field: read with custom_blocks lists each with the slots it needs. change_custom_block { custom_block, name } renames one, a name being 1 to ${TITLE_MOST} characters: its copies are not offered a newer version by it, and who saved it stays who saved what it holds. delete_custom_block { custom_block } removes one, and needs confirm.
- A change that makes a folder, a custom template or a custom block may carry "as": "name", and later changes in the same list refer to it as "@name".
- read with the collection lists under "conflicts" what users changed in its contents at the same time without seeing each other's change: each { map, id, key, candidates: [{ value, by, name }] }, where map is "documents", "folders", "templates" or "blocks", id the id of the one in conflict, and key what of it: a title, an icon, the folder it is in ("folder" for a document, "parent" for a folder, null being the top of the collection), its place among what is there ("order"), a custom block's name ("name"), or what it holds ("block", JSON of the block without its name). by is the writer id Mind Meld recorded writing each candidate (guide history), name what to call it today. A part in conflict has no value until one candidate is kept: the thing is read without it and lists it under its "unsettled". A document is read without its title, its icon or, where its place is in conflict, its folder, listing "title", "icon" or "folder" and "order"; a folder without its title or its place, listing "title" or "parent" and "order", and its path, and the path of each document in it, starts at it; a folder whose title is unsettled is called "Unsettled" in every path; a custom template without its title, icon or structure; a custom block, read with custom_blocks, without its name, listing "name", or without what it holds, listing "needs", and then also without code. A custom block whose name alone is in conflict can still be placed; one whose block is in conflict cannot, nor can a custom template in conflict be started from: the change is refused until one is kept. One candidate is kept with settle_conflict, sent in the collection's update list with map, id, key and value as for a document's (guide structure), value one of its candidates' values. Writing the place settles it too: change_document or change_folder for a title or an icon, move_document or move_folder for where it sits, change_custom_block for a custom block's name, and save_custom_block with over for what it holds, and for its name where it gives it another. Keeping either part of where something sits settles both. Two users who settle one conflict two ways without seeing each other's are themselves in conflict. A document made as a copy of one whose title or icon is in conflict is in conflict over it too, each candidate's title given " copy" as the copy's title is, unless create gives the copy a title or icon of its own.`,
  online: `Who can reach a collection and what it keeps: changes made at once on the server, never offline, each in an update list given the collection's id. A list holds these or the collection's contents (guide collection), never both, and at most ${MOST_ONLINE} of these. Each needs the account to be an editor of the collection, except joining, declining and leaving it. The Private collection cannot be renamed, shared, left or deleted. A change that replaces a value carries "was", the value it expects to replace, as a read gave it: the name, the number of days, or the role. Without it, or where someone has changed the value since, the change is refused and says what the value is now.
- rename_collection { name, was }
- keep_history { days, was } is how many days every document in the collection keeps its history, from 0 to ${RETENTION_MOST_DAYS}. Fewer than now discards what is older for everyone, and needs confirm. read with history_days says how many it keeps now.
- invite { email, role } invites an address, role editor or reader, which then joins or declines. Inviting it again leaves the role it offers as it is. Inviting someone already a member changes nothing and answers the same. An account invites at most ${RATES.invite.max} people a day.
- cancel_invite { invite } withdraws a waiting invite and change_invite_role { invite, role, was } changes the role it offers, whoever sent it: invite is its id, as read with members lists the invites, which shows an invite's address only to whoever invited it.
- change_role { member, role, was } member is an account id, as read with members lists them. A collection keeps at least one editor.
- remove_member { member } takes a member out. Removing this account is leaving, which is sent on its own; where this account is the last editor, leaving deletes the collection with every document in it, and needs confirm.
- join { } and decline { } accept or turn down this account's invite to the collection, read with no id listing the invites waiting for it. Each is sent on its own.
- move_document_to { document, collection } moves a document to another collection, given by its id, keeping the document's id and everything in it. move_folder_to { folder, collection } moves a folder with every folder and document under it. The account edits both collections. What is in conflict over a title, an icon or a name of what moves goes with it, as it is, and so does a conflict over where something sits whose every candidate is inside the folder that moves. A folder is refused while a conflict over where something sits leaves it unsettled whether that thing is inside it, until where it sits is settled. What moves goes last at the top of the collection it goes to, which settles any conflict over where it sat.
- discard_history { document, before } discards the history a document made before an instant, in milliseconds since 1970 began in UTC, and needs confirm. read with history_sizes and the document's id says what discarding before each day frees. Where it answers underway, the same change sent again carries out more.
- Deleting the collection is delete, not a change in a list.
- The answer has one entry for each change, { change, op }, with more where there is more to say: keep_history the days kept, remove_member deleted true where the collection went, a move the documents as they are now listed where they went, discard_history storedBefore and storedAfter.`,
}

export const TOPICS = Object.keys(REFERENCE) as [keyof typeof REFERENCE, ...(keyof typeof REFERENCE)[]]

interface Tool<Input extends z.ZodType> {
  name: string
  title: string
  description: string
  input: Input
  readOnly: boolean
  /** For a tool that changes something: whether it may delete or overwrite what is there. */
  destructive?: boolean
  // Declared as a method so tools with different inputs fit in one list.
  run(access: AgentAccess, args: z.infer<Input>): Promise<unknown>
}

const tool = <Input extends z.ZodType>(definition: Tool<Input>) => definition

const collectionId = z.string().describe('A collection id, from read or search.')
const documentId = z.string().describe('A document id, from read with a collection, or search.')
const limit = z.number().int().min(1).max(200).optional().describe('How many to a page: 50 when left out.')
const cursor = z.string().optional().describe('The "next" of the page before.')

/** What `read` reads further at each level, named in its answer at that level. */
export const MORE = {
  account: {
    collection: 'a collection id: its documents and folders, what is in conflict, and how many members, invites, custom blocks and custom templates it has',
    document: 'a document id: its tables, fields, blocks in outline, conflicts and how full it is',
  },
  collection: {
    members: 'true: its members and the invites waiting',
    custom_blocks: 'true: its custom blocks, each with the slots it needs',
    templates: 'true: every template a document in it can start from: the system’s, then its custom ones',
    history_days: 'true: how many days its documents keep their history',
    storage: 'true: what each document stores, and the collection’s total and limit',
    history_sizes: 'a document id of it: what that document stores and what its history adds each day',
    history: 'true: its history, newest first: every change to its contents and every change made to it online',
  },
  document: {
    full: 'true: every detail of its structure, with each block’s configuration',
    table: 'a table id: its records, a page at a time',
    block: 'a block id: what that block shows',
    record: 'a record id: that record, with the records pointing at it',
    history: 'true: its history, newest first',
    lost: 'true: where combining users’ changes lost something',
    version: 'a version from history: the document as it stood then',
  },
}

const COLLECTION_READS = Object.keys(MORE.collection) as (keyof typeof MORE.collection)[]
const DOCUMENT_READS = [...Object.keys(MORE.document), 'limit', 'cursor']
/** What reads only with a collection, and only with a document: a history is read of either, in pages. */
const COLLECTION_ONLY = COLLECTION_READS.filter((read) => !DOCUMENT_READS.includes(read))
const DOCUMENT_ONLY = DOCUMENT_READS.filter((read) => !(COLLECTION_READS as string[]).includes(read) && read !== 'limit' && read !== 'cursor')

const readInput = z.object({
  collection: collectionId.optional(),
  document: documentId.optional(),
  members: z.boolean().optional().describe(`With collection, ${MORE.collection.members}.`),
  custom_blocks: z.boolean().optional().describe(`With collection, ${MORE.collection.custom_blocks}.`),
  templates: z.boolean().optional().describe(`With collection, ${MORE.collection.templates}.`),
  history_days: z.boolean().optional().describe(`With collection, ${MORE.collection.history_days}.`),
  storage: z.boolean().optional().describe(`With collection, ${MORE.collection.storage}.`),
  history_sizes: z.string().optional().describe(`With collection, ${MORE.collection.history_sizes}.`),
  full: z.boolean().optional().describe(`With document, ${MORE.document.full}.`),
  table: z.string().optional().describe(`With document, ${MORE.document.table}.`),
  block: z.string().optional().describe(`With document, ${MORE.document.block}: a table, list or text block, on its own or with record where the block shows the records pointing at the record it is handed.`),
  record: z.string().optional().describe(`With document, ${MORE.document.record}.`),
  history: z.boolean().optional().describe(`With document, ${MORE.document.history}. With collection, ${MORE.collection.history}.`),
  lost: z.boolean().optional().describe(`With document, ${MORE.document.lost}.`),
  version,
  limit,
  cursor,
})

type ReadArgs = z.infer<typeof readInput>

const asked = (args: Record<string, unknown>, keys: readonly string[]) => keys.filter((key) => args[key] !== undefined && args[key] !== false)

async function readAccount(access: AgentAccess) {
  const { collections, invites } = await online(access.db, access.userId, access.runtime).collections()
  return {
    collections: collections.map(({ id, name, role, personal }) => ({ id, name, role, personal })),
    invites: invites.map(({ collectionId: collection, name, role, invitedBy }) => ({ collection, name, role, invitedBy })),
    more: MORE.account,
  }
}

async function readCollection(access: AgentAccess, id: string, args: ReadArgs) {
  const member = await membership(access.db, access.userId, id)
  if (!member) throw new ToolError(NO_COLLECTION)
  const reads = asked(args, COLLECTION_READS)
  if ((args.limit !== undefined || args.cursor !== undefined) && !reads.includes('history')) throw new ToolError('limit and cursor page a collection’s history: give history true with them.')
  if (reads.length === 0) {
    const [name, list, people, customBlockList, templates] = await Promise.all([
      nameOf(access.db, id),
      listed(access, id),
      readOnline(access, id, { of: 'members' }),
      access.rooms(listRoomOf(id), { call: 'read_contents', of: 'custom_blocks' }) as Promise<unknown[]>,
      access.rooms(listRoomOf(id), { call: 'read_contents', of: 'templates' }) as Promise<unknown[]>,
    ])
    const path = pathsOf(list.folders)
    return named(access, {
      id,
      name,
      role: member.role,
      personal: member.personal,
      documents: documentsListed(list),
      ...(list.folders.length > 0 ? { folders: list.folders.map((folder) => ({ id: folder.id, path: path(folder.id)!, ...(folder.unsettled ? { unsettled: folder.unsettled } : {}) })) } : {}),
      ...(list.conflicts && list.conflicts.length > 0 ? { conflicts: list.conflicts } : {}),
      members: people.members.length,
      invites: people.invites.length,
      custom_blocks: customBlockList.length,
      custom_templates: templates.length,
      more: MORE.collection,
    })
  }
  const answer: Record<string, unknown> = {}
  for (const read of reads) {
    switch (read) {
      case 'members': {
        const { members, invites } = await readOnline(access, id, { of: 'members' })
        answer.members = members.map(({ image: _image, ...rest }) => rest)
        answer.invites = invites
        break
      }
      case 'custom_blocks':
        answer.custom_blocks = await customBlocks(access, id)
        break
      case 'templates':
        answer.templates = [
          ...TEMPLATES.map(({ key, label, icon }) => ({ id: key, title: label, icon, kind: 'system' })),
          ...((await access.rooms(listRoomOf(id), { call: 'read_contents', of: 'templates' })) as ReadTemplate[]).map(({ id: template, title, icon, base, unsettled }) => ({ id: template, title, icon, base, kind: 'custom', ...(unsettled ? { unsettled } : {}) })),
        ]
        break
      case 'history_days':
        answer.history_days = (await readOnline(access, id, { of: 'history_days' })).days
        break
      case 'storage':
        answer.storage = await readOnline(access, id, { of: 'storage' })
        break
      case 'history_sizes':
        answer.history_sizes = await readOnline(access, id, { of: 'history_sizes', document: args.history_sizes! })
        break
      case 'history': {
        const page = await readOnline(access, id, { of: 'history', ...(args.limit === undefined ? {} : { limit: args.limit }), ...(args.cursor === undefined ? {} : { cursor: args.cursor }) })
        const { names: _names, ...rest } = page
        answer.history = { ...rest, names: await namesFor(access, namedIn(page)) }
        break
      }
    }
  }
  return answer
}

async function readDocument(access: AgentAccess, id: string, args: ReadArgs) {
  const { room, collectionId: collection } = await documentAccess(access, id, false)
  const modes = [
    ...(args.full ? ['full'] : []),
    ...(args.table !== undefined || args.block !== undefined || args.record !== undefined ? ['records'] : []),
    ...(args.history ? ['history'] : []),
    ...(args.lost ? ['lost'] : []),
  ]
  if (modes.length > 1) throw new ToolError('Read one of full, records (table, block or record), history or lost at a time.')
  const mode = modes[0]
  const past = args.version === undefined ? {} : { version: args.version }
  if (args.version !== undefined && (mode === 'history' || mode === 'lost')) throw new ToolError('version reads the document as it stood then: alone, with full, or with table, block or record.')
  if ((args.limit !== undefined || args.cursor !== undefined) && (mode === undefined || mode === 'full')) throw new ToolError('limit and cursor page records, history and lost.')
  const paging = { ...(args.limit === undefined ? {} : { limit: args.limit }), ...(args.cursor === undefined ? {} : { cursor: args.cursor }) }
  switch (mode) {
    case 'records': {
      const query = { ...(args.table === undefined ? {} : { table: args.table }), ...(args.block === undefined ? {} : { block: args.block }), ...(args.record === undefined ? {} : { record: args.record }), ...paging }
      return named(access, await access.rooms(room, { call: 'records', query, ...past }))
    }
    case 'history': {
      const before = Number(args.cursor)
      const page = (await access.rooms(room, { call: 'history_page', ...(args.limit === undefined ? {} : { limit: args.limit }), ...(args.cursor !== undefined && Number.isSafeInteger(before) ? { before } : {}) })) as { sessions: { by: string[] }[]; next?: number }
      return { ...page, ...(page.next === undefined ? {} : { next: String(page.next) }), names: await namesFor(access, page.sessions.flatMap((session) => session.by)) }
    }
    case 'lost': {
      const page = (await access.rooms(room, { call: 'lost', ...paging })) as { lost: { kept?: { by: string } | null; dropped: { by: string } }[] }
      return { ...page, names: await namesFor(access, page.lost.flatMap((lost) => [lost.dropped.by, ...(lost.kept ? [lost.kept.by] : [])])) }
    }
    default: {
      const [structure, entry] = await Promise.all([
        access.rooms(room, { call: 'structure', ...(mode === 'full' ? { full: true } : {}), ...past }).then((answer) => named(access, answer)),
        access.rooms(listRoomOf(collection), { call: 'read_contents', of: 'documents', id }) as Promise<ReadDocument | null>,
      ])
      const unsettled = entry?.unsettled?.filter((part) => part === 'title' || part === 'icon') ?? []
      return { id, ...(entry && !('title' in entry) ? {} : { title: entry?.title ?? '' }), ...(entry && !('icon' in entry) ? {} : { icon: entry?.icon ?? '' }), ...(unsettled.length > 0 ? { unsettled } : {}), collection, ...(structure as object), ...(mode === undefined ? { more: MORE.document } : {}) }
    }
  }
}

/** What create takes; anything else is a change inside a document or collection. */
const CREATE_KEYS = ['name', 'collection', 'title', 'icon', 'in', 'index', 'template', 'copy_of']
// Not a change inside a document either: the collection's channel refuses it, saying what to give in its place.
const REFUSED_BY_CHANNEL = ['saved_template']
const DELETE_KEYS = ['collection', 'document', 'confirm']
const INSIDE = 'Adding, changing or removing anything inside a document or collection is update: { document or collection, changes: [{ "op": name, ... }] }, and guide says what each change takes.'

/** The one id an update or whatif call names, refused where it names both or neither. */
function oneOf(args: { collection?: string; document?: string }): { collection: string } | { document: string } {
  if ((args.collection === undefined) === (args.document === undefined)) throw new ToolError('Give either collection or document: the one the changes are made inside.')
  return args.document !== undefined ? { document: args.document } : { collection: args.collection! }
}

const changesInput = z.array(z.looseObject({ op: z.string() })).min(1).describe(CHANGES)

export const TOOLS = [
  tool({
    name: 'search',
    title: 'Search',
    description:
      'Find collections and documents by title, or the records of one document by what they hold. Without document: the collections and documents, across every collection this account is in, whose name or title holds every word, in any case, with documents a page at a time. With document: the records of that document holding every word among their values, each with the fields the words were found in.',
    input: z.object({
      words: z.string().describe('What to look for: every word, in any order and any case.'),
      document: documentId.optional().describe('Look among the records of this document instead.'),
      limit,
      cursor,
    }),
    readOnly: true,
    run: async (access, args) => {
      const paging = { ...(args.limit === undefined ? {} : { limit: args.limit }), ...(args.cursor === undefined ? {} : { cursor: args.cursor }) }
      if (args.document !== undefined) {
        const { room, collectionId: collection } = await documentAccess(access, args.document, false)
        return access.rooms(room, { call: 'search', query: { words: args.words, ...paging }, people: await peopleOf(access, collection) })
      }
      const sought = args.words.trim().toLowerCase().split(/\s+/).filter((word) => word !== '')
      if (sought.length === 0) throw new ToolError('Give "words": what to look for.')
      const start = args.cursor === undefined ? 0 : Number(args.cursor)
      if (!Number.isSafeInteger(start) || start < 0) throw new ToolError('"cursor" is not one this search gave.')
      const holds = (text: string) => sought.every((word) => text.toLowerCase().includes(word))
      const { collections } = await online(access.db, access.userId, access.runtime).collections()
      // Titles are read from each collection's list: no document is opened to search by title.
      const lists = await Promise.all(collections.map((collection) => listed(access, collection.id)))
      const documents = lists.flatMap((list, at) =>
        documentsListed(list)
          .filter((each) => holds(shownTitle(each)))
          .map(({ id, title, icon, folder, unsettled }) => ({ id, title, icon, collection: collections[at]!.id, ...(folder === undefined ? {} : { folder }), ...(unsettled ? { unsettled } : {}) })),
      )
      const end = start + (args.limit ?? 50)
      return {
        collections: collections.filter((collection) => holds(collection.name)).map(({ id, name, role }) => ({ id, name, role })),
        documents: documents.slice(start, end),
        total: documents.length,
        ...(end < documents.length ? { next: String(end) } : {}),
      }
    },
  }),
  tool({
    name: 'read',
    title: 'Read',
    description:
      'Read what this account can see, from a summary down. With no id: its collections, with its role in each (an editor can change what is in it, a reader can only read it), and the invites waiting for it. With collection: its documents and folders, and how many members, invites, custom blocks and custom templates it has. With document: its title, its tables and fields, its blocks in outline, what is in conflict and how full it is. Each of those answers lists under "more" the parameters that read further at that level; guide reading says what a document\'s answers hold.',
    input: readInput,
    readOnly: true,
    run: async (access, args) => {
      if (args.collection !== undefined && args.document !== undefined) throw new ToolError('Give collection or document, not both.')
      if (args.document !== undefined) {
        const wrong = asked(args, COLLECTION_ONLY)
        if (wrong.length > 0) throw new ToolError(`${wrong.join(', ')} ${wrong.length > 1 ? 'are' : 'is'} read with collection, not document.`)
        return readDocument(access, args.document, args)
      }
      if (args.collection !== undefined) {
        const wrong = asked(args, DOCUMENT_ONLY)
        if (wrong.length > 0) throw new ToolError(`${wrong.join(', ')} ${wrong.length > 1 ? 'are' : 'is'} read with document, not collection.`)
        return readCollection(access, args.collection, args)
      }
      const wrong = asked(args, [...COLLECTION_READS, ...DOCUMENT_READS])
      if (wrong.length > 0) throw new ToolError(`${wrong.join(', ')} ${wrong.length > 1 ? 'need' : 'needs'} collection or document: with no id, read answers this account's collections and the invites waiting for it.`)
      return readAccount(access)
    },
  }),
  tool({
    name: 'create',
    title: 'Create',
    description:
      'Make a new collection or a new document. With name alone: a collection, of which this account is the editor. With collection: a document in it, new, from a template, or as a copy of another document; it answers the document\'s id and a link a person can open. Anything inside a document or collection is added with update.',
    input: z.looseObject({
      name: z.string().optional().describe('The name of a new collection.'),
      collection: collectionId.optional().describe('The collection to make a document in.'),
      title: z.string().optional().describe('The document\'s title: the template\'s, or the copied document\'s with " copy", in conflict as that title is, or "Untitled", when left out.'),
      icon: z.string().optional(),
      in: z.string().nullable().optional().describe('The id of a folder of the collection to file it in, null or left out for the top.'),
      index: z.number().int().min(0).optional().describe('Its place there, from 0: last when left out.'),
      template: z
        .string()
        .optional()
        .describe('The template it starts from: a system template\'s key, or a custom template\'s id, as read with templates lists them. The system\'s: text, markdown: one page of plain or formatted text. list: a checklist. tree: an outline. table: a name column. tasks: an outline of tasks with status, assignee, schedule, notes. restaurants: food orders: places to eat, each listing its orders (who, order, active) by person.'),
      copy_of: z.string().optional().describe('The id of a document this account can read, to copy with everything in it.'),
    }),
    readOnly: false,
    destructive: false,
    run: async (access, args) => {
      const extra = Object.keys(args).filter((key) => !CREATE_KEYS.includes(key) && !REFUSED_BY_CHANNEL.includes(key))
      if (extra.length > 0) throw new ToolError(`create makes a whole collection or document, and takes no ${extra.join(', ')}. ${INSIDE}`)
      const { name, collection, ...rest } = args
      if (collection === undefined) {
        if (name === undefined) throw new ToolError('Give name to make a collection, or collection to make a document in it.')
        if (Object.values(rest).some((value) => value !== undefined)) throw new ToolError('A new collection takes only its name: a document is made in it with another call, given its id as collection.')
        try {
          const made = await online(access.db, access.userId, access.runtime).make(name)
          return { id: made.id, name: made.name, role: made.role, personal: made.personal }
        } catch (err) {
          if (err instanceof Refusal) throw new ToolError(err.reason)
          throw err
        }
      }
      if (name !== undefined) throw new ToolError('name makes a collection; a document in a collection is given its title.')
      const role = await collectionRole(access, collection)
      const given = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined))
      const [made] = (await changeOne(access, collection, role, { op: 'add_document', ...given } as CollectionChange)) as ContentsCreated[]
      const { id, title, icon, unsettled } = (await access.rooms(listRoomOf(collection), { call: 'read_contents', of: 'documents', id: made!.id })) as ReadDocument
      return { id, title, icon, ...(unsettled ? { unsettled } : {}), ...(access.origin ? { link: `${access.origin}/#/${encodeURIComponent(collection)}/document/${id}` } : {}) }
    },
  }),
  tool({
    name: 'update',
    title: 'Update',
    description:
      'Change what is inside one document or one collection with a list of changes, made all or none. Given document: its tables, fields, records, text and blocks. Given collection: its folders, custom templates and custom blocks, and what each document is called and where it sits; or, in a list of their own, its name, members, invites, how long it keeps history, and moving its documents elsewhere. Read guide for the kind of change first: structure, blocks, custom_blocks, code, records, text and history for a document, collection and online for a collection. It answers the ids of what the changes created. To test a list without making it, use whatif.',
    input: z.object({
      collection: collectionId.optional(),
      document: documentId.optional(),
      changes: changesInput,
      confirm: z.boolean().optional().describe('Accept everything the changes do beyond what they name, after a call without it answered with those consequences.'),
    }),
    readOnly: false,
    destructive: true,
    run: async (access, args) => {
      const target = oneOf(args)
      const elsewhere = madeElsewhere(args.changes)
      if (elsewhere) throw new ToolError(elsewhere.message)
      if ('document' in target) {
        const { room, collectionId: collection } = await documentAccess(access, target.document, true)
        const { changes, people } = await prepared(access, collection, args.changes)
        return access.rooms(room, { call: 'change', changes, people, ...(args.confirm ? { confirm: true } : {}) })
      }
      const { channel, changes, lifted } = await collectionList(access, target.collection, args.changes)
      let done: { change: number; id?: string; version?: string }[]
      try {
        done = await channel.change(changes as CollectionChange[], { confirm: args.confirm === true })
      } catch (err) {
        throw told(err)
      }
      // Each block saved records which custom block it is now the first copy of, so it can be saved over it later.
      for (const each of lifted) {
        const saved = done.find((created) => created.change === each.at)!
        await access.rooms(each.room, { call: 'adopt', block: each.block, origin: { collection: target.collection, block: saved.id!, version: saved.version!, filling: each.wired, pieces: each.pieces } })
      }
      return done
    },
  }),
  tool({
    name: 'whatif',
    title: 'What if',
    description:
      'Test a list of changes without making it: answers what update would do with the same document or collection and list, and changes nothing. Its "would" is "refuse", with message and reason saying why; "need_accepting", with the consequences update would answer and need confirmed; "change_nothing", where the list is valid and leaves everything as it is; or "go_through", with what it would create, whose ids update makes afresh.',
    input: z.object({ collection: collectionId.optional(), document: documentId.optional(), changes: changesInput }),
    readOnly: true,
    run: async (access, args): Promise<unknown> => {
      const target = oneOf(args)
      const elsewhere = madeElsewhere(args.changes)
      if ('document' in target) {
        const { room, collectionId: collection, role } = await documentAccess(access, target.document, false)
        if (elsewhere) return { would: 'refuse', message: elsewhere.message, reason: elsewhere.reason }
        // Open to whoever may read the document, and answering for them what update would.
        if (!canWrite(role)) return { would: 'refuse', message: READ_ONLY_DOCUMENT, reason: READ_ONLY_DOCUMENT }
        const { changes, people } = await prepared(access, collection, args.changes)
        return access.rooms(room, { call: 'what_if', changes, people })
      }
      if (elsewhere) return { would: 'refuse', message: elsewhere.message, reason: elsewhere.reason }
      let list: Awaited<ReturnType<typeof collectionList>>
      try {
        list = await collectionList(access, target.collection, args.changes)
      } catch (err) {
        if (err instanceof ToolError && err.message !== NO_COLLECTION) return { would: 'refuse', message: err.message, reason: err.reason }
        throw err
      }
      return list.channel.whatIf(list.changes as CollectionChange[])
    },
  }),
  tool({
    name: 'delete',
    title: 'Delete',
    description:
      'Delete a whole document or a whole collection, with everything in it, which cannot be undone. Without confirm it answers what would go and deletes nothing; the same call with confirm true deletes it. Removing anything inside a document or collection is update.',
    input: z.looseObject({
      collection: collectionId.optional(),
      document: documentId.optional(),
      confirm: z.boolean().optional().describe('Delete it, after a call without it answered with what would go.'),
    }),
    readOnly: false,
    destructive: true,
    run: async (access, args) => {
      const extra = Object.keys(args).filter((key) => !DELETE_KEYS.includes(key))
      if (extra.length > 0) throw new ToolError(`delete takes a whole collection or document, and takes no ${extra.join(', ')}. ${INSIDE}`)
      const target = oneOf(args)
      const confirm = args.confirm === true
      if ('document' in target) {
        const { collectionId: collection, role } = await documentAccess(access, target.document, false)
        await changeOne(access, collection, role, { op: 'delete_document', document: target.document }, confirm)
        return { deleted: { document: target.document } }
      }
      // Who may delete a collection is the online kind's to say, to someone outside it as if it were not there.
      const member = await membership(access.db, access.userId, target.collection)
      await changeOne(access, target.collection, member?.role ?? 'reader', { op: 'delete_collection' }, confirm)
      return { deleted: { collection: target.collection } }
    },
  }),
  tool({
    name: 'guide',
    title: 'Guide',
    description:
      'The reference for one part of the app, read before the first change of that kind: what update and whatif take there and the fields of each. how: how a list of changes is made, all or none, and accepted. structure: tables, fields and choices. blocks: what a document shows. custom_blocks: copying a block and placing custom blocks. code: a block with markup and a script of its own. records: adding, setting, moving and deleting records, links, counters and schedule outcomes. text: editing rich text. reading: what read answers of a document, and finding records with search. history: reading a document\'s history, and restoring what it holds. collection: folders, documents\' titles and places, custom templates and custom blocks. online: a collection\'s name, members, invites, history kept, and moving documents to another collection.',
    input: z.object({ topic: z.enum(['how', ...TOPICS]) }),
    readOnly: true,
    run: async (_access, args) => (args.topic === 'how' ? { how: HOW_CHANGES_WORK } : { how: HOW_CHANGES_WORK, operations: REFERENCE[args.topic as keyof typeof REFERENCE] }),
  }),
]

const INSTRUCTIONS =
  'Mind Meld holds collections of documents that users edit together live. A document holds tables of records, with fields its users define and references tying the tables together, and blocks that say what it shows of them. Find collections, documents and records with search or read; each answer of read lists under "more" what reads further. Before changing anything, call guide for the kind of change you mean to make: update makes a list of changes inside one document or collection, whatif tests one without making it, create makes a collection or document, and delete removes one. After a change to a document\'s structure, read with lost lists changes that ran into a conflict or arrived too late, and read with a version from its history reads the earlier structure and data they were made against. You act as the person who connected you and can do what they can in each collection, apart from changing their account settings. Other users may be changing it while you work: make small, targeted changes, and edit text with edit_text or write_text with "base" so their typing is kept.'

export function agentServer(access: AgentAccess): McpServer {
  const server = new McpServer({ name: 'mind-meld', title: 'Mind Meld', version: '1.0.0' }, { instructions: INSTRUCTIONS })
  for (const each of TOOLS as Tool<z.ZodType>[]) {
    server.registerTool(
      each.name,
      {
        title: each.title,
        description: each.description,
        inputSchema: each.input,
        annotations: { readOnlyHint: each.readOnly, ...(each.destructive === undefined ? {} : { destructiveHint: each.destructive }), openWorldHint: false },
      },
      async (args) => {
        try {
          const result = await each.run(access, args)
          return { content: [{ type: 'text' as const, text: JSON.stringify(result ?? { ok: true }) }] }
        } catch (err) {
          if (err instanceof ToolError && err.consequences) {
            return { content: [{ type: 'text' as const, text: JSON.stringify({ error: err.message, consequences: err.consequences }) }], isError: true }
          }
          if (err instanceof ToolError || err instanceof CollectionError) {
            return { content: [{ type: 'text' as const, text: err.message }], isError: true }
          }
          throw err
        }
      },
    )
  }
  return server
}
