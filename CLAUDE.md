# Mind Meld — project guidance

One repo running two live Cloudflare Workers: an always-current dev environment and a user-gated prod.

## Layout

- `packages/client` — Vite + React PWA. `src/collab/` holds the Yjs documents as the browser opens them, `src/lib/` the app's helpers with their tests beside them, `src/components/` the views.
- `packages/core` — what a document and a collection hold and the channel that reads and changes a document, shared by the client and the Worker, with tests beside the code; no React or browser.
- `packages/worker` — the Worker: router (`index.ts`), auth, and one Durable Object per document (`room.ts`). Tests live in `test/`.
- `packaging/android-twa` — Play Store wrapper, no app code.

## Commands

Run from the repo root. There is no linter.

```bash
npm ci
npm run typecheck      # every package; add -w @mind-meld/worker, -w @mind-meld/client or -w @mind-meld/core for one
npm test
npm run build          # client
npm run dev            # the real Worker on :8787 via wrangler dev --env dev
```

Run only the checks for the paths a change touches, found with `git status --short` and `git diff --name-only origin/dev...HEAD`:

| Changed path | Run from the repo root |
|---|---|
| `packages/worker/**` | `npm run typecheck -w @mind-meld/worker`, then `npm test -w @mind-meld/worker` |
| `packages/client/**` | `npm run typecheck -w @mind-meld/client`, `npm test -w @mind-meld/client`, then `npm run build` |
| `packages/core/**` | `npm run typecheck`, `npm test`, then `npm run build` |
| `packages/worker/wrangler.jsonc` | also, from `packages/worker`, `npx wrangler deploy --dry-run --outdir /tmp/dry-run-dev --env dev` and the same with `prod` |
| `package.json`, `package-lock.json`, `tsconfig.base.json` | every package: `npm run typecheck`, `npm test`, then `npm run build` |
| Only Markdown or `.claude/**` | nothing |

After a failure, fix it and re-run only the command that failed. Report each command as pass or fail, quoting the output of a failure, and never report a command that was not run.

To check a change in the running app, follow the README's "Getting started" once, then run `npm run build` and `npm run dev` and drive `http://localhost:8787` in a browser with Playwright. `node scripts/local-session.mjs` prints the cookie of a signed-in local account to set first: the sign-up form asks Cloudflare's bot check, which a sandboxed machine cannot reach.

## What agents get wrong here

- **Every wrangler command names `--env`.** Wrangler names each Worker `mind-meld-<env>`. The config's top level has no entry point, so a deploy without the flag fails.
- **Each `env.<name>` block repeats every binding.** Both blocks live in the one `wrangler.jsonc` on every branch, and Wrangler does not inherit bindings, vars or secrets, so one is added to every block. CI dry-runs each block for that reason.
- **The README documents how the environments are set up.** A change to configuration, environment variables, provisioning, secrets or the pipeline updates it in the same change. The Workers Builds settings and the GitHub repository settings exist only as dashboard state, which an agent can read and cannot change. The README is their single written home, and `scripts/check-repo-settings.sh` warns at session start when GitHub's differ from it.
- **An undocumented `Env` field fails the worker suite.** Document the field in `wrangler.jsonc` or `.env.example`; never relax the test.
- **Order is a fractional key, never an array position.** Records, fields, links and sidebar items sort by their `order` string (`packages/core/src/lib/fractional.ts`); splicing a shared array loses items under concurrent moves.
- **A document is "empty" only after `whenSynced`.** The local cache is empty on a device that has never opened the document.
- **Nothing stored needs carrying forward.** The app has one user, in dev only, and prod's data is wiped before prod is used. A change to how something is stored replaces the old form outright: no code that still reads the old form, no conversion of it, and no test of it. The one document kept is "Food orders" in dev: a change that would stop it reading says so in its plan, and the session agent reshapes it through the agent's tools once the change is deployed. A change to the database's schema adds the next numbered file beside `packages/worker/migrations/0001_schema.sql`, since a database applies each file once: it brings the schema forward and need not keep the rows. An older copy of the app's code is carried no further than stored data is: an address the Worker drops gets no answer of its own, only the one every unanswered request under `/api/` gets. This holds until the repo owner says the app has data to keep.
- **No personal values in committed files.** The repo is public and nothing checks this automatically; an address or key the Worker needs is a per-Worker secret.
- **Branches.** Pull requests land on `dev`, the default branch, which deploys `mind-meld-dev` on push, and are squash-merged as soon as their checks pass, each becoming one commit that carries its description. Protected `main` deploys `mind-meld-prod` and receives only releases: `dev` merged in with a merge commit, only at the user's directive, never squashed or rebased. A release's description says in a few lines what changes for the people using prod, then lists every pull request it carries, and is the merge commit's message. A hotfix merged straight to `main` is merged back into `dev` at once. Nothing is shared between environments.

## Workflow

