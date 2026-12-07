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
| Summing up a group | A layout, "groups": one row for each value of the level's group field, showing a bubble for each record ticked in it and opening as a page of those records to tick off | Chosen by the user for a restaurant's orders: one row per person, as the person placing the order needs to read it |

| What is shown where | Nothing is shown because it could be: a table has a tab only while it is switched on, and a record's page lists the records pointing at it only where that reference is switched on | Decided by the user after seeing every order on a tab of its own: a list that only means something under its restaurant is noise anywhere else |

## Open questions

- What a view is made of once it can draw on more than one table: which table it lists, which fields of referenced records it shows, and whether it is shared by the document or kept per person.
- Whether a level can be shown differently in different places (orders under a restaurant, orders under a person, all orders), which one layout per table cannot do.
- Whether nested list fields stay as a field kind people can add, now that no template uses them.
