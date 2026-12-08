import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { TEMPLATE_KEYS, templateBase, templateIcon, type RoomCall } from './agent'
import { canWrite, CollectionError, listCollections, membership, resolveRoomAccess, type RoomAccess } from './collections'
import { listPeople } from './members'
import { indexRoomOf, isValidRoom } from './routing'
import { makeId } from './typed-layer'

/**
 * The tools an agent has, each acting as the account that authorised it. An
 * agent gets exactly what that person's role in a collection allows, checked
 * here before anything reaches a room, and changes documents only through the
 * typed layer the app itself uses.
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
}

/** A refusal the agent is told about in words, so it can correct itself. */
export class ToolError extends Error {}

const TITLE_MAX = 200

function documentRoom(id: string): string {
  const room = `doc_${id}`
  // A document nobody may open answers exactly like one that does not exist.
  if (!isValidRoom(room)) throw new ToolError('No such document.')
  return room
}

async function documentAccess(access: AgentAccess, id: string, write: boolean): Promise<{ room: string } & RoomAccess> {
  const room = documentRoom(id)
  const granted = await resolveRoomAccess(access.db, access.userId, room, null)
  if (!granted) throw new ToolError('No such document.')
  if (write && !canWrite(granted.role)) throw new ToolError('This account can only read that document.')
  return { room, ...granted }
}

async function collectionRole(access: AgentAccess, id: string, write: boolean): Promise<void> {
  const member = await membership(access.db, access.userId, id)
  if (!member) throw new ToolError('No such collection.')
  if (write && !canWrite(member.role)) throw new ToolError('This account can only read that collection.')
}

function cleanTitle(title: string): string {
  const cleaned = title.trim()
  if (cleaned === '' || cleaned.length > TITLE_MAX) throw new ToolError(`A title is 1 to ${TITLE_MAX} characters.`)
  return cleaned
}

const collection = z.string().describe('A collection id, from list_collections.')
const document = z.string().describe('A document id, from list_documents.')

const version = z.number().optional().describe('A read_history version.')

const CHANGES =
  'The changes, made in order, all or none. Each is { "op": name, ...fields }. Call describe_changes for the operations and their fields before the first change of a kind you have not made yet.'

const HOW_CHANGES_WORK =
  'All of the changes in one call are made or none: the first that cannot be made stops the list and nothing is changed. A change that creates something may carry "as": "name", and later changes in the same list refer to what it made as "@name" wherever an id goes. A change that removes something (delete_record, delete_table, delete_field, delete_choice, or change_field with several false) is refused when it would lose what people filled in, and the refusal counts it: the filled-in records deleted with it and the values emptied in records that stay, followed to every depth. Repeat that change with "confirm": true once the loss is meant.'

