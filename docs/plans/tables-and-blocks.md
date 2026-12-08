# One table per record, and blocks

The plan for making every record belong to exactly one table, and for building everything a person sees from blocks. It records what was decided and what is still open. A decision leaves this file when a test or the code carries it, and the file is deleted when the work lands.

## Goal

A table is the only thing that holds records, and a reference is the only tie between them. Everything on screen is a block that people and agents compose, every block reaches data through the typed layer, and history shows a change the way its author saw it.

## Decisions

| Question | Decision | Why |
|---|---|---|
| What a record belongs to | Exactly one table. No shipped shape makes a record outside one any more, and what still reads such records goes when the views layer does | Decided by the user, for orphan control and so nothing is implicit |
| Older documents | Not converted. Food orders is the one document carried over, and it already has the shape | Decided by the user |
| What is on screen | Blocks, stored one by one with a pointer to the block they sit in and an order key. Shipped: Table, List, Record, Field, Text, Stack, Tabs, Columns | Decided by the user. Two people changing different blocks of one screen both keep their work |
| Checklist and outline | A List with a leading checkbox bound to a checkbox field, and a List numbered by depth. Neither is a kind of its own | Decided by the user |
| Nested display | List: indented, the whole tree. Table: one level at a time, an optional children column named by the person, and a trail to step back up, which is where a loop steps back. Moving around never creates a record. Until the Table block is built a table draws the whole tree indented, as a list does | Decided by the user |
| Where a document opens | The layer of named sets of screens goes away: a document that holds blocks ignores it already, and one that holds none is still drawn from it | Decided by the user |
| Building | A mode switch in place, no separate editor. Live data where a block has a record, values not changeable, changes apply for everyone at once, and whoever can change the data model can switch. The data model and a list of every block keep a place of their own | Decided by the user, who may revisit "values not changeable" if it leaves no room for a block's controls |
| Saving a block | To the document, to a collection or to an account. Outside its document a block holds no data and is rewired through named slots when placed. Placing copies it in, and the copy shows "Newer version available" when its original changes | Decided by the user |
| Custom blocks | Composed from shipped blocks, or coded and run in a sandbox with only the typed layer. No chart block ships: a chart is something an agent codes when a document needs one | Decided by the user |
| Built-in blocks and the typed layer | They move onto it before coded blocks are built | Decided by the user |
| History | Each change records the block it was made in, and history opens that block as it was | Decided by the user |

## Order of work

2. Blocks stored one by one, rebuilding today's screens. Left: removing the views layer with the records outside a table, the List numbered by depth and editable in place, and the Table drawn one level at a time.
3. Editing in place, and the Columns block.
4. Built-in blocks on the typed layer.
5. History opens the block a change was made in.
6. Saving blocks, with rewiring.
7. Coded blocks in a sandbox.

## Open questions

- Whether a coded block someone else wrote works the moment it is placed. Proposed: yes, with one line saying who wrote it and that it contains code.
- Whether a block can be kept per person, not only shared by the document.
- Change history: whether a checkpoint is saved whenever a shape is edited, so an edit made offline against the old shape can be remapped by reading the old shape with the data that filled it.
