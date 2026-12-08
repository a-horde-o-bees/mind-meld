# One table per record, and blocks

The plan for making every record belong to exactly one table, and for building everything a person sees from blocks. It records what was decided and what is still open. A decision leaves this file when a test or the code carries it, and the file is deleted when the work lands.

## Goal

A table is the only thing that holds records, and a reference is the only tie between them. Everything on screen is a block that people and agents compose, every block reaches data through the typed layer, and history shows a change the way its author saw it.

## Decisions

| Question | Decision | Why |
|---|---|---|
| What a record belongs to | Exactly one table. The document's own records become a first table copied in by the starting shape, and the list field kind is removed: what it held is a table with a reference to its owner | Decided by the user, for orphan control and so nothing is implicit |
| Nesting | Any reference field that points at its own table, named by the person. Nothing on the table switches nesting on, and a list or a table block names the field it nests by | Decided by the user |
| Loops in a nesting field | Allowed in the data and handled where drawn: a list shows a pointer back to the record already above, a table steps back up its trail, and a loop with no top is drawn once from its first record in stored order | Decided by the user |
| How many records a reference holds | One or several, chosen on the field. Several are stored as one entry per link, which replaces the relation field kind. A bridge table is for a link that needs fields of its own | Decided by the user. An array on the record would lose one of two links added at once |
| Order | A hidden key on the record, kept among records with the same parent. Rows cannot be dragged where a block is sorted, grouped or searched | Decided by the user |
| Older documents | Not converted. Food orders is the one document carried over, and it already has the shape | Decided by the user |
| What is on screen | Blocks, stored one by one with a pointer to the block they sit in and an order key. Shipped: Table, List, Record, Field, Text, Stack, Tabs, Columns | Decided by the user. Two people changing different blocks of one screen both keep their work |
| What can go inside what | Decided by data context: a block may need a table or a record and may hand one to what is inside it, and the editor offers only what fits | Decided by the user |
| Checklist and outline | A List with a leading checkbox bound to a checkbox field, and a List numbered by depth. Neither is a kind of its own | Decided by the user |
| Nested display | List: indented, the whole tree. Table: one level at a time, an optional children column named by the person, and a trail to step back up. Moving around never creates a record | Decided by the user |
| Fields a block shows | "Show all fields" follows the data model, new fields included. Unticked, the block keeps the fields it had | Decided by the user |
| Where a document opens | On a top-level block. The first is called Default, can be renamed, and has no type name. The layer of named sets of screens goes away | Decided by the user |
| Text | A Text block holds its own formatted text. "Editable in use" off makes it fixed wording with no toolbar | Decided by the user |
| Building | A mode switch in place, no separate editor. Live data where a block has a record, values not changeable, changes apply for everyone at once, and whoever can change the data model can switch. The data model and a list of every block keep a place of their own | Decided by the user, who may revisit "values not changeable" if it leaves no room for a block's controls |
| Saving a block | To the document, to a collection or to an account. Outside its document a block holds no data and is rewired through named slots when placed. Placing copies it in, and the copy shows "Newer version available" when its original changes | Decided by the user |
| Custom blocks | Composed from shipped blocks, or coded and run in a sandbox with only the typed layer. No chart block ships: a chart is something an agent codes when a document needs one | Decided by the user |
| Built-in blocks and the typed layer | They move onto it before coded blocks are built | Decided by the user |
| History | Each change records the block it was made in, and history opens that block as it was | Decided by the user |

## Order of work

1. Tables own all records: owned and related references, one or several records in a reference, a first table for each starting shape, list fields removed, nesting through a self-reference.
2. Blocks stored one by one, rebuilding today's screens.
3. Editing in place, and the Columns block.
4. Built-in blocks on the typed layer.
5. History opens the block a change was made in.
6. Saving blocks, with rewiring.
7. Coded blocks in a sandbox.

## Open questions

- Whether a coded block someone else wrote works the moment it is placed. Proposed: yes, with one line saying who wrote it and that it contains code.
- Whether a block can be kept per person, not only shared by the document.
- Change history: whether a checkpoint is saved whenever a shape is edited, so an edit made offline against the old shape can be remapped by reading the old shape with the data that filled it.
