# Collections, agent access and personal views

The plan for the work in progress: from one shared space to many permissioned collections, with documents whose shapes and views people define themselves, by hand or with an agent. It records what was decided and what is still open. Each part is clarified with the user, then built and tested through the workflow in [CLAUDE.md](../../CLAUDE.md). A decision leaves this file when a test or the code carries it, and the file is deleted when the work lands.

## Goal

Any group of people shares structured data that merges without conflicts. Each person reads and edits it through interfaces they shape themselves, usually with an agent, while one set of server-enforced rules decides who can touch what.

## Decisions

| Question | Decision | Why |
|---|---|---|
| Storage model | Yjs over Cloudflare Durable Objects with `y-partyserver`, one Durable Object per document, as built today | It already merges concurrent edits and works offline |
| Idle cost | WebSocket hibernation is turned on as part of the room rewrite. Each client re-announces its presence when someone joins and every 30 seconds, and drops anyone silent for 90 seconds | Without hibernation an open document is billed for as long as a tab shows it. A wake clears the room's in-memory presence list, so clients keep presence correct themselves |
| The permission boundary | A **collection**: a named set of people, for one purpose, holding as many documents as it needs (task lists, notes, tables, relational data) | The server can grant access to a document, not to part of one. Grouping documents under one membership keeps the grants simple, and each document still loads on its own |
| Items in more than one collection | Not supported. A different group of people means a different collection | Keeps each document under exactly one set of permissions |
| Where permissions are enforced | In the room, on every incoming update: updates from readers are dropped, and sockets without membership are refused | A CRDT client can write anything to its local copy, so rules stored inside the document protect nothing |
| Moving a document to another collection | The document's D1 row is repointed. The Yjs document, its id and its room stay the same, and open sockets are re-checked against the new membership | The move is one atomic write, and edits made offline before it still merge afterwards |
| Copying a document | A new document with a new id is seeded from the source's current state, in the target collection. The two never sync again | A copy shares no id with its source, so the two cannot be merged by accident |
| Moving or copying part of a document | An operation in the typed layer: write the items into the target document, then for a move delete them from the source | Yjs cannot move content between documents, so it is two writes that are not atomic. A failure between them leaves a duplicate, never a loss |
| Who can sign up | Anyone. The allowlist is removed once its replacements are live: a Turnstile check and rate limits on signup and password reset, and per-account caps on collections, documents and document size | The allowlist was a stopgap against spam. These layers bound abuse without the user maintaining a list |
| Version history | Not part of this work. A document holds only its current state | Set aside by the user |
| Deleting a document | Permanent, as today: the room's storage is wiped | With no version history there is nothing to recover from |
| Account settings | A settings page where a person changes their display name and other account settings | Requested by the user |
| Sparse records | A record stores only the fields it has a value in. Adding a field writes to no record, and clearing a value removes its key | Confirmed with the user. A schema change costs one entry however many records exist |
| What a document is | A set of records with fields. Its schema is stored inside the document, so it syncs, merges and is permissioned like the data | People are not limited to shapes the platform ships. The platform's job is storing and sharing the data safely |
| Default shapes | Templates: a starting schema plus default views, chosen when a document is created and freely reshaped afterwards. The first are task list (with a recurrence field), list, table and text | A default is a starting point, not a special kind of document |
| Views | Saved settings over a document's records: filtered, sorted and grouped how, and later which fields and in which layout. A view is stored in the document and shared by everyone who opens it; editors can change it. An edit made in a view is written to the underlying records | The way data is stored need not be the way it is looked at. Shared was chosen by the user; private views can follow with personal views |
| Who can change a schema | Anyone who can edit the document, by hand in the app. An agent working through MCP is a faster way to do the same things, never the only way | Shaping data must not depend on having an agent |
| Field identity | Every field and every choice has a permanent id. Renaming, reordering, adding and hiding never touch stored values | An edit made offline against an older schema still lands in the right field |
| What a field can hold | Shapes nest from four kinds: a single value, rich text, a record, and a list of any of these. A field can itself be a list or a text | Requested by the user: a field is a shape of its own, not only a cell |
| How nested items are stored | Every record sits in one flat map keyed by id and points at its parent. Each rich text is its own named top-level fragment | Two devices that both create the first item of a nested list offline would otherwise each create the container, and one side's items would be lost |
| Trees | Every list is a tree of any depth with no per-depth names: a record points at the record it sits under, and a move is one write. A move under a record's own descendant is refused. What only a merge can produce is ruled on when read, the same on every device, and flagged until someone moves the record: in a loop made by concurrent moves the record with the lowest id is shown at the top of its list, and so is a record whose target was deleted meanwhile | Decided by the user: depth is not limited, and a merge that goes wrong is corrected and flagged, never hidden |
| Graphs | A relation field links records of one list to each other: records are nodes and links are edges, with loops and several links into one record allowed. Each link is stored under its own key. A field can forbid loops: a link that would close one is refused, and every link of a loop that a merge produced is flagged until one is removed. A link that carries data of its own is modelled as a record. No graph view yet | Decided by the user. One key per link means links made offline on two devices all survive |
| Order in a graph | Each link carries its own fractional key, ordering it among the links that leave the same record. Links arriving at a record are not ordered; that would take a second key owned by the target, and the user set it aside for now. A record's own key cannot do this, since it can sit first under one record and last under another | Raised by the user. Order needs an owner, and the source record owns the order of what it points at |
| Ordering | A list is ordered by adding an order field holding a fractional key. A reorder writes one item's key | Already the app's pattern. A move in a Yjs array is a delete and an insert, which duplicates or loses items under concurrent moves |
| Permissions inside a document | None. A field or record that needs a different audience lives in a different collection | The server grants access to a document, not to part of one |
| Dates and times | An all-day value is a calendar date with no zone. A timed value is an instant plus the zone it was entered in | A birthday must not shift when its reader travels, and a meeting must |
| Repeating items | A **Schedule** field holds a pattern and creates nothing. An **occurrence** is stored only when something happens to it: completed, skipped, moved or annotated. It is keyed by item and scheduled date. The next occurrence and the upcoming view are computed from the pattern and the stored occurrences. "After completion" counts days, weeks, months or years from the last completed occurrence. A changed pattern affects only the future | Requested by the user, for tasks, appointments and meetings alike. Completing the same occurrence on two offline devices merges into one, and nothing has to be spawned |
| Schedule patterns | The iCalendar repeat vocabulary (every nth day, weekly on chosen days, monthly, yearly, an end date or count), plus "after completion" | An established vocabulary that calendar apps and agents already speak |
| Field types | A fixed vocabulary built into the platform. Shapes are composed from it freely; an agent cannot define a new type with its own behaviour | Chosen by the user. Every interface can read every document, and merge behaviour is tested once per type |
| Text | A text field holds exactly what Markdown can express: headings, lists, quotes, code, a divider, bold, italic, strikethrough, inline code and links. It is stored as structure, so concurrent edits merge into well-formed text, and it is read and written as Markdown by agents and exports | Decided by the user. The data matters, not its styling, and Markdown is what agents speak. Raw Markdown characters were rejected because a per-character merge can leave broken markup |
| Files and images | Never stored in the app. A link field holds a web address | Decided by the user |
| Links | Two kinds. An external link is a web address, and the app does not vouch for its destination. An internal link stores only the id of a document or a record, in any collection. The reader's own permissions decide whether it opens: the title is fetched as the reader, never stored in the link, and a target the reader cannot reach shows as unavailable whether it is private, deleted or not yet synced | Decided by the user. Storing only the id means a link leaks nothing, survives a move between collections, and never needs fixing when permissions change |
| Counters | A field kind of its own, storing one subtotal per device and showing their sum, so concurrent increments add up. A plain number field keeps the last write | Agreed by the user |
| Unique values and limits | Not enforced. A field can be marked as expected to be unique, and views flag the duplicates for a person to resolve | Agreed by the user. Two offline devices can each make a valid edit that together break the rule |
| Calculated fields | Computed when viewed and never stored: counts and sums over a nested list or a group. Free-form formulas are out of scope | Agreed by the user. A value that is never stored cannot conflict |
| How agents and custom interfaces reach data | One operations layer in a shared package, driven by each document's schema: read the schema, change fields, create views, edit records. It is exposed to agents through an MCP server. Nothing writes to raw Yjs structures directly | Yjs enforces no schema, and the server checks who may write, not what. One layer keeps every interface writing data the others can read |
| Where custom views live | Per account, as documents in a personal collection, so they follow the user to every device | Views sync the same way data does, and need no separate storage |
| How views run | Sandboxed, for example in an iframe, reaching data only through the typed layer | Server-side permissions still apply, whatever an agent wrote |
| Shared views | Can be shared through a collection. They are read-only by default, and the user must grant write access | A shared view is someone else's code acting with your permissions |
| Who changes what | Users and their agents build views inside the platform. They never edit this repository | The repository is the platform, and views are content |

## Order of work

1. Collections, membership and roles, enforced in the room. Built. Moving and copying documents and hibernation remain.
2. Schema-based documents, templates and schema editing by hand. Built. Per-view fields and layouts, people fields, counters, calculated fields, timed schedules and type changes remain.
3. Schedules and the upcoming list. Built for all-day dates.
4. Signup protection, then removal of the allowlist.
5. The MCP server over the operations layer.
6. Custom view code: storage, sandboxing, sharing.

## Open questions

- How a field's type changes. Proposed: never in place. A conversion adds a new field with a recorded rule, from a built-in set, for deriving it from the old one. The old field is hidden and kept, readers follow the chain of rules, a value set in the new field wins over a late edit to the old one, and that late edit is kept and flagged. Every schema change is appended to a log in the document.
- How an agent's Markdown write is applied. Proposed: as a diff against the stored text, block by block, so it does not overwrite what someone is typing.
- Data that only grows, such as logs. Proposed: out of scope beyond the document size cap and a warning.
- Whether the order of work above is right, in particular schema-based documents ahead of signup protection.
- Whether content snapshots return once agents can write, since nothing else undoes a bad write.
- The values of the per-account caps and the rate limits.
