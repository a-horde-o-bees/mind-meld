#!/bin/bash
set -euo pipefail

cd "${CLAUDE_PROJECT_DIR:-.}"

# Only its warnings, which reach the session through stdout.
scripts/check-repo-settings.sh 2>&1 >/dev/null || true

[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0

hashes=node_modules/.session-start.sha256
if ! sha256sum --check --status "$hashes" 2>/dev/null; then
  rm -f "$hashes"
  echo "session-start: npm ci"
  npm ci --no-audit --no-fund --loglevel=error >/dev/null
  mapfile -t workspaces < <(node -p "require('./package.json').workspaces.join('\n')")
  sha256sum .claude/hooks/session-start.sh package.json package-lock.json \
    "${workspaces[@]/%//package.json}" >"$hashes"
fi

env_file=packages/worker/.env
if [ ! -e "$env_file" ]; then
  echo "session-start: creating $env_file"
  SECRET="$(openssl rand -base64 32)" awk \
    '/^BETTER_AUTH_SECRET=/ { print "BETTER_AUTH_SECRET=" ENVIRON["SECRET"]; next } { print }' \
    packages/worker/.env.example >"$env_file"
fi

# Kept inside wrangler's local state so it goes when the local database does.
# A digest of the whole listing, so an added migration counts as a change.
migrated=packages/worker/.wrangler/state/.session-start-migrations.sha256
digest="$(sha256sum packages/worker/migrations/* | sha256sum)"
if [ "$(cat "$migrated" 2>/dev/null)" != "$digest" ]; then
  rm -f "$migrated"
  echo "session-start: applying local D1 migrations"
  if ! out="$(CI=1 npm run db:migrate:local 2>&1)"; then
    printf '%s\n' "$out" >&2
    exit 1
  fi
  printf '%s\n' "$digest" >"$migrated"
fi