This repo uses no spec framework or planning tool, even when one is installed on the machine, and keeps no per-change spec, design or proposal files. Every change follows the same loop, built only from this file, the `implementer` agent and the pull request template. The session agent is the one the user talks to. It plans and reviews, and `implementer` does the building. One `implementer` builds one piece of work: changes that depend on each other and are reviewed together. Each piece lands as one pull request. It is resumed for what review sends back on that piece, and a different piece of work starts a fresh one, so no agent carries context the work in hand does not need. The session agent makes a change itself when writing the instructions for it would take longer than making it: it already knows the exact edit, and nothing has to be explored or checked in the running app. Such a change gets the same checks, the same review list and the same landing.

1. **Clarify** what the request leaves open (below).
2. **Plan.** The session agent describes what is planned, divided into its pieces of work and the order they land in, and builds only after the user signs off. The plan is thrown away once the work lands.
3. **Instruct.** The session agent hands `implementer` a set of instructions: what to change, each behaviour that must hold, and how the work is to be verified beyond its tests and checks. The session agent chooses that verification to fit the piece: enough to show what was meant to change has changed and nothing else has, and no more. For example: a check in the running app with a screenshot of each case, on a phone and a desktop where the layout differs; a measurement taken before and after, where the piece is about speed or memory; a randomized comparison with the behaviour before, where the piece rebuilds something that must behave the same. A piece whose tests already show everything is given none.
4. **Build.** `implementer` makes the change with its tests (see Testing), runs the checks for what it changed (see Commands), and carries out the verification its instructions name. It lists in its report what it verified and how, with any screenshots, and the session agent passes them on when the piece lands. It never commits or pushes.
5. **Review.** The session agent reads the uncommitted diff, answers what `implementer` raised, and sends adjustments and fixes back to the same `implementer` until the instructions are met and nothing in the diff is one of:
   - a bug fix without a test that failed before it
   - a comment that restates code, tells history or holds a placeholder
   - a configuration, secret or pipeline change without the matching README change
   - a wrangler command without `--env`
   - personal data in any file
   - a change unrelated to the task
   - anything that contradicts a design rule, or a change to a rule that the repo owner has not confirmed (see Design rules)
6. **Land.** Only when the review has nothing left to send back, the session agent:
   - brings the branch up to the latest `dev`, since another session may have landed work on it meanwhile, then runs the checks once more on the final diff and stops on a failure;
   - stages the files that belong to the change by name and commits them, with a title of at most 72 characters in the imperative;
   - pushes the branch and opens a pull request into `dev` under the template's two headings. The Summary says why the change was made, what was settled with the user and what was ruled out, and names each design rule changed;
   - turns on auto-merge for it, by squash, and moves on: GitHub merges it once its check passes, without waiting for review. The session agent does not subscribe to the pull request or wait for it, and confirms it merged before starting the next piece of work. A pull request that `dev` has moved past does not merge until its branch is up to date: the session agent updates the branch and lets the check run again. The user reviews changes live on the dev site, and `main` is where their approval is required.

When a piece of work has landed, the session agent tells the user what comes next and asks whether to start it: the next piece of the plan, the next entry of the worklist, or whatever else the conversation left open.

The one planning file the repo may hold is the worklist, `docs/worklist.md`: the work that is planned and not yet built, in the order it is to be done. It lists decisions and open questions only, loses each one once a test or the code carries it, and is deleted when nothing is left in it. It holds only what remains to be done: work that is finished or was given up leaves it, and the pull requests keep the record. Read it before working on anything it lists. An edit to it lands in the pull request of the code it belongs to. Decisions that change no code are gathered into one pull request, not one each.

## Clarify before building

Before a feature or a change to an interface, ask about anything the request leaves open: one question at a time, each with options to pick from, and never about something the code already answers. Before a piece whose behaviour turns on a rule, work through the cases the rule does not plainly settle, such as two users acting at once, a boundary being crossed or something failing part-way, and ask about each one that could be read two ways. Small fixes skip this.

A request that conflicts with a why-note or a test is flagged before either changes; a note is evidence to weigh, not an order. A conflict with a design rule is handled as that section says.

## Testing

- Each settled answer that constrains behaviour becomes a test.
- Every bug fix lands with a test that failed before the fix.
- A known gap is recorded as an `it.todo` or `it.fails` test, not as a comment.
- No test builds a stored state that the code on the branch could not have written, starting from nothing. A test of how data stored an older way reads or changes is not written (see "Nothing stored needs carrying forward").
- Whatever verification a piece is given, its report says only what was run and seen; a step that was skipped is said to be skipped.

## Where the why goes

- **Why a change was made** goes in the pull request description, under the template's two headings, which becomes the commit message on `dev`.
- **Why the code looks the way it does** goes in a why-note, written only where the code would look wrong without it: a comment beside that code, or a few lines in `docs/DECISIONS.md` when no one place in the code owns it. A note states current reality only: no history, no plans, no placeholders, and nothing the code or a name already says. Delete the note when it stops being true.
- **What the app is meant to be** goes in the design rules below: general rules only, current only, and never how a rule is carried out.
- The repo keeps no architecture or spec documents. Code, its comments and its tests describe the system; the design rules state intent and describe none of it. The README holds only what the code cannot say — environment setup, dashboard settings, costs — and claims only what has been observed working.

