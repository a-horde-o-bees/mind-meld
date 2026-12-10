# Mind Meld — project guidance

One repo running two live Cloudflare Workers: an always-current dev environment and a user-gated prod.

## Layout

- `packages/client` — Vite + React PWA. `src/collab/` holds the Yjs documents, `src/lib/` the pure helpers with their tests beside them, `src/components/` the views.
- `packages/worker` — the Worker: router (`index.ts`), auth, and one Durable Object per document (`room.ts`). Tests live in `test/`.
- `packaging/android-twa` — Play Store wrapper, no app code.

## Commands

Run from the repo root. There is no linter.

```bash
npm ci
npm run typecheck      # both sides; add -w @mind-meld/worker or -w @mind-meld/client for one
npm test
npm run build          # client
npm run dev            # the real Worker on :8787 via wrangler dev --env dev
```

Run only the checks for the paths a change touches, found with `git status --short` and `git diff --name-only dev...HEAD`:

| Changed path | Run from the repo root |
|---|---|
| `packages/worker/**` | `npm run typecheck -w @mind-meld/worker`, then `npm test -w @mind-meld/worker` |
| `packages/client/**` | `npm run typecheck -w @mind-meld/client`, `npm test -w @mind-meld/client`, then `npm run build` |
| `packages/worker/wrangler.jsonc` | also, from `packages/worker`, `npx wrangler deploy --dry-run --outdir /tmp/dry-run-dev --env dev` and the same with `prod` |
| `package.json`, `package-lock.json`, `tsconfig.base.json` | both sides |
| Only Markdown or `.claude/**` | nothing |

After a failure, fix it and re-run only the command that failed. Report each command as pass or fail, quoting the output of a failure, and never report a command that was not run.

To check a change in the running app, follow the README's "Getting started" once, then run `npm run build` and `npm run dev` and drive `http://localhost:8787` in a browser with Playwright. `node scripts/local-session.mjs` prints the cookie of a signed-in local account to set first: the sign-up form asks Cloudflare's bot check, which a sandboxed machine cannot reach.

## What agents get wrong here

- **Every wrangler command names `--env`.** Wrangler names each Worker `mind-meld-<env>`. The config's top level has no entry point, so a deploy without the flag fails.
- **Each `env.<name>` block repeats every binding.** Both blocks live in the one `wrangler.jsonc` on every branch, and Wrangler does not inherit bindings, vars or secrets, so one is added to every block. CI dry-runs each block for that reason.
- **The README documents how the environments are set up.** A change to configuration, environment variables, provisioning, secrets or the pipeline updates it in the same change. The Workers Builds settings and the `main` ruleset exist only as dashboard state, and the README is their single written home.
- **An undocumented `Env` field fails the worker suite.** Document the field in `wrangler.jsonc` or `.env.example`; never relax the test.
- **Order is a fractional key, never an array position.** Records, fields, links and sidebar items sort by their `order` string (`lib/fractional.ts`); splicing a shared array loses items under concurrent moves.
- **A document is "empty" only after `whenSynced`.** The local cache is empty on a device that has never opened the document.
- **No personal values in committed files.** The repo is public and nothing checks this automatically; an address or key the Worker needs is a per-Worker secret.
- **Branches.** Pull requests land on `dev`, the default branch, which deploys `mind-meld-dev` on push, and are squash-merged as soon as their checks pass, each becoming one commit that carries its description. Protected `main` deploys `mind-meld-prod` and receives only releases: `dev` merged in with a merge commit, only at the user's directive, never squashed or rebased. A release's description says in a few lines what changes for the people using prod, then lists every pull request it carries, and is the merge commit's message. A hotfix merged straight to `main` is merged back into `dev` at once. Nothing is shared between environments.

## Workflow

This repo uses no spec framework. Every change follows the same loop, built only from this file, the `implementer` agent and the pull request template. The session agent is the one the user talks to. It plans and reviews, and `implementer` does the building.

