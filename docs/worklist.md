# Worklist

The design rules in `CLAUDE.md` state intent, and the app falls short of several. This lists the work that closes the gap and what is still open from earlier plans. An entry leaves this file when a test or the code carries it, and the file is deleted when the work lands.

## How an entry is worked

One entry at a time. The repo owner has picked what comes first: entries 39, 51, 52 and 38, in that order. After those, the order below: what is foundational comes before what is built on it, and "Builds on" names the entries an entry needs first. The session agent describes what is planned for the entry and the repo owner signs it off before anything is built. An entry may take more than one piece of work; the plan for it says which. When it lands, the remaining entries are updated with whatever the work changed.

## The channel and the kinds of data

Everything else reads, changes or describes data through these.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 3 | Decide which basic kinds the system makes visible | Users extend what the system provides by combining it |  | Guided by what stored data is made of: text, numbers, dates, choices, references, groups of named values. |
| 4 | Decide how a field's kind changes | The system may reject an invalid change as it is made, and says why<br>A change shows its side effects before it is made | 3 | Proposed and unresolved: never in place. A conversion adds a new field with a recorded rule for deriving it from the old one, which is hidden and kept. |
| 5 | Let users define new kinds by combining system kinds | Users extend what the system provides by combining it | 3 | For example an address made of several basic fields. |
| 6 | Rework recurrence as a combination of basic kinds | Users extend what the system provides by combining it | 5 | Today the schedule behaviour is one kind the system defines whole. |
| 36 | Hold a person's typing in the paragraph they are in, and make it one change when they leave it | A document or a collection changes only through the system<br>Users change a document at the same time, and no change is lost |  | Decided: the paragraph is the smallest thing typing changes. The editor works on its own copy while a paragraph has focus, and on leaving it sends one change through the channel, the way an agent's text edit is made: only the paragraphs changed are touched, and one that someone else changed meanwhile is a conflict kept for a user to settle. The editor is bound to the live text today, so each keystroke is a direct write and two people's edits to one paragraph are run together. Open: what others see while someone is in a paragraph; edits that span paragraphs, such as a paste or joining two; how a paragraph in conflict is shown, since it cannot be blank. |

## What a change tells its user

Needs only the channel.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 30 | Show both names where a name is in conflict | Users change a document at the same time, and no change is lost |  | Some things read a name: a checkbox's row text is its field's name, a block's default name comes from its table or field, and a choice's name labels filters and groups. Each of those is unsettled with it. What the merge kept stands meanwhile, held as a todo test. A read already lists which parts of a field's or table's configuration are unsettled, and the shape panel marks them. |
| 31 | Show a record whose place or nesting is in conflict in a group of its own | Users change a document at the same time, and no change is lost |  | Above the rest, as not yet placed, with the rows nested under it. A block that sorts by a field does not read the order, and shows the record where the sort puts it. What the merge kept stands meanwhile, for a field's, a choice's and a table's order too, held as a todo test. A read already lists which parts of a field's or table's configuration are unsettled, and the shape panel marks them. |
| 32 | Show a field whose kind is in conflict as an empty column | Users change a document at the same time, and no change is lost |  | The values stay stored. A filter, sort, group or calculation that reads the field is unsettled too, and so is a block that filters by it. Which table a reference points at, and whether it holds one or several, behave as kind does. Required, unique and limits only flag values, so only the flagging is unsettled. What the merge kept stands meanwhile, held as a todo test. A read already lists which parts of a field's or table's configuration are unsettled, and the shape panel marks them. |
| 33 | Flag a conflict over a block's own configuration | Users change a document at the same time, and no change is lost |  | Blocks are not among what is flagged today, so what the merge kept stands unmarked. The block then shows a placeholder. |
| 34 | Decide how a coded block is told a value is unsettled | Every interface runs sealed off from the rest of the system<br>Users change a document at the same time, and no change is lost |  | Open: a script that reads a value in conflict needs something it can test for. |
| 35 | Settle every conflict from one reconnect at once | Users change a document at the same time, and no change is lost<br>Every change to a document or a collection can be reviewed |  | Proposed: reviewed in history, keeping one user's side across the places in conflict. It settles those places only: that user's other changes from the same time have already merged and stay. Each candidate records who wrote it today, and would need to record which merge it came from. Open: whether many rows reordered offline are usable without this. |

## What an interface is

