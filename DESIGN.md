# Mind Meld design choices

The choices the app is held to. Each one is general enough to apply to features not yet built, and specific enough that a screen or a change can be checked against it. Use this file two ways: before building, to see which choices a change touches, and at any time, to walk the app as it stands and list where it falls short.

A choice here is current, not historical. When one changes, edit it in place. How a choice is carried out belongs in code and tests, not here.

## The data belongs to the people using it

- **A document is records with fields its people define.** The platform ships starting shapes, never fixed kinds of document. A checklist, a Markdown page and a table are the same thing with different starting shapes, and each can grow into anything else.
- **Every document can be reshaped.** No starting shape, however simple, hides the data model or the switch that makes its blocks editable.
- **Shaping data never needs an agent.** Anything an agent can do to a document, a person can do by hand in the app. An agent is a faster way, never the only way.
- **Field kinds are a fixed vocabulary.** Shapes are composed freely from kinds the platform defines. Nobody, agent or person, defines a new kind with its own behaviour, so every interface can read every document.
- **Every record belongs to exactly one table.** A table is the only thing that holds records, and a reference is the only tie between them. A record nests under another through a reference that points at its own table.
- **Each fact is stored once.** One table per kind of thing, tied together by references. A thing has no "real" place it lives; any block may show it from any side.
- **A reference holds one record or several, as its field says.** Several are as many links, each added and removed on its own, so two people adding one at the same moment both keep theirs. A table between two others is for a link that needs fields of its own.
- **A reference says whether its record belongs to what it points at.** One that belongs is deleted with it, at every depth. One that is only related stays, with its field empty. The choice is made once, on the field, never at the moment of deleting.
- **Text is what Markdown can express, and no more.** The data matters, not its styling. Text is stored as structure so it merges cleanly, and is read and written as Markdown.
- **The app stores no files.** A picture or attachment is a web link.

## Shape is part of the document

- **The data model and the blocks are stored in the document**, so they sync, merge, carry the same permissions and appear in history exactly as the data does.
- **Identity is permanent, names are not.** Fields, choices, records and blocks are known by ids. Renaming, reordering and hiding never touch stored values, so an edit made against an older shape still lands in the right place.
- **A shape change is cheap and never rewrites records.** A record stores only the fields it has a value in.

## Data model and blocks are separate

- **The data model says what is stored. A block says how it is looked at.** Showing or hiding a field, nesting, numbering, filtering, sorting, grouping and totals are properties of a block, never of the data model.
- **Everything a person sees is a block.** People and agents compose blocks to build what they need: ones that show records, ones that hold text of their own, and ones that arrange others. There is no separate kind of thing for a view, a page or a container.
- **What can go inside a block is decided by data.** A block may need a table or a record, and may hand one to the blocks inside it. Only what fits is offered.
- **Nothing is shown unless a block says so.** A block names the fields it shows or says it shows them all, so what appears where can be read from the block alone.
- **A block works on what the block around it hands it.** Filtering, sorting and grouping are said once, on a block, and reach every block placed inside it; each of those may narrow, order and group further within that, as a query run on another's results. Nothing on a row filters for itself. A block a row opens stands on its own.
- **A list and a table show the same records.** A checklist is a list with a leading checkbox bound to a checkbox field, and an outline is a list numbered by depth: neither is a kind of data or a kind of block. Which field a block nests by is the block's to say.
- **What nests is shown whole in a list and a level at a time in a table.** A list indents each record under the one it belongs to. A table keeps its columns aligned by showing one level and stepping between them, and moving between levels never makes a record.
- **A document has a block to open on from the moment it has a shape.** Its first is called Default, and it is stored like any other.
- **Reading is whole or through a block.** A record is given in full, or as a block shows it. Nothing hands back a summary that could be mistaken for the record.
- **A row opens a block only where its block says so.** Opening is an action added to the row: what a row shows is edited where it is, whether or not the row opens anything.
- **An edit made through a block changes the underlying record.** A block never holds a copy of data.
- **A block is changed where it is used.** One switch turns the block a person is on into its editable form, in the same place. There is no separate screen for building.
- **A block can be kept and placed again.** It is saved to its document, to a collection for everyone in it, or to an account for one person. Outside its document it holds no data and is wired to tables when placed. Placing it makes a copy, so a document always holds everything it shows.
- **A block that lacks what it is wired to stays where it is and says so.** A saved block can be placed before a document has the tables it needs, or have them made as it is placed. Where a block's table or field is not there, the block is greyed out and names what it lacks until it is wired, and nothing else stops working around it.
- **Blocks are shared with the document.** Everyone who opens it sees the same blocks, and anyone who can edit it can change them.

