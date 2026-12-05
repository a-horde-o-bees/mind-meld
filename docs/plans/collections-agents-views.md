# Collections, agent access and personal views

The plan for the work in progress: from one shared space to many permissioned collections, with a typed contract that agents build personal interfaces on. It records what was decided and what is still open. Each part is clarified with the user, then built and tested through the workflow in [CLAUDE.md](../../CLAUDE.md). A decision leaves this file when a test or the code carries it, and the file is deleted when the work lands.

## Goal

Any group of people shares structured data that merges without conflicts. Each person reads and edits it through interfaces they shape themselves, usually with an agent, while one set of server-enforced rules decides who can touch what.

## Decisions

| Question | Decision | Why |
|---|---|---|
| Storage model | Yjs over Cloudflare Durable Objects with `y-partyserver`, one Durable Object per document, as built today | It already merges concurrent edits and works offline |
| Idle cost | WebSocket hibernation is turned on as part of the room rewrite. Each client re-announces its presence when someone joins and every 30 seconds, and drops anyone silent for 90 seconds | Without hibernation an open document is billed for as long as a tab shows it. A wake clears the room's in-memory presence list, so clients keep presence correct themselves |
| The permission boundary | A **collection**: a named set of people, for one purpose, holding as many documents as it needs (task lists, notes, tables, relational data) | The server can grant access to a document, not to part of one. Grouping documents under one membership keeps the grants simple, and each document still loads on its own |
| Items in more than one collection | Not supported. A different group of people means a different collection | Keeps each document under exactly one set of permissions |
| Roles | Owner, editor, reader on each collection. The creator is the first owner, and an owner can make others owners | A familiar model that covers private, read-only sharing and full collaboration |
| Where permissions are enforced | In the room, on every incoming update: updates from readers are dropped, and sockets without membership are refused | A CRDT client can write anything to its local copy, so rules stored inside the document protect nothing |
| Existing data in the `workspace` room | Not migrated. Collections start empty, the old rooms are left unreachable, and no migration code is written | Chosen by the user: the current data is not worth the migration code |
| What replaces the `workspace` room | One index document per collection, listing that collection's documents | Today's single index is the single shared space the collections are replacing |
| Where membership is stored | D1 tables beside the auth tables: collections, and members with their role | Accounts already live in D1, and listing a person's collections is one query with nothing to keep in sync |
| Room names | The collection id is part of the room name, ahead of the document kind and id | The room reads its collection from its own name and checks membership with one query. A document id claimed under another collection is a different, empty room |
| Links between documents | By id, and every interface tolerates a target that is briefly missing | Changes across two documents are never atomic |
| How agents and custom interfaces reach data | A typed operations layer (create task, set recurrence, move, share…) in a shared package, exposed to agents through an MCP server. Nothing writes to raw Yjs structures directly | Yjs enforces no schema. One contract keeps every interface writing data that the others can read |
| Where custom views live | Per account, as documents in a personal collection, so they follow the user to every device | Views sync the same way data does, and need no separate storage |
| How views run | Sandboxed, for example in an iframe, reaching data only through the typed layer | Server-side permissions still apply, whatever an agent wrote |
| Shared views | Can be shared through a collection. They are read-only by default, and the user must grant write access | A shared view is someone else's code acting with your permissions |
| Who changes what | Users and their agents build views inside the platform. They never edit this repository | The repository is the platform, and views are content |

## Order of work

1. Collections, membership and roles, enforced in the room, with hibernation.
2. The typed operations layer, then the MCP server on top of it.
3. Personal views: storage, sandboxing, sharing.

## Open questions

- Invitations: by email, by link, or both.
- Version history, so that a buggy view's edits can be undone.
