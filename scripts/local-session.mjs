// Prints the cookie of a signed-in account on the local Worker.
//
// Sign-up passes through Cloudflare's Turnstile check, which a machine without
// open network access cannot reach, so the account and its session are written
// straight into the local database and the cookie is signed with the secret in
// packages/worker/.env. `--local` keeps this off every deployed environment.
import { execFileSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'

const worker = new URL('../packages/worker/', import.meta.url)
const secret = /^BETTER_AUTH_SECRET=(.*)$/m.exec(readFileSync(new URL('.env', worker), 'utf8'))?.[1]
if (!secret) throw new Error('packages/worker/.env has no BETTER_AUTH_SECRET')

const id = randomBytes(12).toString('hex')
const token = randomBytes(24).toString('hex')
const now = new Date().toISOString()
const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
const sql =
  `insert into user (id, name, email, emailVerified, createdAt, updatedAt) values ('${id}', 'Local check', 'local-${id}@example.test', 1, '${now}', '${now}');` +
  `insert into session (id, expiresAt, token, createdAt, updatedAt, userId) values ('${id}', '${expires}', '${token}', '${now}', '${now}', '${id}');`
execFileSync('npx', ['wrangler', 'd1', 'execute', 'mind-meld-dev', '--local', '--env', 'dev', '--command', sql], {
  cwd: worker,
  stdio: 'ignore',
})

const signature = createHmac('sha256', secret).update(token).digest('base64')
console.log(`better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`)