1. **Clarify** what the request leaves open (below).
2. **Plan** in plan mode. The plan is thrown away once the work lands.
3. **Instruct.** The session agent hands `implementer` a set of instructions: what to change, each behaviour that must hold, and what should be seen in the app afterwards.
4. **Build.** `implementer` makes the change with its tests (see Testing), runs the checks for what it changed (see Commands), and checks in the running app that what was meant to change has changed. It never commits or pushes.
5. **Review.** The session agent reads the uncommitted diff, answers what `implementer` raised, and sends adjustments and fixes back to the same `implementer` until the instructions are met and nothing in the diff is one of:
   - a bug fix without a test that failed before it
   - a comment that restates code, tells history or holds a placeholder
   - a configuration, secret or pipeline change without the matching README change
   - a wrangler command without `--env`
   - personal data in any file
   - a change unrelated to the task
   - a design choice still standing that the change now holds with a test, or has made untrue (see Design choices)
6. **Land.** Only when the review has nothing left to send back, the session agent:
   - runs the checks once more on the final diff and stops on a failure;
   - stages the files that belong to the change by name and commits them, with a title of at most 72 characters in the imperative;
   - pushes the branch and opens a pull request into `dev` under the template's two headings. The Summary says why the change was made, what was settled with the user and what was ruled out, and names each design choice removed or changed;
   - squash-merges it once its checks pass, without waiting for review, with the pull request's title and description as the commit message. The user reviews changes live on the dev site, and `main` is where their approval is required.

Spec and planning tools are not used here, even when one is installed on the machine: no Superpowers brainstorming or plan-writing skills, no spec-kit, no OpenSpec, and no per-change spec, design or proposal files.

The one planning file the repo may hold is a plan for work that spans several pull requests, in `docs/plans/`. It lists decisions and open questions only, loses each decision once a test or the code carries it, and is deleted when the work lands. Read the plan before working on its area.

## Clarify before building

Before a feature or a change to an interface, ask about anything the request leaves open: one question at a time, each with options to pick from, and never about something the code already answers. Small fixes skip this.

A request that conflicts with a why-note, a test or a design choice below is flagged before either changes; a note is evidence to weigh, not an order.

## Testing

- Each settled answer that constrains behaviour becomes a test.
- Every bug fix lands with a test that failed before the fix.
- A known gap is recorded as an `it.todo` or `it.fails` test, not as a comment.

## Where the why goes

- **Why a change was made** goes in the pull request description, under the template's two headings. The squash merge makes that description the commit message on `dev`, so the history is whole in git.
- **Why the code looks the way it does** goes in a why-note, written only where the code would look wrong without it: a comment beside that code, or a few lines in `docs/DECISIONS.md` when no one place in the code owns it. A note states current reality only: no history, no plans, no placeholders, and nothing the code or a name already says. Delete the note when it stops being true.
- **What the app is meant to be** goes in the design choices below: general choices only, current only, and never how a choice is carried out.
- The repo keeps no architecture or spec documents. Code, its comments and its tests describe the system; the design choices state intent and describe none of it. The README holds only what the code cannot say — environment setup, dashboard settings, costs — and claims only what has been observed working.

## Design choices

The choices the app is held to: what the product is meant to be and how its interface is meant to behave. Each one is general enough to apply to features not yet built, and specific enough that a screen or a change can be checked against it. They state intent, not a description of the code, so the app can fall short of them.

Before a feature or an interface change, see which choices it touches, build toward them, and flag a request that conflicts with one before building. A choice is current, not historical: when the user changes one, edit it in place in the same pull request. How a choice is carried out belongs in code and tests, not here.

A choice stays here only while it constrains something not yet built and no test could hold it. Every pull request checks the choices it touches: one that a test now holds is removed, one the change made untrue is rewritten, and one that has become a description of how something is carried out is cut back or removed. The session agent does this without asking and names each in the pull request's Summary, with the test that holds it. Adding a choice, or changing what one means, is the user's alone.

### The data belongs to the people using it

