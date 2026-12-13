import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { getAuth } from '../src/auth'
import { createCollection } from '../src/collections'
import type { Env } from '../src/env'
import worker from '../src/index'
import { MOST_ONLINE } from '../src/online'
import { addUser, counting, migratedDatabase } from './d1'

const SECRET = 'a-test-secret-that-is-long-enough-to-sign'

describe('a request carrying the longest list of the costliest online change', () => {
  it('stays within the 50 database queries a Worker invocation may make, its sign-in included', async () => {
    const raw = migratedDatabase()
    await addUser(raw, 'ana')
    const household = (await createCollection(raw, 'ana', 'Household')).id
    const { db, queries, reset } = counting(raw)
    const env = {
      APP_URL: 'https://planner.example.com',
      BETTER_AUTH_SECRET: SECRET,
      DB: db,
      Room: { idFromName: (room: string) => room, get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
    } as unknown as Env
    const context = await getAuth(env).$context
    const { token } = await context.internalAdapter.createSession('ana')
    const cookie = `${context.authCookies.sessionToken.name}=${encodeURIComponent(`${token}.${createHmac('sha256', SECRET).update(token).digest('base64')}`)}`
    // What the list leaves running after its answer counts against the same request.
    const background: Promise<unknown>[] = []
    reset()
    const changes = Array.from({ length: MOST_ONLINE }, (_, index) => ({ op: 'invite', email: `p${index}@example.com`, role: 'reader' }))
    const response = await worker.fetch(
      new Request(`https://planner.example.com/api/collections/${household}/changes`, { method: 'POST', headers: { cookie }, body: JSON.stringify({ changes }) }),
      env,
      { waitUntil: (work: Promise<unknown>) => void background.push(work) } as unknown as ExecutionContext,
    )
    await Promise.all(background)
    expect(response.status).toBe(200)
    expect(((await response.json()) as { done: unknown[] }).done).toHaveLength(MOST_ONLINE)
    expect(queries()).toBeLessThanOrEqual(50)
  })
})
