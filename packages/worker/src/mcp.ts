import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { fromBase64, NeedsAccepting, OperationError, TEMPLATE_KEYS, toBase64, type RoomCall } from './agent'
import { canWrite, CollectionError, membership, registerDocument, resolveRoomAccess, type Role, type RoomAccess } from './collections'
import { collectionChannel, type CollectionChange, type CollectionChannel, type ContentsCreated, type ContentsWhatIf, type Folder, type SavedTemplate } from '@mind-meld/core/collab/collection-channel'
import type { Base, ListedDocument } from '@mind-meld/core/lib/types'
import type { SavedBlock } from '@mind-meld/core/collab/saved-blocks'
import type { OnlineAnswer, OnlineRead } from '@mind-meld/core/collab/online'
import { online, Refusal, removeDocument, type Runtime } from './online'
import { listRoomOf, isValidRoom } from './routing'
import { DOCUMENT_LIMIT } from '@mind-meld/core/collab/fullness'
import { writerName } from '@mind-meld/core/lib/writers'
import { namesOf } from './history-names'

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
  ) {
    super(message)
  }
}

const TITLE_MAX = 200

const MB = 1024 * 1024

const READ_ONLY_DOCUMENT = 'This account can only read that document.'

function documentRoom(id: string): string {
  const room = `document_${id}`
  // A document nobody may open answers exactly like one that does not exist.
  if (!isValidRoom(room)) throw new ToolError('No such document.')
  return room
}

async function documentAccess(access: AgentAccess, id: string, write: boolean): Promise<{ room: string } & RoomAccess> {
  const room = documentRoom(id)
  const granted = await resolveRoomAccess(access.db, access.userId, room, null)
  if (!granted) throw new ToolError('No such document.')
  if (write && !canWrite(granted.role)) throw new ToolError(READ_ONLY_DOCUMENT)
  return { room, ...granted }
}

/**
 * A list of changes as a room takes it, with the people a person field may
 * name. A saved block is saved to a collection, so a change that places one is
 * handed what the collection holds.
 */
async function prepared(access: AgentAccess, collectionId: string, given: Record<string, unknown>[]): Promise<{ changes: Record<string, unknown>[]; people: Record<string, string> }> {
  const { members } = await readOnline(access, collectionId, { of: 'members' })
  const people = Object.fromEntries(members.map((member) => [member.userId, member.name]))
  const changes = await Promise.all(
    given.map(async (change) => {
      if (change.op !== 'place_block' || typeof change.saved !== 'string') return change
      const from = typeof change.collection === 'string' ? change.collection : collectionId
      await collectionRole(access, from, false)
      const entry = (await access.rooms(listRoomOf(from), { call: 'read_contents', of: 'saved', id: change.saved })) as { id: string; version: string; saved: unknown }
      return { ...change, saved: entry.saved, from: { collection: from, block: entry.id, version: entry.version } }
    }),
  )
  return { changes, people }
}

async function collectionRole(access: AgentAccess, id: string, write: boolean): Promise<Role> {
  const member = await membership(access.db, access.userId, id)
  if (!member) throw new ToolError('No such collection.')
  if (write && !canWrite(member.role)) throw new ToolError('This account can only read that collection.')
  return member.role
}

/**
 * The channel onto a collection's contents, as the account changes them: its
 * list is a room, a new document is registered against the collection before
 * it is listed, its starting contents are written in its own room, and what
 * it starts from is read in the rooms of documents the account may read. A
 * deleted document goes as it does from the app.
 */