/** What each kind of change takes, given to an agent when it asks and not before. */
const CHANGE_REFERENCE = {
  shape: `Tables, fields, choices, screens and saved views. A document has its own records and any number of tables beside them: one table for each kind of thing it keeps track of, tied together by reference fields.
- add_table { name, shown? }, change_table { table, name?, shown? }, delete_table { table } which removes its fields and records too. shown false keeps the table off the document's tabs, for records that only make sense under another table's record (orders under their restaurant).
- add_field { name, kind, table?, target?, several?, listed?, owned?, choices?, hidden?, unique?, calc? } kind is one of text, number, checkbox, date, choice, richtext, link, document, schedule, counter, calculated, person, reference. table is a table's id, to give that table's records the field; without it, it is a field of the document's own records. A reference field holds one record of a table: target is that table's id, its own included, or null for the document's own records. With several true it holds any number of them, each a link (tasks and the people assigned to them); a table between the two is only for a link that needs fields of its own. Setting several back to false keeps the first each record pointed at and removes the rest. With listed true, the page of the record it points at shows a list of the records pointing there (a restaurant's page lists its orders); nothing is listed otherwise. With owned true its record belongs to the record it points at and delete_record on that one deletes it too, at every depth (an order goes with its restaurant); otherwise deleting what it points at only leaves the field empty. An owned field that holds several deletes its record once the last record it points at is deleted. There is no field that holds a list of records: what a record has many of is a table of its own with an owned reference back (each order belongs to a restaurant). choices is a list of names for a choice field.
- change_field { field, name?, kind?, index?, target?, several?, listed?, owned?, hidden?, unique?, calc? } index is its position among its sibling fields, from 0. kind changes a field between text, number, checkbox, date, link and choice: values that read as the new kind are converted, and the rest are no longer values of the record but stay stored, listed under unfit when records are read, until set_values writes or clears that field. required (a value is expected), description (what the field is for), default (the value a new record starts with, null for none) and limits ({ min?, max? } on a number, { minLength?, maxLength?, pattern? } on text, null for none) are rules: a value that breaks one is flagged to whoever reads it and never refused. add_field takes them too. calc is { over, sum } on a calculated field: over is a reference field, in any table, that points at this field's records, and each record then shows how many point at it (a restaurant's count of orders), or with sum, a number field of those records, their total.
- delete_field { field } removes the field and every value in it.
- add_choice { field, name }, rename_choice { choice, name }, delete_choice { choice }
- name_records_by { of?, field } says which text field the records of a table are called by wherever one is referred to: in a reference, a breadcrumb, a conflict or history. of is a table's id, and null or left out for the document's own records. Without it they are called by their first text field. read_schema gives the field in use as "nameBy".
- set_screen { id, screen } stores one screen under an id of your choosing, new or replacing. A screen is one thing the document shows; people call it a view. Screens are flat: one that opens or holds another names it by id, and nothing is shown unless a screen names it. read_schema with full gives them under "screens", with "start", the screen the document opens on. A document made from a starting shape stores its screens from the start. While "stored" is false they are plain ones worked out from its tables, a table and a record screen for each, and the first set_screen stores them all as they stand; after that shown and listed no longer change what a table shows. screen is one of:
  { kind: "list", name, of, row, open?, groupBy?, emptyGroups?, where?, nestBy? } a row for each record of the table "of" (null: the document's own records). row is what a row shows, in order, first what it is called: { field } items. open is the screen a row opens, a record screen. With groupBy (a list of field ids, the first gathering and each next gathering within it) there is one row for each group instead: a row field the list is not grouped by shows that field of every record in the group, and open is a screen of the same table, shown narrowed to the group. emptyGroups true keeps the row of a group whose records the filters all leave out, so the filters say what a row shows and not which rows there are.
  A list or a table nests its records where it names nestBy: a reference field of its table that points at that same table and holds one record, each record then drawn under the one it points at. Nothing about the table nests it, and another screen may show the same records flat or nested by another field. Records that point at each other in a circle are drawn once, with a pointer back where the circle closes. A table row offers to open a record only where the table names "open".
  { kind: "table", name, of, columns, groupBy?, open?, where?, nestBy?, numbering? } records as rows of cells edited in place. columns are field ids. groupBy is a list of field ids whose values gather the rows under headings, each within the one before. open is the record screen a row opens. numbering numbers the rows by where they stand: a list of { style, joined? } for each depth from the top, the last serving every deeper one, with style one of "1", "A", "a", "I", "i", "none" and joined true putting the number of the row above before it (1.2.3).
  { kind: "checklist", name, of, row, tick?, where? } records to tick off. tick is a checkbox field id; row is { field } items, the first edited as the name.
  { kind: "record", name, of, show } one record. show is, in order, { field } items and { view: screen id, where: { field id: { this: "record" } } } items, which place another screen there narrowed to the records whose reference field points at this record.
  { kind: "tabs", name, views } other screens, by id, as tabs.
  { kind: "text", name, record, field, plain? } one formatted text field of one of the document's own records, filling the page; plain true shows and takes it without formatting. It is what a text or markdown document opens on.
  where is { field id: value } and keeps only records holding those values; filters, on a list, table or checklist, is [{ field, test, value? }] with test one of empty, filled, contains, is, isNot, below, above, and keeps only records that pass every one; aggregates, on a table, is [{ field, kind }] with kind one of sum, count, average, min, max, each shown under each group and under everything shown: count is of the records holding anything in the field and the rest read number fields; readOnly true, on a list, table or checklist, makes the page only show: nothing on it can be changed and no record added, and without it records are added and edited there; sort, on the same three, is [{ field, descending }], each key ordering within the one before, and is the order its records are always drawn in, in place of the order set by hand; search true puts a box above the records that narrows them to those holding what is typed. A tabs or record screen may hold filters, sort and groupBy too, naming fields of the screens inside it (its tabs, or the views it shows): each of those starts from them and applies its own within, as a query on another's results, and skips any on a field its records lack. A screen a row opens is not inside the screen the row is on and takes nothing from it. Example, orders under their restaurant: a list of restaurants opening a record screen that shows { view: "active-by-person", where: { order's restaurant field: { this: "record" } } }, which is a list of orders with groupBy [who field], filters [{ field: active, test: "filled" }], emptyGroups true, row [{ field: who }, { field: what }], opening a checklist of orders.
- delete_screen { id }, set_start { screen } which says what the screen's lens opens on. A list of changes that leaves a screen naming one that does not exist is refused.
- add_lens { name, copyOf? }, change_lens { lens, name?, index? }, delete_lens { lens } keep the document's lenses, which people call its views and choose between in the View menu: each is a named set of screens and the one of them it opens on. read_schema with full lists them under "lenses" in the order they are offered, and the document opens on the first; index is a lens's place in that order, from 0. A document starts with one, "main", holding every screen. A screen is put in another by setting "lens" (a lens id) on it with set_screen, and a screen without one belongs to "main". copyOf starts the new lens with a copy of every screen of that lens, and without it the lens is empty until a screen is set in it. delete_lens removes its screens too, and the last lens cannot be deleted.
- settle_conflict { map, id, key, value } says which value holds where read_schema lists a conflict: an entry of its conflicts, each { map, id, key, standing, candidates: [{ value, by }] }, is a name, a setting or a place that people set at the same time without seeing each other's change. standing is what the document shows meanwhile, and value must be one of the candidates' values. A conflict over a record's own value is on the record instead, and is settled with set_values.
- add_block { block, in?, index?, id? }, change_block { block, set }, move_block { block, in?, index? }, delete_block { block } keep the document's blocks. A block is one thing the document shows, stored on its own and naming the block it sits in. Where a document holds any block it is drawn from its blocks alone, and its screens and lenses are not shown; a document without one is still drawn from its screens. read_schema with full lists them under "blocks" from the top down, each before what it holds, with "in" the block it sits in (null: the top of the document). add_block answers the new block's id; give "id" to choose it, which is how a block names one made later in the same list. "in" is the block to put it inside, "index" its place among the blocks there, from 0, and without it the block goes last. change_block sets only the properties given in "set" and clears one given as null; a block keeps its kind. move_block with "in" null puts a block at the top. delete_block removes a block with everything inside it, and a row that opened any of them then opens nothing. block is one of:
  { kind: "table", name?, of, fields, through?, opens?, nestBy?, aggregates?, search?, readOnly?, filters?, sort?, groupBy? } records of the table "of" as rows of cells edited in place. fields is "all", every field of the table as the data model has them with new ones included, or a list of field ids in the order shown.
  { kind: "list", name?, of, fields, through?, opens?, nestBy?, tick?, emptyGroups?, search?, readOnly?, filters?, sort?, groupBy? } a line for each record, the first field what it is called. tick is a checkbox field drawn as a box at the start of each line, which makes the list a checklist: lines are then added and renamed in place. With groupBy there is a line for each group instead.
  { kind: "record", name?, of } lays out one record of the table "of": the blocks inside it are handed that record. At the top of the document it is a page a row opens.
  { kind: "field", field, readOnly? } one field of the record it is handed, so it sits inside a record block of that field's table, straight in it or inside a stack or tabs there.
  { kind: "text", name?, editable?, plain? } formatted text of its own. editable true lets people type into it while using the document; without it, it is fixed wording.
  { kind: "stack", name?, heading? } the blocks inside it one under another, under the heading. { kind: "tabs", name?, heading? } the blocks inside it one at a time, each tab called by its block's name.
  A stack, tabs or record block passes on the record it was handed, and may carry filters, sort and groupBy that reach the tables and lists inside it, as a query run on another's results. through, on a table or list inside a block that hands it a record, is a reference field of its own table: it then shows only the records pointing at that record through it, and a record added there points at it too. opens is the id of a block at the top of the document that a row opens: a record block of the same table, handed the row's record, or on a grouped list a table or list of the same table, narrowed to the group. Without opens a row opens nothing. A list of changes that leaves a row opening a block that does not exist is refused. nestBy, filters, sort, groupBy, aggregates, search and readOnly are as on a screen. Inside a record or stack, a table or list stands under its name. The document opens on the first block at its top that no row opens and is not a record block, and offers the others like it in its menu; the first is called Default until it is named. Example, orders under their restaurant: add_block { id: "places", block: { kind: "list", name: "Restaurants", of: restaurants, fields: [name], opens: "place" } }, add_block { id: "place", block: { kind: "record", of: restaurants } }, add_block { in: "place", block: { kind: "field", field: name } }, add_block { in: "place", block: { kind: "table", name: "Orders", of: orders, through: order's restaurant field, fields: "all" } }.
- add_view { name, settings? }, change_view { view, name?, settings? }, delete_view { view } keep a saved set of filters over the document's own records. Prefer a lens whose screens carry filters, sort, groupBy and totals: the next time a person opens the document in the app, each saved set becomes such a lens and is removed. settings is { filters, sorts, group, hide, totals }: filters are { field, test, value? } with test one of empty, filled, contains, is, isNot, below, above; sorts are { field, descending }; group is a field id or null; hide and totals are lists of field ids.`,
  records: `Records:
- add_record { values?, table? } table is a table's id, to add the record to that table; without it the record is one of the document's own.
- set_values { record, values } values is { field id: value }. null clears a value. Writing a field settles a conflict on it: a record read with conflicts { field id: [{ value, by? }] } has fields that people set at the same time without seeing each other's value, where none of the values stands until one is written. text: string, which may run over several lines. number: number. checkbox: boolean. date: "YYYY-MM-DD". choice: a choice id, from read_schema with full. link: an http(s) address. document: "doc_" followed by a document id. person: an account id from list_members. reference: the id of a record of the field's target, or where the field holds several, the list of every id it points at, in order. richtext: Markdown, replacing the whole text. schedule: { start: "YYYY-MM-DD", repeat, until?, time?: "HH:MM", zone?: IANA zone } where repeat is { kind: "none" } | { kind: "daily" | "monthly" | "yearly", every } | { kind: "weekly", every, days: [0-6, Sunday is 0] } | { kind: "after", every, unit: "day" | "week" | "month" | "year" }.
- move_record { record, index } index is its position among all the records of its table, from 0. A record is put beneath another by setting the reference field its screen nests by, with set_values (null for the top).
- delete_record { record } removes it and every record owned by it, at every depth.
- count { record, field, by } adds to a counter field.
- add_link { field, from, to, index? }, move_link { field, from, to, index }, remove_link { field, from, to } add, place and remove one record a reference field that holds several points at: from is the record holding the field, to the record pointed at.
- set_outcome { record, field, scheduled, state, on?, movedTo? } records what happened to the occurrence of a schedule that falls on the date "scheduled": state is done, skipped or open. clear_outcome { record, field, scheduled } forgets it.`,
  text: `Text: a record's richtext field, named by record and field, or a text block's own words, named by block in their place. A text or markdown document is one text block, and read_records with that block reads it.
- edit_text { record, field, find, replace } or { block, find, replace } replaces the one place the Markdown "find" occurs. Prefer this for small edits.
- write_text { record, field, markdown, base? } or { block, markdown, base? } stores new Markdown. Pass as "base" the Markdown you read before editing, so only the parts you changed are touched and someone else's typing elsewhere is kept; the write is refused if they changed the same part, and you should read the text again.`,
  history: `Reading the past, with read_history. Nothing here is a change: to put something back, read it and make the change with change_document.
- It answers with sessions, newest first: stretches of work with less than an hour of quiet inside them, each { from, to, by, shape, steps }, and a page counts steps, so a session can run on into the next page. Steps: each is { version, from, to, by, shape }. by is the account ids of who made it, with "agent:" before an id for that person's agent. One person's changes to one field are one step, as is a single change made to several places at once, and older steps are merged a day at a time. shape is true when fields, choices or tables changed in the step rather than records only. "oldest" is the earliest state still kept, itself a version. How long history is kept is set for each collection by its owner.
- Pass a version to read_schema or read_records to read the document as it stood after that step. The version just before a step with shape true shows the old shape with the data that was in it, which is what to read when moving edits made against the old shape into the new one.
- With lost, the places where merging people's changes lost something, each { kind, version, at, where, kept?, dropped, reason? }. kind "conflict": two people set the same value without seeing each other's; kept is the value the merge left stored and dropped the other, each { by, value }; on a record's field both stay flagged under the record's conflicts until someone writes the field. kind "late": a value written, usually offline, into something deleted meanwhile; with reason "removed" its record or entry was gone and the value was discarded, and with reason "no field" its field was gone and the value is stored where nothing shows it. where is { map, id, key }: the map ("records", "fields" and so on), the id of the entry in it and the key written, which for a record is a field id; null when that could not be told. version is the step the change arrived in: read the version before it to see what the value was written against.`,
}

