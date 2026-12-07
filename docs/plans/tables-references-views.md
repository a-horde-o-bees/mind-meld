# Tables, references and views

The plan for moving a document from nested lists to flat tables tied together by references, with views composed over them. It records what was decided and what is still open. A decision leaves this file when a test or the code carries it, and the file is deleted when the work lands.

## Goal

The data describes what is real: one table for each kind of thing, each fact stored once. How it is looked at is a separate matter, and people make whatever views of it they need.

## Decisions

| Question | Decision | Why |
|---|---|---|
| How kinds of things relate | A reference field on the record that belongs to another ("each order has a restaurant"), never a list nested inside the owner | Decided by the user. The same order can then be seen from its restaurant, from its person or on its own, and none of those is the "real" place it lives |
| How far a reference reaches | Records of the same document only | Decided by the user. A document is the unit of permission and of sync, so a reference can always be read by whoever can read the record holding it |
| Where a shape is changed | Only in the shape editor. A page shows records and has no controls for fields or layout | Decided by the user |
| Order of the work | Tables and references first, then views over them, then the Food orders template and the documents made from it | Each step is usable on the dev site before the next begins |
| Nested lists meanwhile | They keep working unchanged until the last step, which reads each as a table referring to its owner | Nothing a person has entered is lost or hidden along the way |

## Open questions

- What a view is made of once it can draw on more than one table: which table it lists, which fields of referenced records it shows, and whether it is shared by the document or kept per person.
- How a record's page shows the records that refer to it (a restaurant's orders), and whether adding one there fills in the reference.
- Rollups over referring records (a person's active orders on one row), which today's calculated field does only over a nested list.
- Whether the document's own records become a table like any other, with a name, once templates create tables.
- How an existing document's nested lists are turned into tables: once, on open, by the first editor who opens it, or only when someone asks.
