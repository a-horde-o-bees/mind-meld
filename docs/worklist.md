# Worklist

The design rules in `CLAUDE.md` state intent, and the app falls short of several. This lists the work that closes the gap, what is still open from earlier plans, and what was decided against. An entry leaves this file when a test or the code carries it, and the file is deleted when the work lands.

## How an entry is worked

One entry at a time. The repo owner has picked what comes first: entries 41, 37, 39 and 38, in that order. Entries 42 to 45 and then 26 are worked beside them, in that order. After those, the order below: what is foundational comes before what is built on it, and "Builds on" names the entries an entry needs first. The session agent describes what is planned for the entry and the repo owner signs it off before anything is built. An entry may take more than one piece of work; the plan for it says which. When it lands, the remaining entries are updated with whatever the work changed.

## The channel and the kinds of data

Everything else reads, changes or describes data through these.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 3 | Decide which basic kinds the system makes visible | 5 |  | Guided by what stored data is made of: text, numbers, dates, choices, references, groups of named values. |
| 4 | Decide how a field's kind changes | 9, 10 | 3 | Proposed and unresolved: never in place. A conversion adds a new field with a recorded rule for deriving it from the old one, which is hidden and kept. |
| 5 | Let users define new kinds by combining system kinds | 5 | 3 | For example an address made of several basic fields. |
| 6 | Rework recurrence as a combination of basic kinds | 5 | 5 | Today the schedule behaviour is one kind the system defines whole. |
| 36 | Hold a person's typing in the paragraph they are in, and make it one change when they leave it | 8, 12 |  | Decided: the paragraph is the smallest thing typing changes. The editor works on its own copy while a paragraph has focus, and on leaving it sends one change through the channel, the way an agent's text edit is made: only the paragraphs changed are touched, and one that someone else changed meanwhile is a conflict kept for a user to settle. The editor is bound to the live text today, so each keystroke is a direct write and two people's edits to one paragraph are run together. Open: what others see while someone is in a paragraph; edits that span paragraphs, such as a paste or joining two; how a paragraph in conflict is shown, since it cannot be blank. |

## What a change tells its user

Needs only the channel.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 30 | Show both names where a name is in conflict | 12 |  | Some things read a name: a checkbox's row text is its field's name, a block's default name comes from its table or field, and a choice's name labels filters and groups. Each of those is unsettled with it. What the merge kept stands meanwhile, held as a todo test. A read already lists which settings of a field or table are unsettled, and the shape panel marks them. |
| 31 | Show a record whose place or nesting is in conflict in a group of its own | 12 |  | Above the rest, as not yet placed, with the rows nested under it. A block that sorts by a field does not read the order, and shows the record where the sort puts it. What the merge kept stands meanwhile, for a field's, a choice's and a table's order too, held as a todo test. A read already lists which settings of a field or table are unsettled, and the shape panel marks them. |
| 32 | Show a field whose kind is in conflict as an empty column | 12 |  | The values stay stored. A filter, sort, group or calculation that reads the field is unsettled too, and so is a block that filters by it. Which table a reference points at, and whether it holds one or several, behave as kind does. Required, unique and limits only flag values, so only the flagging is unsettled. What the merge kept stands meanwhile, held as a todo test. A read already lists which settings of a field or table are unsettled, and the shape panel marks them. |
| 33 | Flag a conflict over a block's own settings | 12 |  | Blocks are not among what is flagged today, so what the merge kept stands unmarked. The block then shows a placeholder. |
| 34 | Decide how a coded block is told a value is unsettled | 7, 12 |  | Open: a script that reads a value in conflict needs something it can test for. |
| 35 | Settle every conflict from one reconnect at once | 12, 14 |  | Proposed: reviewed in history, keeping one user's side across the places in conflict. It settles those places only: that user's other changes from the same time have already merged and stay. Each candidate records who wrote it today, and would need to record which merge it came from. Open: whether many rows reordered offline are usable without this. |

## What an interface is

