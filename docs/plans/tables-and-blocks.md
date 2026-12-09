# One table per record, and blocks

The plan for making every record belong to exactly one table, and for building everything a person sees from blocks. It records what was decided and what is still open. A decision leaves this file when a test or the code carries it, and the file is deleted when the work lands.

## Goal

A table is the only thing that holds records, and a reference is the only tie between them. Everything on screen is a block that people and agents compose, every block reaches data through the typed layer, and history shows a change the way its author saw it.

## Decisions

| Question | Decision | Why |
|---|---|---|
| Older documents | Not converted. Food orders is the one document carried over, and it already has the shape | Decided by the user |

## Order of work

8. Release: `dev` merged into `main` at the user's directive, after listing the live site's documents, since those made before blocks show a notice in place of their old screens.

## Open questions

- Whether values stay unchangeable while a document is being changed in place, if that leaves no room for a block's own controls. Decided for now: they cannot be changed.
- Moving a block by dragging its handle. Today it moves through its menu.
- Text typed into a Text block or a formatted text field is bound to storage as it is typed, so two people typing in one place merge letter by letter. The typed layer changes text only whole or by find and replace. Whether a coded block gets live typing is open.
- A coded block's markup and script are each kept whole when their box is left, so of two people editing one script at once the last to leave wins. Whether they should merge as typed text does is open.
- Whether a coded block's script may ever change tables, fields or blocks. Built as proposed: it is refused them and changes records only.
- How a coded block learns what a person is called. The channel gives a person as an account id, and the built-in blocks get names from the collection's members and from what the document remembers of someone who left.
- Who may save a block to a collection, or take one away. Built as proposed: anyone who can change its documents.
- Whether a block can be kept per person, not only shared by the document.
- Change history: whether a checkpoint is saved whenever a shape is edited, so an edit made offline against the old shape can be remapped by reading the old shape with the data that filled it.
- Who a coded block is said to be saved by. Built: whoever saved it to the collection, as they were called then, written into the collection by their own app or agent. Another member of the collection could write a different name there. Whether the server should be the one to say it is open.
