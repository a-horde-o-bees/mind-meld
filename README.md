# Mind Meld

Collections of documents whose structure you define, updating live as their users type. Built on [Yjs](https://yjs.dev) CRDTs, running on Cloudflare Workers with one Durable Object per document.

- **🗂️ Documents** — records with fields you add, rename, reorder and hide by hand. Start from plain text, markdown, a checklist, an outline or a table, or from a template, then reshape it.
- **Field kinds** — short text, Markdown text, number, checkbox, date, choice, web link, document link, schedule, reference to one or several records of a table, collection member, counter and calculated (a count or sum over the records that point at a record). A field can be marked to flag duplicate values.
- **↻ Schedules** — a repeat pattern per record, with occurrences ticked off as they happen, and an Upcoming block that lists what is coming for a table's records, soonest first. A schedule with a time is one moment for every user, shown in each reader's own time zone.
- **Blocks** — everything a document shows, saved with it for every user: tables, lists, what is coming by a schedule, a record's page, text, tabs and columns side by side, each with its filters, sorts, groups, which fields show, and totals per group. What a document shows is changed where it is shown: an Edit switch outlines each block in place and opens its setup there. A list is edited where it is, and can tick its lines off, indent them under one another and number them by depth. A table of records that nest shows one level at a time, and every row has a button that shows what is under it. A block can be duplicated, or saved without its data to the collection for everyone in it or to your Private collection for yourself, and placed in another document: each table and field it used is matched there by name and kind, chosen, or made new. It can also be placed before the document has what it needs: it is greyed out, says what it lacks, and is wired later from its setup. A copy offers the newer version once its custom block is saved again; renaming a custom block, from the list it is offered in, offers nothing new. A block can also be coded: markup and a script of its own, wired to the tables and fields it may reach under the names its script uses. The script runs sealed off from the app and from the network, reads those tables, and changes only their records. That sealing has been observed in Chromium only. An agent writes one through the connector as it does any block. A custom block that holds code says so where it is offered, with who saved it, and a copy placed from one someone else saved says the same in its setup.
- **History** — every change is kept with who made it. History steps through them one change at a time, opening each on the block, record page or group its writer made it on, with what changed marked and what it took away struck through. A whole version can be restored.
- **Move and copy** — a document moves to another collection keeping its address, or is copied into a separate document.
- **Trees and graphs** — a list or a table nests records to any depth by a reference that points at their own table, and a reference that holds several links them to each other.
- **Agents** — an [MCP](https://modelcontextprotocol.io) server at `/mcp`. An agent app signs in as you and reads and changes your collections and documents through the same channels the app uses, able to do what you can in each collection apart from changing your account settings.

Everything works offline and re-syncs on reconnect, so the installable app is usable on a phone with no signal.

## Reach

One build serves three places:

| Where | How |
|---|---|
| Browser | Served by the Worker |
| Installable app | A [PWA](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps), installed from the browser |
| Google Play | A [Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity) wrapping the same site — see [`packaging/android-twa`](packaging/android-twa/README.md) |

## Getting started

```bash
npm install
cp packages/worker/.env.example packages/worker/.env   # then edit it
npm run db:migrate:local                                # create the tables
npm run build                                           # build the client
npm run dev                                             # http://localhost:8787
```

In a Claude Code cloud session, the SessionStart hook in [`.claude/hooks/session-start.sh`](.claude/hooks/session-start.sh) does the first three steps when the session starts, generating the `.env` secret itself, so only `npm run build` and `npm run dev` remain. It reinstalls or applies the schema again only when the lockfile, a `package.json` or a file in `packages/worker/migrations/` has changed.

`npm run dev` runs the real Worker locally via `wrangler dev --env dev`, serving the built client, the auth endpoints and the sync sockets from one origin, with `.env` supplying the secrets a deployed Worker gets from `wrangler secret put`. With no `RESEND_API_KEY` set, verification and password-reset emails are printed to the console instead of sent — which is usually what you want locally.

On a machine that cannot reach Cloudflare's Turnstile check, the sign-up form cannot make an account. `node scripts/local-session.mjs` writes one into the local database and prints its session cookie to set in the browser.

For a faster edit loop on the interface, run the Vite dev server alongside it:

```bash
npm run dev            # terminal one: the Worker on :8787
npm run dev:client     # terminal two: Vite on :5173, proxying /api and /parties
```

That needs `MIND_MELD_EXTRA_ORIGINS=http://localhost:5173` in `.env`, so the sign-in request from the Vite origin is trusted.

## Connecting an agent

Add `<origin>/mcp` to an agent app as a remote MCP server (a "connector" in some apps). The app sends you to Mind Meld to sign in and approve it, and from then on acts as you: it can do what you can in each collection, apart from changing your account settings, and a change of role applies to its next call. It has seven tools. `search` finds collections and documents by title, or records within one document. `read` answers a summary of your collections, of one collection or of one document, and each answer names the parameters that read further: members, custom blocks, the templates it can use, history kept and storage for a collection; full structure, records, history and a past version for a document. `create` makes a collection, or a document new, from a template or as a copy. `update` makes a list of changes inside one document or one collection, all or none: fields, blocks, records and text, or folders, custom templates and custom blocks, renaming, members, invites and moving documents. `whatif` tests such a list without making it, and `delete` deletes a whole document or collection, answering what would go until it is sent with `confirm`. `search`, `read`, `whatif` and `guide` are marked as only reading. The tool list says only what each tool is for: the reference for a kind of change is read through `guide`, a topic at a time.

Nothing is configured per environment: the address agents use and the sign-in endpoints all derive from `APP_URL`. An app introduces itself either with a Client ID Metadata Document or by registering itself, and neither grants anything until a signed-in person approves it.

Observed working on a local Worker with a scripted client: discovery, registration, sign-in, approval, token exchange and refresh, and every tool. Not yet observed with an agent app against a deployed environment.

## Configuration

Every variable is documented where it is set: [`packages/worker/.env.example`](packages/worker/.env.example) for local development and secrets, and the comments in [`packages/worker/wrangler.jsonc`](packages/worker/wrangler.jsonc) for each deployed environment. Anyone can sign up once the environment has its Turnstile keys; without them the Worker creates no new accounts. The rate limits and the caps on accounts, collections and documents are constants in [`packages/worker/src/limits.ts`](packages/worker/src/limits.ts).

## Environments

One `packages/worker/wrangler.jsonc` defines two Workers. Nothing is shared between them: each has its own Durable Objects, D1 database and secrets.

| Environment | Worker | Address | Deployed from | D1 database |
|---|---|---|---|---|
| `dev` | `mind-meld-dev` | `dev.mindmeld.ahordeobees.com` | `dev` branch | `mind-meld-dev` |
| `prod` | `mind-meld-prod` | `mindmeld.ahordeobees.com` | `main` branch | `mind-meld-prod` |

Each address is a [Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) named in the environment's `routes`, on a zone in the same Cloudflare account. The deploy creates its DNS record and certificate. Each Worker also still answers on `mind-meld-<name>.a-horde-o-bees.workers.dev`, which `MIND_MELD_EXTRA_ORIGINS` trusts so a session that began there keeps working. Signing in happens only at the address in `APP_URL`: the sign-in screen moves there from any other host, and Google sign-in, email links and agents use it alone.

The dev environment's addresses send `X-Robots-Tag: noindex`, so search engines leave them out. Its pages are static assets, so the header comes from `packages/client/public/_headers`, which names each dev host. Cloudflare adds the header by itself only to Preview URLs, not to a Worker's own workers.dev address or a Custom Domain. A host added to the dev environment is added to that file too, and the worker suite fails until it is.

Every wrangler command names its environment with `--env <name>`, and Wrangler names each Worker `mind-meld-<name>`. The config's top level has no entry point, so a deploy without the flag fails.

An environment is four things: an `env.<name>` block in `wrangler.jsonc`, a D1 database, a Worker with its own secrets, and a git branch that deploys it.

### Setting up an environment

The commands use `dev`; `prod` is the same with `prod` and `main` in place of `dev`. Requires a Cloudflare account (the free plan suffices, since SQLite-backed Durable Objects run on it) and Node 20+.

1. Authenticate wrangler. It opens a browser and stores no API token. An exported `CLOUDFLARE_API_TOKEN` silently overrides this login, so leave it unset.

   ```bash
   npx wrangler login
   ```

2. Create the database from `packages/worker/`, and put the printed `database_id` in `env.dev.d1_databases`.

   ```bash
   npx wrangler d1 create mind-meld-dev
   ```

3. In `env.dev`, set `routes` to the Custom Domain, and in `env.dev.vars` set `APP_URL` to that origin, `MIND_MELD_EXTRA_ORIGINS` to the Worker's workers.dev origin and `MAIL_FROM` to the sender.

4. Create a Turnstile widget for the environment: Cloudflare dashboard, **Turnstile**, **Add widget**, with the Worker's hostnames (the host of `APP_URL` and the workers.dev one) and the **Managed** mode. It shows a site key and a secret key, used in the next step. Each environment has its own widget.

5. Create the tables, set secrets and deploy, from the repo root.

   ```bash
   npm install
   npm run db:migrate:dev
   cd packages/worker
   openssl rand -base64 32 | npx wrangler secret put BETTER_AUTH_SECRET --env dev
   npx wrangler secret put TURNSTILE_SITE_KEY --env dev      # paste the widget's site key
   npx wrangler secret put TURNSTILE_SECRET_KEY --env dev    # paste its secret key
   cd ../..
   npm run deploy:dev
   ```

The database's schema is one file, `packages/worker/migrations/0001_schema.sql`, the only one in that directory, applied by `wrangler d1 migrations apply`, which records each file it has applied by name in the database's `d1_migrations` table. Every statement in it creates only what is missing. A database set up from the 21 files the directory held before it, as `mind-meld-dev`'s and every local one made then were, already has the same schema, so it takes this file once as new and is left unchanged by it. `mind-meld-prod`'s database was set up from the first eight of them, the ones `main` carries, and has an older schema, which this file would leave as it is, so it is to be emptied before prod is next released: drop every table in it, `d1_migrations` included, or create the database afresh with `npx wrangler d1 create mind-meld-prod` and put its new `database_id` in `env.prod.d1_databases`. That has not been done yet.

### Deployment

Each Worker is connected to its branch with Cloudflare Workers Builds (dashboard: Workers & Pages → the Worker → Settings → Build). These settings exist only in the dashboard:

| Setting | `mind-meld-dev` | `mind-meld-prod` |
|---|---|---|
| Git branch | `dev` | `main` |
| Root directory | `/` | `/` |
| Build command | `npm ci && npm run typecheck && npm test && npm run build` | same |
| Deploy command | `cd packages/worker && npx wrangler d1 migrations apply mind-meld-dev --remote --env dev && npx wrangler deploy --env dev` | the same with `mind-meld-prod` and `--env prod` |
| Preview builds | off | off |
| API token, build variables | as offered | as offered |

A push to the branch builds and deploys. A red typecheck or test fails the build and nothing deploys, and migrations run before the code that expects them. Cloudflare mints its own token, so no API token is stored anywhere. Preview builds are off because the default preview command names no environment; feature branches get CI on GitHub and deploy nowhere.

Connecting a Worker to the repository requires the Cloudflare Workers and Pages GitHub app to have access to it. The first build runs on the next push to the branch; there is no button to start one.

### Durable Objects

Each document is a room named `document_<id>`, and each collection's list of its documents a room named `collection_<id>`. Every room is a Durable Object of the class `Room`, bound as `Room` in each `env.<name>` block and reached at `/parties/room/<room>`. The class is declared in the `migrations` array of `wrangler.jsonc`, which only `wrangler deploy` applies.

Migration `v2` deletes the class `DocRoom` that held every room before it, with all they stored, and starts `Room` empty. The deploy that first carries it leaves an environment with no documents; prod's database is emptied before that deploy (see the end of "Setting up an environment"), so prod then has no accounts either. No deploy can be rolled back past `v2`. Running it has been observed on a local Worker only.

### Releases

A pull request into `dev` is squash-merged with its title and description as the commit message, so each becomes one commit on `dev` that carries its description. Auto-merge is turned on for each as it is opened, so GitHub merges it when the CI check passes.

A release is a pull request from `dev` into `main`, merged with a merge commit so `dev` stays an ancestor of `main` and nothing is rebased. Its description says in a few lines what changes for the people using prod, then lists every pull request it carries, which `git log --first-parent --format=%s origin/main..origin/dev` prints. The description is passed as the merge commit's message, since the repository's merge-commit setting keeps only the title. A hotfix merged straight to `main` is merged back into `dev` at once.

### Repository settings

The workflow in `CLAUDE.md` relies on these GitHub settings, which exist only in the dashboard. `scripts/check-repo-settings.sh` reads them and warns about any that differ; it runs at the start of every Claude Code session and can be run by hand, with `owner/name` to check another repository. A Claude Code cloud session can read the settings and cannot change them.

| Where | Setting |
|---|---|
| General → Default branch | `dev` |
| General → Pull Requests | squash merging allowed, with the pull request title and description as the default commit message |
| General → Pull Requests | "Allow auto-merge" on |
| General → Pull Requests | "Automatically delete head branches" on |
| Rules → Rulesets, `auto-merge` | targets `dev` by name, active: restrict deletions, block force pushes, and require the status check "Typecheck, test and build" with "Require branches to be up to date before merging" on, so the check ran on what will be merged. No pull request is required, so nothing else holds a merge back |
| Rules → Rulesets, `protect-main` | targets `main` by name, active: restrict deletions, block force pushes, require a pull request with zero approvals and only merge commits allowed, and require the same status check |

Auto-merge needs both the setting and a required check on `dev`: with nothing required, GitHub has nothing to wait for and will not hold a pull request. A pull request that `dev` has moved past waits until its branch is updated and the check has passed again. The rulesets target each branch by name rather than "default branch", since the default is `dev`.

### CI

`.github/workflows/ci.yml` runs on every push and pull request: typecheck, tests, the client build, and a credential-free `wrangler deploy --dry-run` of each environment block. Both blocks are checked on every branch because they live in the same file and repeat every binding, so an edit can break one while the other still bundles.

### Optional services

Each is set per environment.

- **Google sign-in**: a Google Cloud OAuth 2.0 **Web application** client with the Worker's origin under "Authorised JavaScript origins" and `<origin>/api/auth/callback/google` under "Authorised redirect URIs", then `wrangler secret put GOOGLE_CLIENT_ID --env <name>` and the same for `GOOGLE_CLIENT_SECRET`. The sign-in button appears once both are set.
- **Email** (verification and reset): a [Resend](https://resend.com) API key via `wrangler secret put RESEND_API_KEY --env <name>`. Without it, emails are logged by the Worker instead of sent. The `MAIL_FROM` var must use a domain verified in that Resend account; Resend's shared `onboarding@resend.dev` sender delivers only to the account owner's own address. `MAIL_FROM` is send-only, so `wrangler secret put MAIL_REPLY_TO --env <name>` names the mailbox that receives replies. A repository secret on GitHub does not reach a Worker.
- **Play Store app**: see [`packaging/android-twa`](packaging/android-twa/README.md).

### Cost

SQLite-backed Durable Objects run on the Workers Free plan, and websocket messages bill as requests. WebSocket hibernation is on, so a document's Durable Object is billed for duration only while it handles a message, not for as long as a tab shows it: on Cloudflare one open document was billed about 460 GB-s an hour without hibernation, which is about 11,000 GB-s a day against a free allowance of 13,000, and under 1 GB-s an hour with it. An open document sends nothing until it is changed, and no timer wakes its Durable Object. A change is sent once typing has paused for 2 seconds and at least every 15 seconds, or about once a second while another copy of the document is open, and is saved as it arrives. That timing has been observed on a local Worker, and its effect on the bill has not yet been observed on Cloudflare. The $5/month Workers Paid plan buys headroom and removes daily caps. D1, Durable Object storage, static assets and Resend's free tier cover the rest. One-off: Play Console $25, a domain about $10 a year. Check Cloudflare's current pricing before relying on these figures.

### Room memory

A Durable Object's isolate has 128 MB, and a room holds its whole document in it. `DOCUMENT_LIMIT` and `DOCUMENT_BACKSTOP` in `packages/core/src/collab/fullness.ts` are set from a measurement of what a room needs to hold a large document: the app's own `Room` in the workerd binary wrangler installs, with SQLite-backed storage on disk and real sockets, over stores built up over a year of changes. Repeat it whenever a room's memory behaviour changes, and before raising either number.

```bash
npm run measure -w @mind-meld/worker -- --help         # what it can measure, and how to narrow it
npm run measure -w @mind-meld/worker                   # records at 2 MiB, building the store included: 2.5 minutes on 4 cores
npm run measure -w @mind-meld/worker -- --full --plan  # every shape from 2 to 12.15 MiB, everything: prints its estimate, about 2.7 hours, and stops
```

It needs `npm ci` and nothing else, and has been run on Linux, where it also reads the workerd process's peak memory from `/proc`. Each run prints its tables, with how each number is read, and writes them and the raw results to `packages/worker/measure/out/runs/`. Built stores are kept in `packages/worker/measure/out/stores/` until the code that builds them changes. Git ignores the folder. `test/measure.test.ts` runs a tiny store through it on every test run, so a change to the room that the measurement no longer fits fails the suite.

Reading the result against 128 MB: the heap figures include the Worker's own code, about 15 MB. Array buffers, which hold every encoded update and storage value, are reported apart from the heap. Three things are not known: whether Cloudflare counts array buffers against the 128 MB, whether it counts used or committed heap, and how many rooms share one isolate. The measurement reports two rooms in one isolate for that last reason.

## Development

```bash
npm test         # unit tests for every package
npm run typecheck
npm run build
```

Pull requests target `dev`, the default branch. `main` receives only releases, merged from `dev`.

## Not built yet

- iOS packaging, and any native shell (Capacitor)
- File attachments
- Seeing and revoking the agent apps you approved, and approving one for only some collections or for reading only
- Server-side search across documents