Splitting code from configuration comes first; the rest of the interface work stands on it.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 9 | Store a block's code and its configuration separately | 6 |  | Today what is saved amounts to a block's settings. |
| 10 | Keep the components beneath blocks stable | 6, 7 | 9 | Blocks import system components, such as the widget for each kind of data. Custom and detached code must keep working as those change. |
| 11 | Store a custom block's code as the user wrote it | 6 | 9 | Script with its imports and styles, nothing unpacked or flattened. |
| 12 | Run every block sealed off, the system's own included | 7 | 9, 10 | Speed has not been measured. |
| 13 | Keep system blocks tied to the system, with code readable in place | 6 | 9, 12 | Making one editable copies it into the document and stops its updates, after a warning the user accepts or cancels. |
| 14 | Generate a block's settings view from the settings its code declares | 6 | 3, 9 | Gives custom blocks a settings panel, and setting changes a standard difference. |
| 15 | Reuse a block within a document by reference | 4 | 9 | Duplicating or placing a block inside a document makes a separate copy today. |
| 16 | Copy a block into a document once when it is brought in from elsewhere | 1, 4 | 15 | One copy per document, references within it. |
| 17 | A personal or shared switch on an interface | 1, 14, 15 | 9 | A personal interface is stored in the document like any other and listed only for its owner. It is not secret: other users can still find and open it. A user who may only read cannot make one. |
| 18 | Stop a file being carried inside a document as encoded text | 2 | 11, 12 | A coded block's markup can carry a picture inside it today, and a test allows that. Protections: the sealed frame refuses to show encoded pictures and media; saving refuses encoded-file addresses and long unbroken encoded runs; size limits on a value, an interface's code and a document. None is complete alone. |
| 19 | Keep both when two users edit one coded block's script at once | 12 | 11 | Markup and script are each kept whole when their box is left, so the last to leave wins today. |
| 21 | Lighter wiring when adding a custom block | idea | 14 | For example reading the names a script uses and asking the user to confirm them. |

## History

A standard difference needs the kinds of data settled, and for interface changes the split of code from configuration.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 41 | Name who made every change, wherever one is shown | 14, 15 |  | A name goes missing today in these ways. The value standing where a conflict was flagged is read as a candidate with no name, though the document records which device wrote it and history which person that device was. A device history has no record of is unknown; which cases cause that is not yet known. A writer whose account is gone, or whose name could not be looked up as the conflict was flagged, is left blank, though the document remembers the names of people who have left. An agent with no person behind it reads as "An agent". Who saved a block is written by the saver's own app or agent, so another member of the collection could write a different one. Proposed: survey every place a writer is shown, among them a conflict's candidates, history's steps, the glow on a recent edit and saved blocks; record each way a name is missing as a failing test; then name the writer from what the system recorded, and say "Unknown" where nobody can be named, never nothing. |
| 22 | Show every change in history as a standard difference, old beside new, the same for a person's change and an agent's | 14 | 3, 9 | Needs a difference display for every field kind, for structure changes and for interface changes. Choice fields cannot show old beside new today. Decided: an agent reads what a step changed with one read that takes the step and answers its difference, worked out by the system as it is for a person. Today a step says who made it and when, and an agent compares two versions itself. |
| 23 | Show one agent call as one reviewable step in history | 14 | 22 | History already names an agent's step after its person. |
| 24 | Remove showing a change in the block it was made in, as its author saw it | 14 | 22 | Built and held by tests today. To be removed on purpose, once the standard difference replaces it. |

## What an agent is given

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 37 | Keep a document's title in the document | 1, 8, 14 |  | Decided: the title is part of the document, so renaming is a change like any other, made through the channel and recorded in history. The collection's list relates to documents by id and keeps a copy of each title that the system refreshes when the title changes and nobody edits, so a collection is listed without opening every document and on a device that has never opened one. Today the title lives only in the collection's list. |
| 38 | Give an agent seven tools: `search`, `read`, `create`, `update`, `whatif`, `delete`, `guide` | 16 | 37, 39 | Decided: an agent can do everything the user it acts for can, apart from changing that user's account settings, and nothing narrows it further. `create` and `delete` act on a whole collection or document; `update` acts inside one, taking a list of operations on one collection or one document, made all or none, and is how anything inside a document is added, changed or removed. `create` makes a document new, from a template or as a copy. `read` with nothing but an id answers a summary that names the parameters that go deeper: with no id the collections, for a collection its documents and counts of members and saved blocks, for a document its title, tables with their fields, blocks in outline and what is in conflict. Parameters reach members, saved blocks, records, full schema detail, history and a past version. `search` finds collections and documents by title, and records within one named document, so it never opens every document. `guide` is the reference `describe_changes` gives today, by topic. `whatif` is a tool of its own, distinct from `read`: a read-only measurement of an `update`, which takes what `update` takes, makes nothing, and answers whether the list would be refused and why, what it would do beyond what it names, that it would change nothing, or what it would create. `search`, `read`, `whatif` and `guide` change nothing, so a client can let them run unasked. `delete` answers with what would go and needs `confirm`, as `update` does. A call to the wrong tool says which to use: adding a record with `create` is told it is an `update`. An operation on a collection: renaming it, its history settings, inviting, re-roling and removing members, saving and deleting a saved block. Replaces twelve tools in one go. The tools are the Worker's, built on the operations in `packages/document`. |
| 39 | Give a collection one channel, as a document has | 8, 16 |  | Decided: everything that reads or changes a collection, its members, its list of documents and its saved blocks goes through one set of operations, which the app's screens and an agent's tools both use. Today the app calls a web API for collections and members and writes the collection's list and saved blocks directly, and an agent's tools have their own calls for the few operations they offer, so each is written twice or not offered to agents. A test then holds that an agent's tools reach every operation. The operations belong in `packages/document`, which the app and the Worker share. |
| 40 | Keep a deleted document for as long as history is kept | 11, 14 | 39 | Set aside for now: a deleted document or collection stays deleted for good, as today. When taken up: a deleted document is kept, out of the collection's list, for the time the collection keeps history, and a user can see what was deleted and bring it back; moving a document to another collection leaves a deleted one where it was; an owner of the collection can clear deleted documents early to free storage. Open then: whether a deleted collection is kept the same way, and whose storage a deleted document counts against. |