export function contentsOf(access: AgentAccess, collectionId: string, role: Role): CollectionChannel {
  const room = listRoomOf(collectionId)
  return collectionChannel(
    {
      whatIf: async (changes, prepared) => (await access.rooms(room, { call: 'change_contents', changes, prepared, what_if: true })) as ContentsWhatIf,
      make: async (changes, prepared, accepting) => (await access.rooms(room, { call: 'change_contents', changes, prepared, ...(accepting.confirm ? { confirm: true } : {}) })) as ContentsCreated[],
      templates: async () => (await access.rooms(room, { call: 'read_contents', of: 'templates' })) as SavedTemplate[],
    },
    {
      role,
      writer: access.userId,
      beyond: {
        register: async (id) => {
          await registerDocument(access.db, access.userId, documentRoom(id), collectionId)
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

/** Make one change to a collection's contents that a tool asked for, saying why in words when it is refused. */
async function changeContents(access: AgentAccess, collectionId: string, role: Role, change: CollectionChange, confirm = false): Promise<ContentsCreated[]> {
  try {
    return await contentsOf(access, collectionId, role).change([change], { confirm })
  } catch (err) {
    if (err instanceof NeedsAccepting) throw new ToolError(err.message, err.consequences)
    if (err instanceof ToolError) throw err
    if (err instanceof OperationError) throw new ToolError(err.reason)
    throw err
  }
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
  `All of the changes in one call are made or none: the first that cannot be made stops the list and nothing is changed. A change that creates something may carry "as": "name", and later changes in the same list refer to what it made as "@name" wherever an id goes. A call whose changes do more than they name makes nothing and answers with every such consequence under "consequences", each with "change", its position in the list from 0, and counts of what it would do: deleting a table, field, choice or block, always; deleting a record that takes records belonging to it or empties references to it; changing a field so that values no longer fit its kind, references keep only their first record or point into a table it no longer points at, or its rules flag values they did not; stopping a calculated field or leaving a block lacking what it uses; replacing a placed copy, losing what was changed in it. Each is measured after the changes before it in the list. Repeat the same call with "confirm": true once all of it is meant. A document holds at most ${DOCUMENT_LIMIT / MB} MB, and read_structure answers how full it is. While a document is full, or its collection stores all it may, only removals are made: deleting a record, field, table, block, choice or link, clearing a schedule's outcome, setting values to null, and clearing text or cutting words from it. Any other change is refused with the reason, and so is a list that would take a document past its limit, whole. To test a list without making it, send it to what_if, which takes the same changes, makes nothing and answers whether change_document would refuse it and why, what it would do beyond what it names, that it would change nothing, or what it would create; send it to change_document to make it.`

/** What each kind of change takes, given to an agent when it asks and not before. */
const CHANGE_REFERENCE = {
  structure: `Tables, fields and choices. A document keeps its records in tables: one table for each kind of thing it keeps track of, tied together by reference fields. Every field and every record belongs to exactly one table.
- add_table { name }, change_table { table, name }, delete_table { table } which removes its fields and records too.
- add_field { table, name, kind, target?, several?, listed?, owned?, choices?, hidden?, unique?, calc? } kind is one of text, number, checkbox, date, choice, richtext, link, document, schedule, counter, calculated, person, reference. table is the id of the table whose records get the field. A reference field holds one record of a table: target is that table's id, its own included. With several true it holds any number of them, each a link (tasks and the people assigned to them); a table between the two is only for a link that needs fields of its own. Setting several back to false keeps the first each record pointed at and removes the rest. With listed true, the page of the record it points at shows a list of the records pointing there (a restaurant's page lists its orders); nothing is listed otherwise. With owned true its record belongs to the record it points at and delete_record on that one deletes it too, at every depth (an order goes with its restaurant); otherwise deleting what it points at only leaves the field empty. An owned field that holds several deletes its record once the last record it points at is deleted. There is no field that holds a list of records: what a record has many of is a table of its own with an owned reference back (each order belongs to a restaurant). choices is a list of names for a choice field.
- change_field { field, name?, kind?, index?, target?, several?, listed?, owned?, hidden?, unique?, calc? } index is its position among its sibling fields, from 0. kind changes a field between text, number, checkbox, date, link and choice: values that read as the new kind are converted, and the rest are no longer values of the record but stay stored, listed under unfit when records are read, until set_values writes or clears that field. required (a value is expected), description (what the field is for), default (the value a new record starts with, null for none) and limits ({ min?, max? } on a number, { minLength?, maxLength?, pattern? } on text, null for none) are rules: a value that breaks one is flagged to whoever reads it and never refused. add_field takes them too. calc is { over, sum } on a calculated field: over is a reference field, in any table, that points at this field's records, and each record then shows how many point at it (a restaurant's count of orders), or with sum, a number field of those records, their total.
- delete_field { field } removes the field and every value in it.
- add_choice { field, name }, rename_choice { choice, name }, delete_choice { choice }
- apply_template { template } gives a document one of the app's templates: its tables, fields, choices and blocks. template is one of the keys create_document's template takes, and that tool already applies it to the document it makes, so this is for a document that was made without one. It is refused for a document that already has any table, field or block.
- name_records_by { of, field } says which text field the records of a table are called by wherever one is referred to: in a reference, a breadcrumb, a conflict or history. of is the table's id. Without it they are called by their first text field. read_structure gives the field in use as "nameBy".
- settle_conflict { map, id, key, value } says which value holds where read_structure lists a conflict: an entry of its conflicts, each { map, id, key, standing?, candidates: [{ value, by, name }] }, is a name, part of a configuration or a place that users set at the same time without seeing each other's change. Configuration in conflict takes no effect until it is settled: the field or table reads as if it were not set, leaves it out of its structure and lists it under its "unsettled", so a field is not hidden, required, unique, limited, described, owned or unlisted by it, a new record gets no default from it, a calculation whose source is in conflict has no value on any record, and a table whose naming field is in conflict has no nameBy and every record's name is unsettled. Writing that part of the configuration with change_field or name_records_by settles it too. A name, a type, what a reference points at, whether it holds several, and a position stand as combining the changes left them meanwhile, and standing is that value. value must be one of the candidates' values. A conflict over a record's own value is on the record instead, listed under its conflicts when records are read, and is settled with settle_conflict { record, field, value }, value one of that field's candidates, or by writing the field with set_values.`,
  blocks: `Blocks: everything a document shows of its tables. Copying a block and placing a saved one are under saved, and a block with a script of its own under code.
- add_block { block, in?, index?, id? }, change_block { block, set }, move_block { block, in?, index? }, delete_block { block } keep the document's blocks. A block is one thing the document shows, stored on its own and naming the block it sits in. Blocks are everything a document shows: one that holds none shows nothing. read_structure with full lists them under "blocks" from the top down, each before what it holds, with "in" the block it sits in (null: the top of the document). add_block answers the new block's id; give "id" to choose it, which is how a block names one made later in the same list. "in" is the block to put it inside, "index" its place among the blocks there, from 0, and without it the block goes last. change_block sets only the parts of its configuration given in "set" and clears one given as null; a block keeps its kind. move_block with "in" null puts a block at the top. delete_block removes a block with everything inside it, and a row that opened any of them then opens nothing. block is one of:
  { kind: "table", name?, of, fields, through?, opens?, nestBy?, children?, aggregates?, search?, readOnly?, filters?, sort?, groupBy? } records of the table "of" as rows of cells edited in place. fields is "all", every field the table has with new ones included, or a list of field ids in the order shown. With nestBy it shows one level at a time, the top first, and filters, sort, groupBy and aggregates apply to the level on show. Each row has a button that shows the records under it in the same table, under a trail that leads back up. children is the heading of a column that takes that button's place and counts the records under each row; it is never needed to reach them.
  { kind: "list", name?, of, fields, through?, opens?, nestBy?, tick?, numbering?, emptyGroups?, search?, readOnly?, filters?, sort?, groupBy? } a line for each record, the first field what it is called. The line's fields are edited where they are, and opens adds a button to the line that opens it. A line is added by typing what it is called. tick is a checkbox field drawn as a box at the start of each line, which makes the list a checklist. With nestBy each line stands indented under the one it points at, the whole tree at once, and is moved in and out by indenting, outdenting or dragging. numbering numbers the lines by where they stand: a list of { style, joined? } for each depth from the top, the last serving every deeper one, with style one of "1", "A", "a", "I", "i", "none" and joined true putting the number of the line above before it (1.2.3). An outline is a list with nestBy and numbering. With groupBy there is a line for each group instead.
  { kind: "upcoming", name?, of, field, days?, through?, opens?, readOnly?, filters? } what is coming for the records of the table "of" by its schedule field "field": the occurrence due now for each record, overdue or not, and the ones its pattern yields over the next days (60 unless given), soonest first. The occurrence due now is marked done from its line unless readOnly. filters say which records it covers, through narrows it as it does a table, and opens is a record block of the same table at the top of the document that a line opens. It has no sort or groupBy: it is in date order. read_records with the block reads the records that have a schedule there, each with what is due.
  { kind: "record", name?, of } lays out one record of the table "of": the blocks inside it are handed that record. At the top of the document it is a page a row opens.
  { kind: "field", field, readOnly? } one field of the record it is handed, so it sits inside a record block of that field's table, straight in it or inside a stack, tabs or columns there.
  { kind: "text", name?, editable?, plain? } formatted text of its own. editable true lets users type into it while using the document; without it, it is fixed wording.
  { kind: "stack", name?, heading? } the blocks inside it one under another, under the heading. { kind: "tabs", name?, heading? } the blocks inside it one at a time, each tab called by its block's name. { kind: "columns", name?, heading? } the blocks inside it side by side, each as wide as the others, and one under another on a narrow screen.
  A stack, tabs, columns or record block passes on the record it was handed, and may carry filters, sort and groupBy that reach the tables and lists inside it, as a query run on another's results; of these an upcoming block takes the filters. through, on a table or list inside a block that hands it a record, is a reference field of its own table: it then shows only the records pointing at that record through it, and a record added there points at it too. opens is the id of a block at the top of the document that a row opens: a record block of the same table, handed the row's record, or on a grouped list a table or list of the same table, narrowed to the group. Opening is a button added to the row, and what the row shows stays edited where it is. Without opens a row opens nothing. A list of changes that makes a row open a block that does not exist is refused, and a row already opening one, as combining users' changes can leave it, is left for a user to settle: read_structure with full marks its block opensMissing true, and change_block setting opens to another block or null settles it. nestBy is a reference field of the block's table that points at that same table and holds one record: each record is then drawn under the one it points at. Nothing about the table nests it, and another block may show the same records flat or nested by another field. Records that point at each other in a circle are drawn once, with a pointer back where the circle closes. filters is [{ field, test, value? }] with test one of empty, filled, contains, is, isNot, below, above, and keeps only records that pass every one. sort is [{ field, descending }], each key ordering within the one before, and is the order the records are always drawn in, in place of the order set by hand. groupBy is a list of field ids whose values gather the records, each within the one before: under headings on a table, and on a list as a line for each group, where a field the list is not grouped by shows that field of every record in the group. emptyGroups true keeps the line of a group whose records the filters all leave out. aggregates, on a table, is [{ field, kind }] with kind one of sum, count, average, min, max, each shown under each group and under everything shown: count is of the records holding anything in the field and the rest read number fields. search true puts a box above the records that narrows them to those holding what is typed. readOnly true makes the block only show: nothing in it can be changed and no record added. A stack, tabs or record block skips any filter, sort or group on a field the records of a block inside it lack, and a block a row opens is not inside the block the row is on and takes nothing from it. Inside a record or stack, a table or list stands under its name. The document opens on the first block at its top that no row opens and is not a record block, and offers the others like it in its menu; the first is called Default until it is named. Example, orders under their restaurant: add_block { id: "places", block: { kind: "list", name: "Restaurants", of: restaurants, fields: [name], opens: "place" } }, add_block { id: "place", block: { kind: "record", of: restaurants } }, add_block { in: "place", block: { kind: "field", field: name } }, add_block { in: "place", block: { kind: "table", name: "Orders", of: orders, through: order's restaurant field, fields: "all" } }.`,
  saved: `Copies of blocks, and blocks saved to be placed again.
- duplicate_block { block } places a second copy of a block beside it, with the blocks inside it and those its rows open, wired to the same tables and fields. place_block { saved, collection?, filling?, make?, unwired?, in?, index?, replace? } places a copy of a saved block: saved is its id from the saved_blocks tool and collection the collection it is saved to, the document's own when left out. That tool saves one too: save { document, block, name?, over? } saves the block with the blocks inside it and those its rows open, and with over, the id of a saved block, replaces that one, whose placed copies then offer the newer version. A person's own Private collection holds the blocks saved for them alone. A saved block that holds a coded block is listed with code true and saver { by, name }: by is the writer id Mind Meld recorded sending what it holds now, as read_history gives writers in describe_changes history, and name is what to call it today, "Unknown" where nobody was recorded. Its copy says so where it is placed. A saved block holds no data and names no table or field: each it needs is a slot, a table slot such as "t1" and its field slots such as "t1.f1". Slots are filled unasked by the table of the same name, or the only table with every field the slot needs, and its fields of the same name and kind. filling { slot: id } says the rest, or anything else. make lists slots to make something for instead: a table slot gets a new table with every field it needs, a field slot a new field in the table that fills its table slot. The change is refused, saying which, while a slot is neither filled nor made, unless unwired is true: the copy is then placed lacking those, its blocks that name them show nothing but what they lack, and read_structure with full lists that under each such block as "lacks". Placing it again with replace, filled or made, wires it. replace is the id of a copy placed earlier from the same saved block, which the newer version takes the place of, wired as the copy was. Both answer the id of the new copy's own block.
- set_origin { block, origin } records which saved block a block is a copy of, which is what offers it the newer version once that is saved over: origin is { collection, block, version, filling, pieces }, with filling { slot: id } and pieces the ids of the copy's blocks, its own first. Saving a block with the saved_blocks tool already records this for the block saved.`,
  code: `Coded blocks: a block with markup and a script of its own, for what no other block shows, such as a chart, a board or a calculator. It is added, changed, moved and deleted as any block is (see blocks).
  { kind: "code", name?, uses?, html?, script?, readOnly? } uses is { name: { table, fields?: { name: field id } } }: the tables its script reaches and the fields of each, under the names the script calls them. A name is letters, digits and _, not starting with a digit. The script is told of nothing else in the document, so wire every field it shows or sets. change_block sets uses whole. html is the markup shown before the script draws and script is JavaScript, each at most 100000 characters. readOnly true leaves the script able to read and unable to change.
- Where it runs: apart from the app, in a worker of its own. There is no document, window, network, import or storage there, and nothing of the page around the block. The script is the body of an async function, so it may await at its top, and is handed three things: data, render and on. If it throws, the block stops and shows the message.
- data.tables is { name: { name, fields: { name: { name, kind, choices?, target?, several? } } } } by the names in uses: the inner name is what users call the table or field, choices is [{ id, name }], and target is the name in uses of the table a reference field points at, when that table is wired too. data.record is the id of the record the block is handed inside a record block, or null. data.readOnly is true where nothing can be changed: the block is readOnly, the reader cannot change the document, or it is being edited or looked at in history.
- await data.read(table name) answers every record of that table, each { id, values, due?, outcomes?, unfit?, conflicts? (each field's candidates { value, by, name }) } keyed by the field names in uses, with values in the forms read_records gives them.
- await data.change(change or [changes]) makes changes to records, all or none, and answers [{ change, as?, id }] for what they created. The changes are those of the records group with table and field names from uses in place of ids: adding, setting, moving and deleting records, counting, adding and removing a link, and schedule outcomes. A record id is still a record id. Anything else is refused, as is a record of a table that is not wired, and the promise rejects with an Error saying why. A script cannot accept what its changes do beyond what they name, such as a delete that takes other records with it: the person in front of the block is asked, and the promise rejects if they decline.
- data.watch(fn) calls fn after anybody changes the document, the script included. Read again and draw again there.
- render(html, selector?) draws markup in the block, or inside the one element the selector finds, replacing what was there. Markup keeps structure, text, tables, form controls, inline style, <style> and SVG. Scripts, frames, forms, on... attributes and anything loaded from an address are taken out: a picture is an img or SVG image with a data: address, and a link leads nowhere, so hear its click with on. The block is as wide as its place and as tall as what is drawn.
- on(type, selector, handler) hears type on any element matching selector, drawn now or later. type is one of click, dblclick, input, change, keydown, keyup, pointerdown, pointerup, pointermove, focusin, focusout. handler gets { type, target, inputs, key?, x?, y?, shift, ctrl, alt, meta }: target is the matched element as { id, name, value?, checked?, data } with its data- attributes under data, and inputs is what every control with a name holds, by name. Put a record's id in data-id to know which row was acted on.
- Example of such a block, tasks counted by status with a box that adds one: { kind: "code", name: "Tally", uses: { tasks: { table: tasks table id, fields: { title: its name field id, status: its choice field id } } }, html: "<ul id=tally></ul><input name=title><button id=add>Add</button>", script: "const draw = async () => { const rows = await data.read('tasks'); render(data.tables.tasks.fields.status.choices.map((c) => '<li>' + c.name + ': ' + rows.filter((r) => r.values.status === c.id).length + '</li>').join(''), '#tally') }; on('click', '#add', (e) => data.change({ op: 'add_record', table: 'tasks', values: { title: e.inputs.title } })); data.watch(draw); await draw()" }. Text from records goes into markup as markup, so replace & and < in it first.`,
  records: `Records:
- add_record { table, values? } table is the id of the table the record is added to.
- set_values { record, values } values is { field id: value }. null clears a value. Writing a field settles a conflict on it: a record read with conflicts { field id: [{ value, by, name }] } has fields that users set at the same time without seeing each other's value, where none of the values stands until one is written. In every conflict, by is the writer id Mind Meld recorded setting that value, as read_history gives writers in describe_changes history, and name is what to call it today, "Unknown" where nobody was recorded. text: string, which may run over several lines. number: number. checkbox: boolean. date: "YYYY-MM-DD". choice: a choice id, from read_structure with full. link: an http(s) address. document: "document_" followed by a document id. person: an account id from list_members, or of someone the document already names who has since left. reference: the id of a record of the field's target, or where the field holds several, the list of every id it points at, in order. richtext: Markdown, replacing the whole text. schedule: { start: "YYYY-MM-DD", repeat, until?, time?: "HH:MM", zone?: IANA zone } where repeat is { kind: "none" } | { kind: "daily" | "monthly" | "yearly", every } | { kind: "weekly", every, days: [0-6, Sunday is 0] } | { kind: "after", every, unit: "day" | "week" | "month" | "year" }.
- move_record { record, index, among?, nestBy? } index is its position among all the records of its table, from 0. With among, a list of record ids, it is its position among those: the rows of a block as it shows them, top to bottom, so the records the block does not show keep their places around it. A record is put beneath another by setting the reference field its block nests by, with set_values (null for the top). With among and nestBy, that field, the record takes the place of the row it lands on, under whatever that row is under, and the records under it come along.
- delete_record { record } removes it and every record owned by it, at every depth.
- count { record, field, by } adds to a counter field.
- add_link { field, from, to, index? }, move_link { field, from, to, index }, remove_link { field, from, to } add, place and remove one record a reference field that holds several points at: from is the record holding the field, to the record pointed at.
- set_outcome { record, field, scheduled, state, on?, movedTo? } records what happened to the occurrence of a schedule that falls on the date "scheduled": state is done, skipped or open. clear_outcome { record, field, scheduled } forgets it.`,
  text: `Text: a record's richtext field, named by record and field, or a text block's own words, named by block in their place. A text or markdown document is one text block, and read_records with that block reads it.
- edit_text { record, field, find, replace } or { block, find, replace } replaces the one place the Markdown "find" occurs. Prefer this for small edits.
- write_text { record, field, markdown, base? } or { block, markdown, base? } stores new Markdown. Pass as "base" the Markdown you read before editing, so only the parts you changed are touched and other users' typing elsewhere is kept; the write is refused if they changed the same part, and you should read the text again.`,
  reading: `Reading a document, with read_structure and read_records. Nothing here is a change.
- read_structure answers, under tables, each table with its fields by id, name and kind, and its naming field as nameBy. A reference field's target is the table it points into. A field or table lists under "unsettled" the parts of its configuration that are in conflict, which take no effect until settled and are absent from its structure: settle_conflict in the structure group says more. With full it also gives the ids of each choice, the other details of a field, the blocks the document shows under "blocks" and anything in conflict under "conflicts". Read as the document is now, it says under "size" how full it is: { bytes, limit, full }, bytes being what its contents take and full true once they reach the limit, after which it takes only removals.
- read_records answers a page of records, each with all its values keyed by field id, with "total" and, when there are more, "next" to pass as cursor. With table, that table's records. With block, what that table or list block shows: the records passing its filters and those of the blocks around it, in its order, with only the fields it shows, and for a text block its words as { text } in Markdown. With record, that one record and, under "referring" for each reference field pointing at it, the id and name of the first records there.
- In values, rich text is Markdown, a reference that holds several is the ids it points at, and a schedule is its pattern, with "due" giving its next open date. The records group says what form each kind of value takes.
- A value in conflict has no value until it is settled, and nothing worked out from it has one either. A record lists under "unsettled" the ids of its fields with no value for that reason, each absent from values: a field in conflict, whose candidates are under "conflicts", each { value, by, name } as set_values in the records group says, and a calculated field that counts or adds up a value in conflict, or records whose reference in conflict could settle on this one. A record named by a field that is unsettled has "nameUnsettled": true, and its name is "Unsettled". A block or a list under "referring" reads apart, under "unplaced", the records it cannot place: those whose reference to the record handed, value a filter tests, value it sorts by or schedule is unsettled. A filter places a record whose candidates all pass, and leaves out one whose candidates all fail. unplaced is not paged and not counted in total.
- Both take version, from read_history, to read the document as it stood then.`,
  history: `Reading the past, with read_history, and putting it back with change_document.
- It answers with sessions, newest first: stretches of work with less than an hour of quiet inside them, each { from, to, by, structure, steps }, and a page counts steps, so a session can run on into the next page. Steps: each is { version, from, to, by, structure, seen? }. by is the writer ids of who made it: an account id for a person, "agent:" before an account id for that person's agent, "agent" for an agent acting for nobody, "system" for Mind Meld itself flagging values users set without seeing each other's, and "unknown" when nobody can be told. The answer's names gives, for each id in the page, what to call it as it is called today: the person's name, "Agent of" and their name, "Deleted account" or "Agent of deleted account" for an account that is gone, "An agent", "Mind Meld" or "Unknown". It names former members of the collection too. seen is what its author had on screen as they made it, { block?, record?, where? }: the block the document was open on, the record it was opened on and the values its records were narrowed to. It is missing where Mind Meld was not told, as for an agent's change or one made offline. One user's changes to one field are one step, as is a single change made to several places at once, and older steps are combined a day at a time. structure is true when fields, choices or tables changed in the step rather than records only. "oldest" is the earliest state still kept, itself a version. History is kept for a number of days that a collection's editors set, or else that the person who created the document set as their default.
- Pass a version to read_structure or read_records to read the document as it stood after that step. The version just before a step with structure true shows the old structure with the data that was in it, which is what to read when moving changes made against the old structure into the new one.
- Four changes put back what a version held, each made with change_document like any other and recorded in history as one change on top of everything since, by you as the person's agent. version is a number: a step's version from read_history, or the number read_history gives as oldest, and it means the document as it stood after that step, or the oldest state kept. To undo what a step did, restore from the version before it, which is the step listed after it in the history (it is older), or the oldest number for the first step kept. A version older than what history keeps, or one that never was, is refused. A restore that finds the document already as the version had it changes nothing.
- restore_version { version } makes the whole document, its structure and everything in it, what it was at that version, and history marks the step as restoring it. It is refused for the oldest number, the state no step made.
- restore_record { version, record } brings back a record the version held, with the records that belonged to it. It is refused when the version does not hold it, while it is in the document, or when its table has since been removed.
- restore_field { version, record, field } puts one field of one record back the way the version had it. It is refused when the record has since been deleted, the field removed or made a different kind, or the choice or record it held has since been deleted.
- restore_removed_field { version, field } brings back a field the version held, with its choices and what each record still in the document held in it. It is refused when the version does not hold it, while it is in the document, or when its table has since been removed.
- With lost, it answers under "lost" the places where combining users' changes lost something, each { kind, version, at, where, kept?, dropped, reason? }. kind "conflict": two users set the same value without seeing each other's; kept is the value left stored and dropped the other, each { by, value }, by a writer id named under names as for steps; on a record's field both stay flagged under the record's conflicts until a user writes the field. kind "late": a value written, usually offline, into something deleted meanwhile; with reason "removed" its record or entry was gone and the value was discarded, and with reason "no field" its field was gone and the value is stored where nothing shows it. where is { map, id, key }: the map ("records", "fields" and so on), the id of the entry in it and the key written, which for a record is a field id; null when that could not be told. version is the step the change arrived in: read the version before it to see what the value was written against.`,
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
    description: 'The collections this account belongs to, with its role in each: an editor can change documents, a reader can only read them.',
    input: z.object({}),
    readOnly: true,
    run: async (access) => (await online(access.db, access.userId, access.runtime).collections()).collections,
  }),
  tool({
    name: 'list_members',
    title: 'List members',
    description: 'The members of a collection and their roles. A person field holds one of these account ids.',
    input: z.object({ collection }),
    readOnly: true,
    run: async (access, args) => {
      const { members } = await readOnline(access, args.collection, { of: 'members' })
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
      const { documents, folders } = (await access.rooms(listRoomOf(args.collection), { call: 'read_contents', of: 'documents' })) as { documents: ListedDocument[]; folders: Folder[] }
      const byId = new Map(folders.map((folder) => [folder.id, folder]))
      // The folders as read have already had any loop broken, so this walk ends.
      const path = (id: string | null): string[] => {
        const folder = id === null ? undefined : byId.get(id)
        return folder ? [...path(folder.parent), folder.title] : []
      }
      return documents.map(({ id, title, icon, folder }) => ({ id, title, icon, ...(path(folder).length > 0 ? { folder: path(folder).join(' / ') } : {}) }))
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
      const role = await collectionRole(access, args.collection, true)
      const [made] = await changeContents(access, args.collection, role, { op: 'add_document', title, ...(args.template ? { template: args.template } : {}) })
      const { id, icon } = (await access.rooms(listRoomOf(args.collection), { call: 'read_contents', of: 'documents', id: made!.id })) as ListedDocument
      const listed = { id, title, icon }
      return access.origin ? { ...listed, link: `${access.origin}/#/${encodeURIComponent(args.collection)}/document/${id}` } : listed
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
      const { collectionId, role } = await documentAccess(access, args.document, true)
      await changeContents(access, collectionId, role, { op: 'change_document', document: args.document, title })
      return null
    },
  }),
  tool({
    name: 'read_structure',
    title: 'Read structure',
    description:
      "A document's structure: its tables, each with its fields by id, name and kind, and how full the document is. Read this before reading or changing records, whose values are keyed by field id. With full, also choice ids, blocks and every other detail.",
    input: z.object({ document, full: z.boolean().optional().describe('Give every detail. Needed for choice ids and blocks.'), version }),
    readOnly: true,
    run: async (access, args) =>
      named(access, await access.rooms((await documentAccess(access, args.document, false)).room, { call: 'structure', ...(args.full ? { full: true } : {}), ...(args.version === undefined ? {} : { version: args.version }) })),
  }),
  tool({
    name: 'read_records',
    title: 'Read records',
    description:
      "Read records a page at a time, each with its values keyed by field id. Give one of table, block or record: a table's records, what a block shows, or one record with the records that refer to it. describe_changes reading says what each answers in full.",
    input: z.object({
      document,
      table: z.string().optional().describe("Read this table's records."),
      record: z.string().optional().describe('Read only this record.'),
      block: z.string().optional().describe('A table, list or text block id, given on its own, or with record where the block shows the records pointing at the record it is handed.'),
      limit: z.number().int().min(1).max(200).optional().describe('Records per page. 50 when left out.'),
      cursor: z.string().optional().describe('The "next" of the page before.'),
      version,
    }),
    readOnly: true,
    run: async (access, args) => {
      const { document: id, version: past, ...query } = args
      return named(access, await access.rooms((await documentAccess(access, id, false)).room, { call: 'records', query, ...(past === undefined ? {} : { version: past }) }))
    },
  }),
  tool({
    name: 'read_history',
    title: 'Read history',
    description:
      'The document\'s history, newest first; with lost, values lost where users\' changes were combined. Who made each is a writer id: an account id for a person, "agent:" and an account id for that person\'s agent, "agent" for an agent acting for nobody, "system" for Mind Meld itself, or "unknown" when nobody can be told. names gives what to call each id in the page as it is called now, "Deleted account" for an account that is gone. See describe_changes history.',
    input: z.object({ document, lost: z.boolean().optional(), limit: z.number().optional(), cursor: z.string().optional() }),
    readOnly: true,
    run: async (access, args) => {
      const { room } = await documentAccess(access, args.document, false)
      const limit = args.limit === undefined ? {} : { limit: args.limit }
      if (args.lost) {
        const page = (await access.rooms(room, { call: 'lost', ...limit, ...(args.cursor === undefined ? {} : { cursor: args.cursor }) })) as { lost: { kept?: { by: string } | null; dropped: { by: string } }[] }
        return { ...page, names: await namesFor(access, page.lost.flatMap((lost) => [lost.dropped.by, ...(lost.kept ? [lost.kept.by] : [])])) }
      }
      const before = Number(args.cursor)
      const page = (await access.rooms(room, { call: 'history_page', ...limit, ...(args.cursor !== undefined && Number.isSafeInteger(before) ? { before } : {}) })) as { sessions: { by: string[] }[]; next?: number }
      return { ...page, ...(page.next === undefined ? {} : { next: String(page.next) }), names: await namesFor(access, page.sessions.flatMap((session) => session.by)) }
    },
  }),
  tool({
    name: 'describe_changes',
    title: 'Describe changes',
    description:
      'The reference for one part of the app, read before the first change of that kind: the operations change_document and what_if take there and the fields of each. structure: tables, fields and choices. blocks: what a document shows. saved: copying a block and placing saved ones. code: a block with markup and a script of its own. records: adding, setting, moving and deleting records, links, counters and schedule outcomes. text: editing rich text. reading: what read_structure and read_records answer. history: read_history, and restoring what it holds.',
    input: z.object({ group: z.enum(CHANGE_GROUPS) }),
    readOnly: true,
    run: async (_access, args) => ({ how: HOW_CHANGES_WORK, operations: CHANGE_REFERENCE[args.group] }),
  }),
  tool({
    name: 'change_document',
    title: 'Change document',
    description: "Change a document's fields, blocks, records and text. Returns the id of everything the changes created. To test a list without making it, use what_if.",
    input: z.object({
      document,
      changes: z.array(z.looseObject({ op: z.string() })).min(1).describe(CHANGES),
      confirm: z.boolean().optional().describe('Accept everything the changes do beyond what they name, after a call without it answered with those consequences.'),
    }),
    readOnly: false,
    run: async (access, args) => {
      const { room, collectionId } = await documentAccess(access, args.document, true)
      const { changes, people } = await prepared(access, collectionId, args.changes)
      const result = await access.rooms(room, { call: 'change', changes, people, ...(args.confirm ? { confirm: true } : {}) })
      // The collection's list is where the app reads when a document last changed.
      await access.rooms(listRoomOf(collectionId), { call: 'touch_listed', id: args.document })
      return result
    },
  }),
  tool({
    name: 'what_if',
    title: 'What if',
    description:
      'Test a list of changes without making it: answers what change_document would do with the same list, and changes nothing. Its "would" is "refuse", with message and reason saying why; "need_accepting", with the consequences change_document would answer and need confirmed; "change_nothing", where the list is valid and leaves the document as it is; or "go_through", with what it would create, whose ids change_document makes afresh.',
    input: z.object({ document, changes: z.array(z.looseObject({ op: z.string() })).min(1).describe(CHANGES) }),
    readOnly: true,
    run: async (access, args) => {
      const { room, collectionId, role } = await documentAccess(access, args.document, false)
      // Open to whoever may read the document, and answering for them what change_document would.
      if (!canWrite(role)) return { would: 'refuse', message: READ_ONLY_DOCUMENT, reason: READ_ONLY_DOCUMENT }
      const { changes, people } = await prepared(access, collectionId, args.changes)
      return access.rooms(room, { call: 'what_if', changes, people })
    },
  }),
  tool({
    name: 'saved_blocks',
    title: 'Saved blocks',
    description: "A collection's saved blocks, each with the slots it needs. save first saves a document's block there, delete first takes one away. Placing one in a document is a change: see describe_changes saved.",
    input: z.object({ collection, save: z.object({ document: z.string(), block: z.string(), name: z.string().optional(), over: z.string().optional() }).optional(), delete: z.string().optional() }),
    readOnly: false,
    run: async (access, args) => {
      const role = await collectionRole(access, args.collection, args.save !== undefined || args.delete !== undefined)
      const list = listRoomOf(args.collection)
      // Asked for by name, so what goes with it is accepted with the call.
      if (args.delete !== undefined) await changeContents(access, args.collection, role, { op: 'delete_saved', saved: args.delete }, true)
      if (args.save) {
        const { document, block, over } = args.save
        const { room } = await documentAccess(access, document, true)
        // Saved over another, it keeps what that one is called unless it is given a name.
        const name = args.save.name ? cleanTitle(args.save.name) : over ? ((await access.rooms(list, { call: 'read_contents', of: 'saved', id: over })) as { saved: { name: string } }).saved.name : undefined
        const lifted = (await access.rooms(room, { call: 'lift', block, ...(name ? { name } : {}), ...(over ? { over: { collection: args.collection, block: over } } : {}) })) as { saved: SavedBlock; wired: Record<string, string>; pieces: string[] }
        // The room records who saved it: the person's agent, as history says it.
        const [added] = await changeContents(access, args.collection, role, over ? { op: 'save_over', saved: over, block: lifted.saved } : { op: 'save_block', block: lifted.saved })
        // The block is the first copy of what was saved, so it can be saved over it later.
        await access.rooms(room, { call: 'adopt', block, origin: { collection: args.collection, block: added!.id, version: added!.version!, filling: lifted.wired, pieces: lifted.pieces } })
      }
      const listed = (await access.rooms(list, { call: 'read_contents', of: 'saved' })) as { saver?: { by: string; name?: string } }[]
      const savers = listed.flatMap((each) => (each.saver ? [each.saver] : []))
      if (savers.length === 0) return listed
      const names = await namesFor(access, savers.map((each) => each.by))
      for (const each of savers) each.name = names[each.by]!
      return listed
    },
  }),
]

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

const INSTRUCTIONS =
  'Mind Meld holds collections of documents that users edit together live. A document holds tables of records, with fields its users define and references tying the tables together, and blocks that say what it shows of them. Find a document with list_collections and list_documents, read its structure with read_structure, move through it with read_records, and before changing it call describe_changes for the kind of change you mean to make. After a change to its structure, read_history lists changes that ran into a conflict or arrived too late, and reaches the earlier structure and data they were made against. You act as the person who connected you and can do what their role in each collection allows. Other users may be changing it while you work: make small, targeted changes, and edit text with edit_text or write_text with "base" so their typing is kept.'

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
