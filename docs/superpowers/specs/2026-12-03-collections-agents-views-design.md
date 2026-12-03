# Collections, agent access and personal views — Design

Where Mind Meld goes next: from one shared space to many permissioned collections, with a typed contract that agents build personal interfaces on. This is a brainstorm record and a handoff point. Each part becomes its own spec before anything is built. The [architecture doc](../../ARCHITECTURE.md) stays the description of the running system.

- **Date** — 2026-12-03
- **Status** — Proposed. Decisions from a brainstorm, not yet specified in detail or implemented.
- **Scope** — the `workspace` room, `room.ts`, `routing.ts`, the client's `collab/` modules, a new shared data package, a new MCP surface, project guidance

## Goal

Any group of people shares structured data that merges without conflicts. Each person reads and edits it through interfaces they shape themselves, usually with an agent, while one set of server-enforced rules decides who can touch what.

## Decisions

| Question | Decision | Why |
|---|---|---|
| Storage model | Yjs over Cloudflare Durable Objects with `y-partyserver`, one Durable Object per document, as built today | It already merges concurrent edits, works offline and costs nothing for idle documents |
| The permission boundary | A **collection**: a named set of people, for one purpose, holding as many documents as it needs (task lists, notes, tables, relational data) | The server can grant access to a document, not to part of one. Grouping documents under one membership keeps the grants simple, and each document still loads on its own |
| Items in more than one collection | Not supported. A different group of people means a different collection | Keeps each document under exactly one set of permissions |
| Roles | Owner, editor, reader on each collection. The creator is the first owner, and an owner can make others owners | A familiar model that covers private, read-only sharing and full collaboration |
| Where permissions are enforced | In the room, on every incoming update: updates from readers are dropped, and sockets without membership are refused | A CRDT client can write anything to its local copy, so rules stored inside the document protect nothing |
| What replaces the `workspace` room | One index document per collection, listing that collection's documents | Today's single index is the single shared space the collections are replacing |
| Links between documents | By id, and every interface tolerates a target that is briefly missing | Changes across two documents are never atomic |
| How agents and custom interfaces reach data | A typed operations layer (create task, set recurrence, move, share…) in a shared package, exposed to agents through an MCP server. Nothing writes to raw Yjs structures directly | Yjs enforces no schema. One contract keeps every interface writing data that the others can read |
| Where custom views live | Per account, as documents in a personal collection, so they follow the user to every device | Views sync the same way data does, and need no separate storage |
| How views run | Sandboxed, for example in an iframe, reaching data only through the typed layer | Server-side permissions still apply, whatever an agent wrote |
| Shared views | Can be shared through a collection. They are read-only by default, and the user must grant write access | A shared view is someone else's code acting with your permissions |
| Who changes what | Users and their agents build views inside the platform. They never edit this repository | The repository is the platform, and views are content |

## Engineering rules

- **No comments in code.** Names and tests show what code does. Reasons go in specs and the architecture doc. A one-time cleanup removes the existing comments, after checking that each reason is already recorded in a doc.
- **Small specs and small changes.** Each part below gets its own spec, and its change touches only what that spec names. Track lines added and removed per change, to catch bloat early.

## Order of work

1. The no-comments rule in project guidance, then the comment cleanup.
2. Collections, membership and roles, enforced in the room.
3. The typed operations layer, then the MCP server on top of it.
4. Personal views: storage, sandboxing, sharing.

## Open questions

- How existing data in the single `workspace` moves into a first collection, and who owns it.
- How room names encode the collection (today `note_<id>`, `tasks_<id>`, `table_<id>`), and where membership is stored: D1 beside the auth tables, or a Durable Object per collection.
- Invitations: by email, by link, or both.
- Version history, so that a buggy view's edits can be undone.

## Working method

Development continues spec-first, with Superpowers, in the existing `dev`/`main` branch model. A new Claude Project with a coordinator, with this repository attached, can resume from this record. The coordinator plans, and the worker threads (Claude Code sessions) build. Each thread loads this repository's CLAUDE.md.