## Nothing anyone wrote is lost quietly

- **Edits merge without asking anyone.** People work at the same time and offline, and their changes combine when they meet.
- **Where a merge cannot keep both, both are kept and flagged.** Two values set at once, a type conversion that fails, a value that breaks validation: each is shown as a conflict on every device until a person or an agent settles it. No winner is picked silently.
- **Only what a person is doing right now may be refused.** A move that would break something is refused at the moment it is tried, with the reason. What only a merge can produce is never refused, only flagged.
- **Structures are chosen so that concurrent work survives.** Order is a key on the item, never a position in an array. Each link, occurrence and counter subtotal has a key of its own. Settings that only make sense whole are stored whole.
- **A loop is drawn, never refused.** Records that nest in a circle are shown once, with a pointer back where the circle closes.
- **A removal says what it takes before it happens.** Removing a record, a field, a table or a choice counts what anyone filled in that goes with it: the records deleted and the values emptied in records that stay, followed to every depth and not only one step away. What nobody filled in is not counted. The count is put to whoever is removing, a person or an agent, and nothing goes until they say to go ahead.
- **Every document keeps its history.** Who changed what is readable in the app, shape changes included, and a change, a record, a field or a whole version can be restored. A change is shown in the block it was made in, as its author saw it.

## One set of rules for everyone

- **The collection is the permission boundary.** A collection is a group of people and their documents. There are no permissions inside a document; a different audience means a different collection.
- **The server enforces permissions on every change.** Nothing stored in a document is trusted to protect it.
- **Agents act as a person, through the same operations the app uses.** An agent gets the role its person has, no more, and nothing writes to a document except through the typed operations.
- **An agent is told up front only what each tool is for.** What a kind of change takes is read when that kind of change is about to be made, a part at a time, so an agent that never touches a part of the app never pays for its reference.
- **Every block reaches data through those operations.** A block someone coded runs apart from the app, with no network and no reach into the screen around it.
- **A coded block reaches only what it is wired to.** Whoever places it chooses the tables and fields its script is handed. It reads those and changes their records, never the document's shape, and a removal it asks for is still put to the person in front of it.
- **A coded block someone else wrote works the moment it is placed.** It says who wrote it and that it contains code, and asks nothing more, because what it can reach is already bounded.
- **A link stores only an id.** Whether it opens is decided by the reader's own permissions, so a link leaks nothing and survives a move.

## The interface

- **Plain words.** Labels use what an average person would say: "Data model", not "tables" or "schema". Technical terms stay out of the interface.
- **Tables never squish.** Columns size themselves to what they hold, and a table wider than the screen scrolls sideways.
- **A list looks like a list everywhere.** One item per line, wherever the list appears, inside a table cell included.
- **Properties are summed up where they are, and open in place.** A block, a table or a field says what is set on it in a few lines, and those lines expand where they stand into every option it has. Nothing about a thing is edited in a pop-up over the page, and its type is one of its properties.
- **A block is editable unless it says it is read only.** Records are added and changed wherever they are shown; a block that should only show says so.
- **Consequential actions sit in a ⋯ menu.** Delete, move and the like are never one stray click away, and nothing that changes data is placed where it is easy to hit by accident. Checkbox columns are avoided for that reason.
- **Order is changed by dragging a handle.** No up and down arrows.
- **Things are named and renamed in place.** No dialog for a name.
- **Phone and desktop are the same app.** A phone shows one full-screen pane at a time, and every feature is reachable on it.
- **Colour is never the only signal, and people's colours are colour-blind safe.** How changes are marked is the account's choice.
- **What others are doing is visible.** An incoming edit lights up in its author's colour, and a conflict is marked where it is.

## Running it

- **Works offline.** Every device holds a full copy, edits it directly and re-syncs on reconnect.
- **Idle costs nothing.** A document that nobody is changing uses no server time, however many people have it open. Nothing runs on a timer that could wait for the next change.
- **One build, everywhere.** The browser, the installed app and the Play Store app are the same site.
- **Environments share nothing.** Dev and prod each have their own data, secrets and address.

## Not yet settled

- Whether a block can be kept per person, not only shared by the document.
