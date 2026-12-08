# Mind Meld design choices

The choices the app is held to. Each one is general enough to apply to features not yet built, and specific enough that a screen or a change can be checked against it. Use this file two ways: before building, to see which choices a change touches, and at any time, to walk the app as it stands and list where it falls short.

A choice here is current, not historical. When one changes, edit it in place. How a choice is carried out belongs in code and tests, not here.

## The data belongs to the people using it

- **A document is records with fields its people define.** The platform ships starting shapes, never fixed kinds of document. A checklist, a Markdown page and a table are the same thing with different starting shapes, and each can grow into anything else.
- **Every document keeps its editor.** No starting shape, however simple, hides the data model and views editor.
- **Shaping data never needs an agent.** Anything an agent can do to a document, a person can do by hand in the app. An agent is a faster way, never the only way.
- **Field kinds are a fixed vocabulary.** Shapes are composed freely from kinds the platform defines. Nobody, agent or person, defines a new kind with its own behaviour, so every interface can read every document.
- **Each fact is stored once.** One table per kind of thing, tied together by references. A thing has no "real" place it lives; any view may show it from any side.
- **Text is what Markdown can express, and no more.** The data matters, not its styling. Text is stored as structure so it merges cleanly, and is read and written as Markdown.
- **The app stores no files.** A picture or attachment is a web link.

## Shape is part of the document

- **The data model and the views are stored in the document**, so they sync, merge, carry the same permissions and appear in history exactly as the data does.
- **Identity is permanent, names are not.** Fields, choices, records and views are known by ids. Renaming, reordering and hiding never touch stored values, so an edit made against an older shape still lands in the right place.
- **A shape change is cheap and never rewrites records.** A record stores only the fields it has a value in.

## Data model and views are separate

- **The data model says what is stored. A view says how it is looked at.** Showing or hiding a field, numbering, filtering, sorting, grouping and totals are properties of a view or a page, never of the data model.
- **Nothing is shown unless a view names it.** What appears where can be read from the view alone.
- **A page works on what the page around it hands it.** Filtering, sorting and grouping are said once, on a page, and reach every page placed inside it; each of those may narrow, order and group further within that, as a query run on another's results. Nothing on a row filters for itself. A page a row opens stands on its own.
- **A document has a view from the moment it has a shape.** Its first is called Main view, and it is stored like any other.
- **Reading is whole or through a view.** A record is given in full, or as a page of a view shows it. Nothing hands back a summary that could be mistaken for the record.
- **A list field holds items, and a page says how they look.** Its items are records like any table's, each belonging to the record that holds the list, nesting by pointing at the item above and ordered by a key that changes when one is moved. Layout, grouping and numbering are a page's, so one list can be shown several ways.
- **A row opens a page only where its page says so.** A checklist or an outline is edited where it is.
- **An edit made through a view changes the underlying record.** A view never holds a copy of data.
- **Views are shared with the document.** Everyone who opens it sees the same views, and anyone who can edit it can change them.

## Nothing anyone wrote is lost quietly

- **Edits merge without asking anyone.** People work at the same time and offline, and their changes combine when they meet.
- **Where a merge cannot keep both, both are kept and flagged.** Two values set at once, a type conversion that fails, a value that breaks validation, a loop made by two moves: each is shown as a conflict on every device until a person or an agent settles it. No winner is picked silently.
- **Only what a person is doing right now may be refused.** A move that would break something is refused at the moment it is tried, with the reason. What only a merge can produce is never refused, only flagged.
- **Structures are chosen so that concurrent work survives.** Order is a key on the item, never a position in an array. Each link, occurrence and counter subtotal has a key of its own. Settings that only make sense whole are stored whole.
- **Every document keeps its history.** Who changed what is readable in the app, shape changes included, and a change, a record, a field or a whole version can be restored.

## One set of rules for everyone

- **The collection is the permission boundary.** A collection is a group of people and their documents. There are no permissions inside a document; a different audience means a different collection.
- **The server enforces permissions on every change.** Nothing stored in a document is trusted to protect it.
- **Agents act as a person, through the same operations the app uses.** An agent gets the role its person has, no more, and nothing writes to a document except through the typed operations.
- **A link stores only an id.** Whether it opens is decided by the reader's own permissions, so a link leaks nothing and survives a move.

## The interface

- **Plain words.** Labels use what an average person would say: "Data model", not "tables" or "schema". Technical terms stay out of the interface.
- **Tables never squish.** Columns size themselves to what they hold, and a table wider than the screen scrolls sideways.
- **A list looks like a list everywhere.** One item per line, wherever the list appears, inside a table cell included.
- **Properties are summed up where they are, and open in place.** A page, a table or a field says what is set on it in a few lines, and those lines expand where they stand into every option it has. Nothing about a thing is edited in a pop-up over the page, and its type is one of its properties.
- **A page is editable unless it says it is read only.** Records are added and changed wherever they are shown; a page that should only show says so.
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

- Whether a view can be kept per person, not only shared by the document.
- Whether a view shows a newly added field without being told to.
