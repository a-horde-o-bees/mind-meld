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
| Which collection a document belongs to | A D1 row per document names its collection. The room name carries only the document's kind and id, and the room looks up its collection and the member's role when someone connects | Membership and ownership both change without touching the document's data |
| Data outside a collection | None. Every document is created in a collection, and each account has a personal one. Two collections may have the same members | One rule decides access to everything |
| Moving a document to another collection | The document's D1 row is repointed. The Yjs document, its id and its room stay the same, and open sockets are re-checked against the new membership | The move is one atomic write, and edits made offline before it still merge afterwards |
| Copying a document | A new document with a new id is seeded from the source's current state, in the target collection. The two never sync again | A copy shares no id with its source, so the two cannot be merged by accident |
| Moving or copying part of a document | An operation in the typed layer: write the items into the target document, then for a move delete them from the source | Yjs cannot move content between documents, so it is two writes that are not atomic. A failure between them leaves a duplicate, never a loss |
| Invitations | By email only: an owner names an address and a role, and that person sees the collection once signed in with that address | Sign-in is already by email, and the owner always knows exactly who gets in |
| Who can sign up | Anyone. The allowlist is removed once its replacements are live: a Turnstile check and rate limits on signup and password reset, and per-account caps on collections, documents and document size | The allowlist was a stopgap against spam. These layers bound abuse without the user maintaining a list |
| Inviting someone with no account | The invitation waits for that address. The person signs up normally and sees the collection once the address is confirmed | Signup is open, so an invitation needs no special path |
| Version history | Not part of this work. A document holds only its current state | Set aside by the user |
| Deleting a document | Permanent, as today: the room's storage is wiped | With no version history there is nothing to recover from |
| Account settings | A settings page where a person changes their display name and other account settings | Requested by the user |
| Links between documents | By id, and every interface tolerates a target that is briefly missing | Changes across two documents are never atomic |
| How agents and custom interfaces reach data | A typed operations layer (create task, set recurrence, move, share…) in a shared package, exposed to agents through an MCP server. Nothing writes to raw Yjs structures directly | Yjs enforces no schema. One contract keeps every interface writing data that the others can read |
| Where custom views live | Per account, as documents in a personal collection, so they follow the user to every device | Views sync the same way data does, and need no separate storage |
| How views run | Sandboxed, for example in an iframe, reaching data only through the typed layer | Server-side permissions still apply, whatever an agent wrote |
| Shared views | Can be shared through a collection. They are read-only by default, and the user must grant write access | A shared view is someone else's code acting with your permissions |
| Who changes what | Users and their agents build views inside the platform. They never edit this repository | The repository is the platform, and views are content |

## Order of work

1. Collections, membership and roles, enforced in the room, with hibernation.
2. Signup protection, then removal of the allowlist.
3. The typed operations layer, then the MCP server on top of it.
4. Personal views: storage, sandboxing, sharing.

## Open questions

- The values of the per-account caps and the rate limits.
