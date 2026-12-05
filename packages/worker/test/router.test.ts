import { describe, expect, it, vi } from 'vitest'
import worker from '../src/index'
import type { Env } from '../src/env'

describe('a room addressed over plain HTTP', () => {
  // A room answers internal requests from the Worker (wipe, re-check), so a
  // request from outside must never be passed through to one.
  it.each(['DELETE', 'POST', 'GET'])('is refused for %s without reaching the room', async (method) => {
    const reached = vi.fn(async () => new Response(null, { status: 204 }))
    const env = {
      DocRoom: { idFromName: () => ({}), get: () => ({ fetch: reached }) },
      ASSETS: { fetch: async () => new Response('app') },
    } as unknown as Env

    const response = await worker.fetch(
      new Request('https://planner.example.com/parties/doc-room/doc_abc123', { method }),
      env,
      {} as ExecutionContext,
    )

    expect(response.status).toBe(404)
    expect(reached).not.toHaveBeenCalled()
  })
})