Splitting code from configuration comes first; the rest of the interface work stands on it.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 9 | Store a block's code and its configuration separately | An interface is code and configuration, stored apart |  | Today what is saved amounts to a block's settings. |
| 10 | Keep the components beneath blocks stable | An interface is code and configuration, stored apart<br>Every interface runs sealed off from the rest of the system | 9 | Blocks import system components, such as the widget for each kind of data. Custom and detached code must keep working as those change. |
| 11 | Store a custom block's code as the user wrote it | An interface is code and configuration, stored apart | 9 | Script with its imports and styles, nothing unpacked or flattened. |
| 12 | Run every block sealed off, the system's own included | Every interface runs sealed off from the rest of the system | 9, 10 | Speed has not been measured. |
| 13 | Keep system blocks tied to the system, with code readable in place | An interface is code and configuration, stored apart | 9, 12 | Making one editable copies it into the document and stops its updates, after a warning the user accepts or cancels. |
| 14 | Generate a block's configuration view from what its code says can be configured | An interface is code and configuration, stored apart | 3, 9 | Gives custom blocks a configuration panel, and configuration changes a standard difference. |
| 15 | Reuse a block within a document by reference | Each thing in a document is stored once | 9 | Duplicating or placing a block inside a document makes a separate copy today. |
| 16 | Copy a block into a document once when it is brought in from elsewhere | A document holds everything about itself<br>Each thing in a document is stored once | 15 | One copy per document, references within it. |
| 17 | A personal or shared switch on an interface | A document holds everything about itself<br>Every change to a document or a collection can be reviewed<br>Access is decided by the collection a document is in | 9 | A personal interface is stored in the document like any other and listed only for its owner. It is not secret: other users can still find and open it. A user who may only read cannot make one. |
| 18 | Stop a file being carried inside a document as encoded text | A document holds no files | 11, 12 | A coded block's markup can carry a picture inside it today, and a test allows that. Protections: the sealed frame refuses to show encoded pictures and media; saving refuses encoded-file addresses and long unbroken encoded runs; size limits on a value, an interface's code and a document. None is complete alone. |
| 19 | Keep both when two users edit one coded block's script at once | Users change a document at the same time, and no change is lost | 11 | Markup and script are each kept whole when their box is left, so the last to leave wins today. |
| 21 | Lighter wiring when adding a custom block | idea | 14 | For example reading the names a script uses and asking the user to confirm them. |

## History

A standard difference needs the kinds of data settled, and for interface changes the split of code from configuration.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 22 | Show every change in history as a standard difference, old beside new, the same for a person's change and an agent's | Every change to a document or a collection can be reviewed | 3, 9 | Needs a difference display for every field kind, for structure changes and for interface changes. Choice fields cannot show old beside new today. Decided: an agent reads what a step changed with one read that takes the step and answers its difference, worked out by the system as it is for a person. Today a step says who made it and when, and an agent compares two versions itself. |
| 23 | Show one agent call as one reviewable step in history | Every change to a document or a collection can be reviewed | 22 | History already names an agent's step after its person. |
| 24 | Remove showing a change in the block it was made in, as its author saw it | Every change to a document or a collection can be reviewed | 22 | Built and held by tests today. To be removed on purpose, once the standard difference replaces it. |