- **A document is records with fields its people define.** The platform ships starting shapes, never fixed kinds of document. A checklist, a Markdown page and a table are the same thing with different starting shapes, and each can grow into anything else.
- **Every document can be reshaped.** No starting shape, however simple, hides the data model or the switch that makes its blocks editable.
- **Shaping data never needs an agent.** Anything an agent can do to a document, a person can do by hand in the app. An agent is a faster way, never the only way.
- **Field kinds are a fixed vocabulary.** Shapes are composed freely from kinds the platform defines. Nobody, agent or person, defines a new kind with its own behaviour, so every interface can read every document.
- **Every record belongs to exactly one table.** A table is the only thing that holds records, and a reference is the only tie between them. A record nests under another through a reference that points at its own table.
- **Each fact is stored once.** One table per kind of thing, tied together by references. A thing has no "real" place it lives; any block may show it from any side.
- **A reference holds one record or several, as its field says.** Several are as many links, each added and removed on its own, so two people adding one at the same moment both keep theirs. A table between two others is for a link that needs fields of its own.
- **A reference says whether its record belongs to what it points at.** One that belongs is deleted with it, at every depth. One that is only related stays, with its field empty. The choice is made once, on the field, never at the moment of deleting.
- **Text is what Markdown can express, and no more.** The data matters, not its styling. Text is stored as structure so it merges cleanly, and is read and written as Markdown.
- **The app stores no files.** A picture or attachment is a web link.

### Shape is part of the document

- **The data model and the blocks are stored in the document**, so they sync, merge, carry the same permissions and appear in history exactly as the data does.
- **Identity is permanent, names are not.** Fields, choices, records and blocks are known by ids. Renaming, reordering and hiding never touch stored values, so an edit made against an older shape still lands in the right place.
- **A shape change is cheap and never rewrites records.** A record stores only the fields it has a value in.

### Data model and blocks are separate

- **The data model says what is stored. A block says how it is looked at.** Showing or hiding a field, nesting, numbering, filtering, sorting, grouping and totals are properties of a block, never of the data model.
- **Everything a person sees is a block.** People and agents compose blocks to build what they need: ones that show records, ones that hold text of their own, and ones that arrange others. There is no separate kind of thing for a view, a page or a container.
- **What can go inside a block is decided by data.** A block may need a table or a record, and may hand one to the blocks inside it. Only what fits is offered.
- **Nothing is shown unless a block says so.** A block names the fields it shows or says it shows them all, so what appears where can be read from the block alone.
- **A block works on what the block around it hands it.** Filtering, sorting and grouping are said once, on a block, and reach every block placed inside it; each of those may narrow, order and group further within that, as a query run on another's results. Nothing on a row filters for itself. A block a row opens stands on its own.
- **A list and a table show the same records.** A checklist is a list with a leading checkbox bound to a checkbox field, and an outline is a list numbered by depth: neither is a kind of data or a kind of block. Which field a block nests by is the block's to say.
- **What nests is shown whole in a list and a level at a time in a table.** A list indents each record under the one it belongs to. A table keeps its columns aligned by showing one level and stepping between them, and moving between levels never makes a record.
- **A document has a block to open on from the moment it has a shape.** Its first is called Default, and it is stored like any other.
- **Reading is whole or through a block.** A record is given in full, or as a block shows it. Nothing hands back a summary that could be mistaken for the record.
- **A row opens a block only where its block says so.** Opening is an action added to the row: what a row shows is edited where it is, whether or not the row opens anything.
- **An edit made through a block changes the underlying record.** A block never holds a copy of data.
- **A block is changed where it is used.** One switch turns the block a person is on into its editable form, in the same place. There is no separate screen for building.
- **A block can be kept and placed again.** It is saved to its document, to a collection for everyone in it, or to an account for one person. Outside its document it holds no data and is wired to tables when placed. Placing it makes a copy, so a document always holds everything it shows.
- **A block that lacks what it is wired to stays where it is and says so.** A saved block can be placed before a document has the tables it needs, or have them made as it is placed. Where a block's table or field is not there, the block is greyed out and names what it lacks until it is wired, and nothing else stops working around it.
- **Blocks are shared with the document.** Everyone who opens it sees the same blocks, and anyone who can edit it can change them.

### Nothing anyone wrote is lost quietly

