# Mind Meld — project guidance

One repo running two live Cloudflare Workers: an always-current dev environment and a user-gated prod.

## Design intent

[DESIGN.md](DESIGN.md) holds the design choices the app is held to: what the product is meant to be and how its interface is meant to behave, stated generally enough to cover features not yet built. It reflects intent, not a description of the code, so the app can fall short of it. Read it before a feature or an interface change, build toward it, and flag a request that conflicts with one of its choices before building. When the user changes a choice, edit it in place in the same pull request.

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

`/verify` runs the checks for whichever side changed. `/commit` runs verify, reviews the diff and commits without pushing.

## What agents get wrong here

- **Every wrangler command names `--env`.** Wrangler names each Worker `mind-meld-<env>`. The config's top level has no entry point, so a deploy without the flag fails.
- **Each `env.<name>` block repeats every binding.** Both blocks live in the one `wrangler.jsonc` on every branch, and Wrangler does not inherit bindings, vars or secrets, so one is added to every block. CI dry-runs each block for that reason.
- **The README documents how the environments are set up.** A change to configuration, environment variables, provisioning, secrets or the pipeline updates it in the same change. The Workers Builds settings and the `main` ruleset exist only as dashboard state, and the README is their single written home.
- **An undocumented `Env` field fails the worker suite.** Document the field in `wrangler.jsonc` or `.env.example`; never relax the test.
- **Order is a fractional key, never an array position.** Records, fields, links and sidebar items sort by their `order` string (`lib/fractional.ts`); splicing a shared array loses items under concurrent moves.
- **A document is "empty" only after `whenSynced`.** The local cache is empty on a device that has never opened the document.
- **No personal values in committed files.** The repo is public and nothing checks this automatically; an address or key the Worker needs is a per-Worker secret.
- **Branches.** Pull requests land on `dev`, the default branch, which deploys `mind-meld-dev` on push, and are merged as soon as their checks pass. Protected `main` deploys `mind-meld-prod` and receives only releases: `dev` merged in with a merge commit, only at the user's directive, never squashed or rebased. A hotfix merged straight to `main` is merged back into `dev` at once. Nothing is shared between environments.

## Workflow

This repo uses no spec framework. Every change follows the same loop, built only from this file, the two skills and the pull request template:

1. **Clarify** what the request leaves open (below).
2. **Plan** in plan mode. The plan is thrown away once the work lands.
3. **Build** the change with its tests (see Testing).
4. **`/verify`**, then **`/commit`**.
5. **Open a pull request into `dev`** using the template's two headings.
6. **Merge it into `dev` once its checks pass**, without waiting for review. The user reviews changes live on the dev site, and `main` is where their approval is required.

Spec and planning tools are not used here, even when one is installed on the machine: no Superpowers brainstorming or plan-writing skills, no spec-kit, no OpenSpec, and no per-change spec, design or proposal files.

The one planning file the repo may hold is a plan for work that spans several pull requests, in `docs/plans/`. It lists decisions and open questions only, loses each decision once a test or the code carries it, and is deleted when the work lands. Read the plan before working on its area.

## Clarify before building

Before a feature or a change to an interface, ask about anything the request leaves open: one question at a time, each with options to pick from, and never about something the code already answers. Small fixes skip this.

A request that conflicts with a why-note, a test or a choice in `DESIGN.md` is flagged before either changes; a note is evidence to weigh, not an order.

## Testing

- Each settled answer that constrains behaviour becomes a test.
- Every bug fix lands with a test that failed before the fix.
- A known gap is recorded as an `it.todo` or `it.fails` test, not as a comment.

## Where the why goes

- **Why a change was made** goes in the pull request description, under the template's two headings, and in the commit message.
- **Why the code looks the way it does** goes in a why-note, written only where the code would look wrong without it: a comment beside that code, or a few lines in `docs/DECISIONS.md` when no one place in the code owns it. A note states current reality only: no history, no plans, no placeholders, and nothing the code or a name already says. Delete the note when it stops being true.
- **What the app is meant to be** goes in `DESIGN.md`: general choices only, current only, and never how a choice is carried out.
- The repo keeps no architecture or spec documents. Code, its comments and its tests describe the system; `DESIGN.md` states intent and describes none of it. The README holds only what the code cannot say — environment setup, dashboard settings, costs — and claims only what has been observed working.