## What an agent is given

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 38 | Give an agent seven tools: `search`, `read`, `create`, `update`, `whatif`, `delete`, `guide` | Everything a user can do, apart from changing their own account settings, works on a phone, on a desktop and through an API | 39, 51 | Decided: an agent can do everything the user it acts for can, apart from changing that user's account settings, and nothing narrows it further. `create` and `delete` act on a whole collection or document; `update` acts inside one, taking a list of operations on one collection or one document, made all or none, and is how anything inside a document is added, changed or removed. `create` makes a document new, from a template or as a copy. `read` with nothing but an id answers a summary that names the parameters that go deeper: with no id the collections, for a collection its documents and counts of members and saved blocks, for a document its title, tables with their fields, blocks in outline and what is in conflict. Parameters reach members, saved blocks, records, full schema detail, history and a past version. `search` finds collections and documents by title, and records within one named document, so it never opens every document. `guide` is the reference `describe_changes` gives today, by topic. `whatif` is a tool of its own, distinct from `read`: a read-only measurement of an `update`, which takes what `update` takes, makes nothing, and answers whether the list would be refused and why, what it would do beyond what it names, that it would change nothing, or what it would create. `search`, `read`, `whatif` and `guide` change nothing, so a client can let them run unasked. `delete` answers with what would go and needs `confirm`, as `update` does. A call to the wrong tool says which to use: adding a record with `create` is told it is an `update`. An operation on a collection: renaming it, how long it keeps history, inviting, re-roling and removing members, joining it or declining an invitation to it, saving and deleting a saved block. Replaces twelve tools in one go. The tools are the Worker's, built on the operations in `packages/document`. |
| 39 | Give a collection one channel, as a document has | A document or a collection changes only through the system<br>Everything a user can do, apart from changing their own account settings, works on a phone, on a desktop and through an API |  | Decided: everything that reads or changes a collection, its members, its list of documents and its saved blocks goes through one set of operations, which the app's screens and an agent's tools both use. Today the app calls a web API for collections and members and writes the collection's list and saved blocks directly, and an agent's tools have their own calls for the few operations they offer, so each is written twice or not offered to agents. A test then holds that an agent's tools reach every operation. The operations belong in `packages/document`, which the app and the Worker share. A document's title and icon are the collection's, which names and files its documents: renaming a document and changing its icon are operations on the collection. A document is made or copied offline by adding it to the list, and the system takes it in when the device reconnects; moving one to another collection changes who can reach it, so it is made online. |
| 51 | Record every change to a collection with who made it, where it can be reviewed | Every change to a document or a collection can be reviewed<br>Contents are what users make, and they can change offline<br>Settings decide who can reach what, and they change only online | 39 | Decided: every change the collection's channel makes is recorded with who made it and when, and a user reviews it in the app and an agent reads it. A collection is not restored to an earlier version. A collection's settings change only online: a change says what it expects to replace, and one made against a value someone has since changed is refused with the reason, so none is ever in conflict; today the later of two simply stands and the earlier is not told. Its contents change offline too: two users who rename a document without seeing each other's change are shown as a conflict like any other, and an editor keeps one; today the later stands unmarked. History names a person by account and an invitation by its own id, never by an address: an invitation reads as someone invited until it is accepted, and the address is shown only to whoever typed it. Today the list's changes are recorded where nothing can open them, and what the database holds keeps no record of a change. |
| 52 | Give every account a name of its own, and never show one user another's address | Access is decided by the collection a document is in |  | Decided: joining asks for a name and does not take the address in its place, and no screen, history or agent answer shows a user another user's address. Today a name left empty at sign-up is stored as the address, and an account with no name is named by its address in history, conflicts, the glow and saved blocks. Open: what an account whose name is its address is asked to do, and what the people screen shows for a pending invitation to everyone but its sender. |
| 40 | Keep a deleted document for as long as history is kept | A change that is hard to reverse is never one stray action away<br>Every change to a document or a collection can be reviewed | 39 | Set aside for now: a deleted document or collection stays deleted for good, as today. When taken up: a deleted document is kept, out of the collection's list, for the time the collection keeps history, and a user can see what was deleted and bring it back; moving a document to another collection leaves a deleted one where it was; an owner of the collection can clear deleted documents early to free storage. Open then: whether a deleted collection is kept the same way, and whose storage a deleted document counts against. |

## A collection and what it stores

Decided together: a collection has editors and readers and no owner, and storage is counted against the collection, not against an account.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 49 | Give a way out to a document whose contents alone pass 10 MB | The system may reject an invalid change as it is made, and says why |  | The screen that frees a collection's storage cuts history back or deletes a whole document; neither shrinks what a document holds now, so one over 10 MB cannot be brought back under it short of deleting it. |

## Stands alone

Nothing here waits on anything above.

| # | Work | Rule | Builds on | Notes |
|---|---|---|---|---|
| 27 | Decide what happens to data that only grows | A document holds no files |  | Logs, and counters that keep one subtotal per editing session. Out of scope so far beyond the account storage limit. |
| 28 | Review the whole app against accessibility practice | none |  | Followed as general good practice; needs a fuller check than one rule could hold. |
| 29 | Bulk editing for users in the interface | idea |  | A coded block is a user's bulk tool today. |
| 46 | Keep a busy document's contents once | none |  | Past the lines in `compaction.ts` a room keeps a snapshot of the whole document beside the history that already makes it, so the system stores a busy document's contents twice at its own cost; no user is charged for the snapshot. Open: whether the oldest state can be kept as what differs from now, or a load made fast another way. |
| 50 | Fill a large document's day records within an isolate's memory | none |  | The fill replays the history beside the room's own copy of the document; a record-heavy document near 10 MB may pass the 128 MB an isolate holds, and would then fail at the same day each time. Held as a todo test. |
| 47 | Count every history entry a thinning leaves | Every change to a document or a collection can be reviewed |  | When an older step grows after a newer one, a thinning can fold steps that are not the oldest run, and what it skips is never folded: their bytes stay in the stored total with nothing reading them. Seen in the code, not yet in a test. |
| 48 | Reopen a full collection's documents when one is deleted | The system may reject an invalid change as it is made, and says why |  | A discard that frees a collection makes its other documents look again; deleting a document does not, so their open copies wait for the next thing that wakes each room. |

## Before the next release

List the live site's documents before `dev` is merged into `main`. Documents made before blocks were not converted, and show a notice in place of their old screens.
