# One table per record, and blocks

The plan for making every record belong to exactly one table, and for building everything a person sees from blocks. It records what was decided and what is still open. A decision leaves this file when a test or the code carries it, and the file is deleted when the work lands.

## Goal

A table is the only thing that holds records, and a reference is the only tie between them. Everything on screen is a block that people and agents compose, every block reaches data through the typed layer, and history shows a change the way its author saw it.

## Decisions

| Question | Decision | Why |
|---|---|---|
| Older documents | Not converted. Food orders is the one document carried over, and it already has the shape | Decided by the user |
| What is on screen | Blocks, stored one by one with a pointer to the block they sit in and an order key. Shipped: Table, List, Upcoming, Record, Field, Text, Stack, Tabs, Columns | Decided by the user. Two people changing different blocks of one screen both keep their work |
| Saving a block | To the document, to a collection or to an account. Placing copies it in, and the copy shows "Newer version available" when its original changes. A collection keeps its saved blocks in its index, and an account's own collection keeps that person's. Built so far: turning a block into slots, placing a copy wired to a document, keeping one in a collection, and replacing a copy with a newer version. Nothing in the app or the connector saves or offers one yet | Decided by the user |
| Custom blocks | Composed from shipped blocks, or coded and run in a sandbox with only the typed layer. No chart block ships: a chart is something an agent codes when a document needs one | Decided by the user |
| Built-in blocks and the typed layer | They move onto it before coded blocks are built. Their changes to records are on it, and Upcoming reads through it. Table, List, Record and Field still read storage | Decided by the user |

## Order of work

4. Built-in blocks on the typed layer.
6. Saving blocks, with rewiring.
7. Coded blocks in a sandbox.

## Open questions

- Whether values stay unchangeable while a document is being changed in place, if that leaves no room for a block's own controls. Decided for now: they cannot be changed.
- Moving a block by dragging its handle. Today it moves through its menu.
- Text typed into a Text block or a formatted text field is bound to storage as it is typed, so two people typing in one place merge letter by letter. The typed layer changes text only whole or by find and replace. Whether a coded block gets live typing is open.
- Whether a block's channel refuses changes to tables, fields and blocks. Built-in blocks make none.
- What a table slot offers in a document with no table that fits it. Proposed: making the table with the fields the slot needs.
- Who may save a block to a collection, or take one away. Proposed: anyone who can change its documents.
- Whether a coded block someone else wrote works the moment it is placed. Proposed: yes, with one line saying who wrote it and that it contains code.
- Whether a block can be kept per person, not only shared by the document.
- Change history: whether a checkpoint is saved whenever a shape is edited, so an edit made offline against the old shape can be remapped by reading the old shape with the data that filled it.