## A collection and what it stores

Decided together: a collection has editors and readers and no owner, and storage is counted against the collection, not against an account.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 42 | Have a person accept an invitation | 15 |  | Decided: nobody is put in a collection; they are invited and join or decline. An invitation waits in the invited person's collections panel in a subdued frame until they choose, and opening it shows who invited them, with Join and Decline. An account may edit 10 collections, the Private one not counted, and may read any number; an invitation to edit, or a reader being made an editor, is refused past that with a message saying so. The panel groups the collections a person can edit above those they can only read. Whoever is in a collection already stays without being asked, and an account already editing more than 10 keeps them and can join no more. The cap on collections an account created goes. |
| 43 | Count storage against the collection | none | 42 | Decided: each collection holds 100 MB, the Private one included, and 1,000 documents; a document still holds 10 MB. A full collection stops taking changes to its own documents only, and nothing an account does elsewhere closes it. Account settings show a figure for each collection in place of one for the account. Today a document counts against the account that created it. |
| 44 | Discard a document's history before a date | 11, 14 | 43 | Decided: any editor of the collection can discard a document's history older than a date, after which the document is as if it began then. It is done once and changes no history setting: the account's default and the collection's own stay as set. It works while the collection is full, which is how a full collection is freed short of deleting documents. The room also answers how much history each day added. Open: how much discarding frees, since what a document holds now is kept and has not been measured apart from its history; and a document whose contents alone pass 10 MB still has no way out. An agent's tool for it comes with 38. |
| 45 | A screen for freeing a collection's storage | 10, 11, 16 | 44 | Decided: one collection at a time. Fixed at the top: what the collection stores of its 100 MB, coloured past 90% and again past 100%, changing as the person adjusts; a slider by day from the start of its history to today with its date floating above; Reset all; and a button naming how much would be freed, which opens the step that says it cannot be undone. Under it each document with its folder path, a filled chart of the history each day added on the document's own scale, and a line with a handle and a floating date. The slider moves every document's line; dragging a document's handle gives it a date of its own that the slider then leaves alone, and its Reset rejoins the slider. Each document has Drop history, which moves its line to today, and Delete document, and reads "Frees X of Y" with only X coloured. Only the handle drags, so touching a chart scrolls the page, and a date can be typed. Charts load as they come into view, largest document first. |
| 26 | Tell a user a document is not saving | 9 | 43, 45 | Decided: where a document's changes are not being taken, "Not saving" stands where "Live" does, with why and a way to the screen that frees storage, for anyone who can edit it. The reasons: the collection is full, the document is over 10 MB, or a new document was refused because the collection has all it may hold. What is typed meanwhile stays on the device and is sent when the room takes changes again. An open copy asks the room to look again when its tab comes back into view, never on a timer. |

## Stands alone

Nothing here waits on anything above.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 27 | Decide what happens to data that only grows | 2 |  | Logs, and counters that keep one subtotal per editing session. Out of scope so far beyond the account storage limit. |
| 28 | Review the whole app against accessibility practice | none |  | Followed as general good practice; needs a fuller check than one rule could hold. |
| 29 | Bulk editing for users in the interface | idea |  | A coded block is a user's bulk tool today. |

## Before the next release

List the live site's documents before `dev` is merged into `main`. Documents made before blocks were not converted, and show a notice in place of their old screens.

## Decided against

| Idea | Why |
|---|---|
| File uploads to account storage | Storage cost is low. It makes the app a file-sharing service, with the store review and illegal-content exposure that brings. |
| A rule that a person can do by hand whatever an agent can | Its intent, that a person can see what an agent did, is carried by rule 14. Agent-only abilities are allowed. |
| Showing a reader only the running interfaces | Nothing in a document is secret from a user who may read it. |
