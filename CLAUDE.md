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

`/verify` runs the checks for whichever side changed. `/commit` runs verify, reviews the diff and commits without pushing.

## What agents get wrong here

- **Every wrangler command names `--env`.** Wrangler names each Worker `mind-meld-<env>`. The config's top level has no entry point, so a deploy without the flag fails.
- **Each `env.<name>` block repeats every binding.** Both blocks live in the one `wrangler.jsonc` on every branch, and Wrangler does not inherit bindings, vars or secrets, so one is added to every block. CI dry-runs each block for that reason.
- **The README documents how the environments are set up.** A change to configuration, environment variables, provisioning, secrets or the pipeline updates it in the same change. The Workers Builds settings and the `main` ruleset exist only as dashboard state, and the README is their single written home.
- **`Env` is generated from `wrangler.jsonc`.** After changing the config, run `npm run types -w @mind-meld/worker`; typecheck fails while `worker-configuration.d.ts` is stale. Only optional secrets are declared by hand in `src/env.ts`, and the worker suite fails on one that `.env.example` does not document: document it, never relax the test.
- **Order is a fractional key, never an array position.** Tasks, rows and sidebar items sort by their `order` string (`lib/fractional.ts`); splicing a shared array loses items under concurrent moves.
- **A document is "empty" only after `whenSynced`.** The local cache is empty on a device that has never opened the document.
- **No personal values in committed files.** The repo is public and nothing checks this automatically; the membership allowlist is a per-Worker secret.
- **Branches.** Pull requests land on `dev`, the default branch, which deploys `mind-meld-dev` on push. Protected `main` deploys `mind-meld-prod` and receives only releases: `dev` merged in with a merge commit, only at the user's directive, never squashed or rebased. A hotfix merged straight to `main` is merged back into `dev` at once. Nothing is shared between environments.

## Clarify before building

Before a feature or a change to an interface, ask about anything the request leaves open: one question at a time, each with options to pick from, and never about something the code already answers. Small fixes skip this. Plan in plan mode; no plan or spec files are kept in the repo.

A request that conflicts with a why-note or a test is flagged before either changes; a note is evidence to weigh, not an order.

## Testing

- Each settled answer that constrains behaviour becomes a test.
- Every bug fix lands with a test that failed before the fix.
- A known gap is recorded as an `it.todo` or `it.fails` test, not as a comment.

## Where the why goes

- **Why a change was made** goes in the pull request description, under the template's two headings, and in the commit message.
- **Why the code looks the way it does** goes in a why-note, written only where the code would look wrong without it: a comment beside that code, or a few lines in `docs/DECISIONS.md` when no one place in the code owns it. A note states current reality only: no history, no plans, no placeholders, and nothing the code or a name already says. Delete the note when it stops being true.
- The repo keeps no architecture or spec documents. Code, its comments and its tests describe the system. The README holds only what the code cannot say — environment setup, dashboard settings, costs — and claims only what has been observed working.
