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
| Documents made with nested lists | They keep working as they are and are not converted. The one Food orders document in use is imported again into the tables shape | Decided by the user: the older documents are dropped, so a converter would serve a single document |
| What a view is | One entry for each thing the document shows, flat and stored whole under its own id: a list, table, checklist, record or tabs. It names the table it shows, every field it shows and the views it opens or holds. Nothing is shown unless a view names it | Decided by the user: a layout per table cannot show one table differently in different places, and what is shown where must be readable from the entry alone |
| Documents without stored views | A starting shape stores its pages and a Main view when it is applied. A document that has none, because it was built by hand from nothing, is shown through a plain table and record page for each table until one is changed, which stores them all | Decided by the user: every new document has a Main view from the start, and the older documents are dropped |
| What a table says about how it is shown | Nothing. A table says which text field names its records, kept on the table itself; layout, grouping and row summaries belong to pages. Only a list field still says how its items are shown | Decided by the user |

## Open questions

- Whether a table's tab and a reference's related-list settings are removed. They now only feed the plain pages worked out for a document that has stored none.
- Whether nested list fields stay as a field kind people can add, now that no template uses them.
- Whether a view can be kept per person, not only shared by the document.
- Whether a view shows a newly added field without being told to. Today it does not.
- Change history: whether a checkpoint is saved whenever a shape is edited, so an edit made offline against the old shape can be remapped by reading the old shape with the data that filled it.