## Design rules

The rules the app is held to: what the product is meant to be and how it is meant to behave. They state intent, not a description of the code, so the app can fall short of them. Each rule stands alone as a complete thought, and the rules carry no category headings. A rule is referred to by its first sentence, so rules can be added and reordered freely.

Before a feature or an interface change, see which rules it touches, build toward them, and flag a request that conflicts with one before building.

A rule stays here only while it constrains something not yet built, or says something no test could hold. Every pull request checks the rules it touches, and the session agent proposes what it finds: removing a rule a test now holds, or cutting back one that has drifted into describing how something is carried out. No rule is added, removed or reworded, and nothing that contradicts a rule is built or deployed, until the session agent has reviewed it with the repo owner and they have confirmed. Each rule changed is named in the pull request's Summary.

- **A user is anyone acting on a document or a collection, and the system is everything the app supplies.** A user is a person, or an agent acting for one. The system is the app and all it provides to every user alike.
- **A document holds everything about itself.** Its contents all live in the document, in one format the system controls, shaped freely within that format.
- **A document holds no files.** Everything in a document is stored as text a person could read and write by hand; a picture inside an interface is drawn by its code. A picture, attachment or any other file lives elsewhere. A user may store its address as data, which the system shows as a link and never opens itself. This keeps every document small enough to store, sync and show the full history of.
- **Everything in a document has a permanent identity.** A name is only a label: renaming or moving a thing never changes what refers to it.
- **Each thing in a document is stored once.** Where the same thing is needed in more than one place, those places refer to it and never keep a copy of their own. A change is made once and shows everywhere the thing is used.
- **Users extend what the system provides by combining it.** The system supplies the basic kinds of data and interface. A user can define new kinds from them, as a programmer defines types from a language's built-in ones. A kind a user defines is made only of system kinds, so it is stored, changed and shown as a difference like anything else.
- **An interface is code and configuration, stored apart.** The code says how an interface looks and behaves and what can be configured. The configuration says what data one use of it is connected to and how it is configured. A document stores the configuration of every interface it uses. The code of an interface the system supplies stays with the system and updates with it; a user can read it, and can take a copy into the document to change, after which that copy no longer updates. An interface a user wrote has its code stored once in the document, as the user wrote it.
- **Every interface runs sealed off from the rest of the system.** The system's own interfaces run the same way a user's do, with the same reach and the same limits. An interface reaches only the data its configuration connects it to.
- **A document or a collection changes only through the system.** Every change goes through one controlled channel, which protects the contents and records the change. Making a document with its starting contents, whether new, from a template or as a copy, is not a change to it.
- **The system may refuse an invalid change as it is made, and says why.** If future changes make existing content invalid, it is kept and marked for a user to settle.
- **A change shows its side effects before it is made.** Where a change would delete, invalidate or put into conflict anything beyond what the user is changing directly, the system shows what and how much. It makes the change only when the user accepts.
- **A change that is hard to reverse is never one stray action away.** The system's interfaces put such changes behind a deliberate step.
- **Users change a document at the same time, and no change is lost.** Changes that can both stand are combined. Where two cannot, the system keeps both for a user to settle. It never picks a winner and never stops anyone's work to ask. Anything that depends on a conflict shows that it does, and points to the conflict that needs settling.
- **A document can be used without a connection.** A user reads and changes it offline, and their changes join everyone else's when the connection returns.
- **Every change to a document or a collection can be reviewed.** History records who made each change. Every change is shown as a difference, what was there before beside what replaced it, in a standard form the system provides for each kind of thing a document or a collection can hold.
- **Access is decided by the collection a document is in.** A collection is a group of users and the documents they share. A user's access is the same for every document in it and for everything inside each one: they may change it, or only read it. An agent has the same access as the user it acts for. The system checks access on every change, and trusts nothing stored in a document to protect it. Nothing in a document is hidden from a user who may read it. An interface set to read only prevents changes made through it, and limits no user.
- **A user is known to others by the name they chose, never by their address.** The system shows a user's address to no one else, and an address a user typed to invite someone only to that user.
- **Everything a user can do, apart from changing their own account settings, works on a phone, on a desktop and through an API.**
- **A document nobody is changing costs nothing to keep open.** Nothing runs on a timer that could wait for the next change.
- **Contents are what users make, and they can change offline.** A document's contents are its data, the structure of that data and the interfaces built over it. A collection's contents are the list of its documents, with each one's title, icon and place, and its custom templates and custom blocks. Contents can change without a connection, and where two changes cannot both stand they are kept for a user to settle.
- **Settings decide who can reach what, and they change only online.** A collection's settings are its name, its members and their roles, its invites and how long it keeps history. A user's account settings are theirs alone. Settings change only through a request the system answers at once, and are never in conflict: a change made against a value someone else has since changed is refused, and says why.