export const CHANGE_GROUPS = Object.keys(CHANGE_REFERENCE) as [keyof typeof CHANGE_REFERENCE, ...(keyof typeof CHANGE_REFERENCE)[]]

interface Tool<Input extends z.ZodType> {
  name: string
  title: string
  description: string
  input: Input
  readOnly: boolean
  // Declared as a method so tools with different inputs fit in one list.
  run(access: AgentAccess, args: z.infer<Input>): Promise<unknown>
}

const tool = <Input extends z.ZodType>(definition: Tool<Input>) => definition

export const TOOLS = [
  tool({
    name: 'list_collections',
    title: 'List collections',
    description: 'The collections this account belongs to, with its role in each: owner and editor can change documents, reader can only read them.',
    input: z.object({}),
    readOnly: true,
    run: (access) => listCollections(access.db, access.userId),
  }),
  tool({
    name: 'list_members',
    title: 'List members',
    description: 'The people in a collection and their roles. A person field holds one of these account ids.',
    input: z.object({ collection }),
    readOnly: true,
    run: async (access, args) => {
      const { members } = await listPeople(access.db, access.userId, args.collection)
      return members.map(({ userId, name, role }) => ({ id: userId, name, role }))
    },
  }),
  tool({
    name: 'list_documents',
    title: 'List documents',
    description: 'The documents in a collection, each with the folder it is filed in, if any.',
    input: z.object({ collection }),
    readOnly: true,
    run: async (access, args) => {
      await collectionRole(access, args.collection, false)
      return access.rooms(indexRoomOf(args.collection), { call: 'items' })
    },
  }),
  tool({
    name: 'create_document',
    title: 'Create document',
    description: 'Make a new document in a collection. A template gives it starting fields, its presentation and its icon, all of which can be changed afterwards; without one it starts with no fields. Returns its id and a link a person can open.',
    input: z.object({
      collection,
      title: z.string(),
      template: z.enum(TEMPLATE_KEYS as [string, ...string[]]).optional().describe('text, markdown: one page of plain or formatted text. list: a checklist. tree: an outline. table: a name column. tasks: an outline of tasks with status, assignee, schedule, notes. restaurants: food orders: places to eat, each listing its orders (who, order, active) by person.'),
    }),
    readOnly: false,
    run: async (access, args) => {
      const title = cleanTitle(args.title)
      await collectionRole(access, args.collection, true)
      const id = makeId()
      const room = documentRoom(id)
      // Opening the room as its creator is what registers it in the collection
      // and counts it against that account's storage, so it comes before the
      // document is listed: a refusal then leaves nothing behind.
      if (!(await resolveRoomAccess(access.db, access.userId, room, args.collection))) {
        throw new ToolError('This account has no storage left for another document.')
      }
      const item = await access.rooms(indexRoomOf(args.collection), { call: 'create_item', id, title, author: access.userId, ...(args.template ? { icon: templateIcon(args.template), base: templateBase(args.template) } : {}) })
      if (args.template) await access.rooms(room, { call: 'template', key: args.template })
      return access.origin ? { ...(item as object), link: `${access.origin}/#/${encodeURIComponent(args.collection)}/doc/${id}` } : item
    },
  }),
  tool({
    name: 'rename_document',
    title: 'Rename document',
    description: "Change a document's title.",
    input: z.object({ document, title: z.string() }),
    readOnly: false,
    run: async (access, args) => {
      const title = cleanTitle(args.title)
      const { collectionId } = await documentAccess(access, args.document, true)
      return access.rooms(indexRoomOf(collectionId), { call: 'rename_item', id: args.document, title })
    },
  }),
  tool({
    name: 'read_schema',
    title: 'Read schema',
    description:
      "A document's outline: the fields of the document's own records with their ids, names and kinds, their naming field as nameBy, and under tables the same for each table. A reference field's target is the table it points into (null: the document's own records). Read this before reading or changing records: values are keyed by field id. With full, also the ids of each choice, each saved view's settings, the screens and blocks the document shows and the other details of a field.",
    input: z.object({ document, full: z.boolean().optional().describe('Give every detail. Needed for choice ids and view settings.'), version }),
    readOnly: true,
    run: async (access, args) =>
      access.rooms((await documentAccess(access, args.document, false)).room, { call: 'schema', ...(args.full ? { full: true } : {}), ...(args.version === undefined ? {} : { version: args.version }) }),
  }),
  tool({
    name: 'read_records',
    title: 'Read records',
    description:
      'Read records in full, a page at a time: each with all its values keyed by field id, with "total" and, when there are more, "next" to pass as cursor. With table, that table\'s records; with block, what that table or list block shows: the records passing its filters and those of the blocks around it, in its order, with only the fields it shows, and for a text block its words as { text } in Markdown; with page, the same for a page of a view. With record, that one record and, under "referring" for each reference field pointing at it, the id and name of the first records there. In values, rich text is Markdown, a reference that holds several the ids it points at, and a schedule its pattern, with "due" giving its next open date.',
    input: z.object({
      document,
      table: z.string().optional().describe("Read this table's records."),
      record: z.string().optional().describe('Read only this record.'),
      view: z.string().optional().describe('A saved view id: apply its filters and sorts and leave out the fields it hides.'),
      block: z.string().optional().describe('A table, list or text block id, given on its own, or with record where the block shows the records pointing at the record it is handed.'),
      page: z.string().optional().describe('A list, table or checklist screen id, given on its own.'),
      limit: z.number().int().min(1).max(200).optional().describe('Records per page. 50 when left out.'),
      cursor: z.string().optional().describe('The "next" of the page before.'),
      version,
    }),
    readOnly: true,
    run: async (access, args) => {
      const { document: id, version: past, ...query } = args
      return access.rooms((await documentAccess(access, id, false)).room, { call: 'records', query, ...(past === undefined ? {} : { version: past }) })
    },
  }),
  tool({
    name: 'read_history',
    title: 'Read history',
    description: "Past versions, newest first; with lost, edits a merge dropped. See describe_changes history.",
    input: z.object({ document, lost: z.boolean().optional(), limit: z.number().optional(), cursor: z.string().optional() }),
    readOnly: true,
    run: async (access, args) => {
      const { room } = await documentAccess(access, args.document, false)
      const limit = args.limit === undefined ? {} : { limit: args.limit }
      if (args.lost) return access.rooms(room, { call: 'flags', ...limit, ...(args.cursor === undefined ? {} : { cursor: args.cursor }) })
      const before = Number(args.cursor)
      const page = (await access.rooms(room, { call: 'versions', ...limit, ...(args.cursor !== undefined && Number.isSafeInteger(before) ? { before } : {}) })) as { next?: number }
      return { ...page, ...(page.next === undefined ? {} : { next: String(page.next) }) }
    },
  }),
  tool({
    name: 'describe_changes',
    title: 'Describe changes',
    description: 'What change_document can do: the operations of one group and the fields each takes. shape: tables, fields, choices, blocks and screens (what the document shows) and saved views. records: adding, setting, moving and deleting records, links, counters and schedule outcomes. text: editing rich text. history: read_history.',
    input: z.object({ group: z.enum(CHANGE_GROUPS) }),
    readOnly: true,
    run: async (_access, args) => ({ how: HOW_CHANGES_WORK, operations: CHANGE_REFERENCE[args.group] }),
  }),
  tool({
    name: 'change_document',
    title: 'Change document',
    description: "Change a document's fields, views, records and text. Returns the id of everything the changes created.",
    input: z.object({ document, changes: z.array(z.looseObject({ op: z.string() })).min(1).describe(CHANGES) }),
    readOnly: false,
    run: async (access, args) => {
      const { room, collectionId } = await documentAccess(access, args.document, true)
      const { members } = await listPeople(access.db, access.userId, collectionId)
      const people = Object.fromEntries(members.map((member) => [member.userId, member.name]))
      const result = await access.rooms(room, { call: 'change', changes: args.changes, people })
      // The collection's list is where the app reads when a document last changed.
      await access.rooms(indexRoomOf(collectionId), { call: 'touch_item', id: args.document })
      return result
    },
  }),
]

const INSTRUCTIONS =
  'Mind Meld holds collections of documents that people edit together live. A document is a set of records with fields the people using it define, and may hold further tables of records that refer to one another. Find a document with list_collections and list_documents, read its shape with read_schema, move through it with read_records, and before changing it call describe_changes for the kind of change you mean to make. After a shape change, read_history lists edits that merged badly or arrived too late, and reaches the earlier shape and data they were made against. You act as the person who connected you and can do what their role in each collection allows. People may be editing while you work: make small, targeted changes, and edit text with edit_text or write_text with "base" so their typing is kept.'

export function agentServer(access: AgentAccess): McpServer {
  const server = new McpServer({ name: 'mind-meld', title: 'Mind Meld', version: '1.0.0' }, { instructions: INSTRUCTIONS })
  for (const each of TOOLS as Tool<z.ZodType>[]) {
    server.registerTool(
      each.name,
      {
        title: each.title,
        description: each.description,
        inputSchema: each.input,
        annotations: { readOnlyHint: each.readOnly, openWorldHint: false },
      },
      async (args) => {
        try {
          const result = await each.run(access, args)
          return { content: [{ type: 'text' as const, text: JSON.stringify(result ?? { ok: true }) }] }
        } catch (err) {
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
