---
name: verify
description: Run typecheck and tests for whichever side of the repo changed, the Worker or the client. Use before committing or when asked to check a change.
allowed-tools: Bash(git status *) Bash(git diff *) Bash(npm run typecheck *) Bash(npm test *) Bash(npm run build *) Bash(npx wrangler deploy --dry-run *)
---

Find what changed with `git status --short` and `git diff --name-only dev...HEAD`, then run only the checks for those paths. There is no linter in this repo.

| Changed path | Run from the repo root |
|---|---|
| `packages/worker/**` | `npm run typecheck -w @mind-meld/worker` then `npm test -w @mind-meld/worker` |
| `packages/client/**` | `npm run typecheck -w @mind-meld/client`, `npm test -w @mind-meld/client`, then `npm run build` |
| `packages/worker/wrangler.jsonc` | first `npm run types -w @mind-meld/worker`, then also, from `packages/worker`, `npx wrangler deploy --dry-run --outdir /tmp/dry-run-dev --env dev` and the same with `prod` |
| `package.json`, `package-lock.json`, `tsconfig.base.json` | both sides |
| Only Markdown or `.claude/**` | nothing |

After a failure, fix it and re-run only the command that failed.

Report each command with pass or fail. For a failure, quote the failing output. Do not report success for a command that was not run.