- **Edits merge without asking anyone.** People work at the same time and offline, and their changes combine when they meet.
- **Where a merge cannot keep both, both are kept and flagged.** Two values set at once, a type conversion that fails, a value that breaks validation: each is shown as a conflict on every device until a person or an agent settles it. No winner is picked silently.
- **Only what a person is doing right now may be refused.** A move that would break something is refused at the moment it is tried, with the reason. What only a merge can produce is never refused, only flagged.
- **Structures are chosen so that concurrent work survives.** Order is a key on the item, never a position in an array. Each link, occurrence and counter subtotal has a key of its own. Settings that only make sense whole are stored whole.
- **A loop is drawn, never refused.** Records that nest in a circle are shown once, with a pointer back where the circle closes.
- **A removal says what it takes before it happens.** Removing a record, a field, a table or a choice counts what anyone filled in that goes with it: the records deleted and the values emptied in records that stay, followed to every depth and not only one step away. What nobody filled in is not counted. The count is put to whoever is removing, a person or an agent, and nothing goes until they say to go ahead.
- **Every document keeps its history.** Who changed what is readable in the app, shape changes included, and a change, a record, a field or a whole version can be restored. A change is shown in the block it was made in, as its author saw it.

### One set of rules for everyone

- **The collection is the permission boundary.** A collection is a group of people and their documents. There are no permissions inside a document; a different audience means a different collection.
- **The server enforces permissions on every change.** Nothing stored in a document is trusted to protect it.
- **Agents act as a person, through the same operations the app uses.** An agent gets the role its person has, no more, and nothing writes to a document except through the typed operations.
- **An agent is told up front only what each tool is for.** What a kind of change takes is read when that kind of change is about to be made, a part at a time, so an agent that never touches a part of the app never pays for its reference.
- **Every block reaches data through those operations.** A block someone coded runs apart from the app, with no network and no reach into the screen around it.
- **A coded block reaches only what it is wired to.** Whoever places it chooses the tables and fields its script is handed. It reads those and changes their records, never the document's shape, and a removal it asks for is still put to the person in front of it.
- **A coded block someone else wrote works the moment it is placed.** It says who wrote it and that it contains code, and asks nothing more, because what it can reach is already bounded.
- **A link stores only an id.** Whether it opens is decided by the reader's own permissions, so a link leaks nothing and survives a move.

### The interface

- **Plain words.** Labels use what an average person would say: "Data model", not "tables" or "schema". Technical terms stay out of the interface.
- **Tables never squish.** Columns size themselves to what they hold, and a table wider than the screen scrolls sideways.
- **A list looks like a list everywhere.** One item per line, wherever the list appears, inside a table cell included.
- **Properties are summed up where they are, and open in place.** A block, a table or a field says what is set on it in a few lines, and those lines expand where they stand into every option it has. Nothing about a thing is edited in a pop-up over the page, and its type is one of its properties.
- **A block is editable unless it says it is read only.** Records are added and changed wherever they are shown; a block that should only show says so.
- **Consequential actions sit in a ⋯ menu.** Delete, move and the like are never one stray click away, and nothing that changes data is placed where it is easy to hit by accident. Checkbox columns are avoided for that reason.
- **Order is changed by dragging a handle.** No up and down arrows.
- **Things are named and renamed in place.** No dialog for a name.
- **Phone and desktop are the same app.** A phone shows one full-screen pane at a time, and every feature is reachable on it.
- **Colour is never the only signal, and people's colours are colour-blind safe.** How changes are marked is the account's choice.
- **What others are doing is visible.** An incoming edit lights up in its author's colour, and a conflict is marked where it is.

### Running it

- **Works offline.** Every device holds a full copy, edits it directly and re-syncs on reconnect.
- **Idle costs nothing.** A document that nobody is changing uses no server time, however many people have it open. Nothing runs on a timer that could wait for the next change.
- **One build, everywhere.** The browser, the installed app and the Play Store app are the same site.
- **Environments share nothing.** Dev and prod each have their own data, secrets and address.

### Not yet settled

- Whether a block can be kept per person, not only shared by the document.
