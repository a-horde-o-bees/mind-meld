import { describe, expect, it } from 'vitest'
import { getAuth } from '../src/auth'
import type { Env } from '../src/env'
import worker from '../src/index'
import { RATES } from '../src/limits'
import { migratedDatabase } from './d1'

// One database for the file: the sign-in plugin sets up its tables' fixed rows
// once per process, as it does in a Worker, and would not for a second one.
const DB = migratedDatabase()

const env = () =>
  ({
    APP_URL: 'https://planner.example.com',
    BETTER_AUTH_SECRET: 'a-test-secret-that-is-long-enough-to-sign',
    MAIL_FROM: 'Mind Meld <planner@example.com>',
    DB,
  }) as unknown as Env

const get = (given: Env, path: string, init?: RequestInit) =>
  worker.fetch(new Request(`https://planner.example.com${path}`, init), given, {} as ExecutionContext)

describe('how an agent app finds out where to sign in', () => {
  it('is refused without a token and pointed at the description of this server', async () => {
    const response = await get(env(), '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain(
      'resource_metadata="https://planner.example.com/.well-known/oauth-protected-resource/mcp"',
    )
  })

  it('describes the server, and the sign-in endpoints it trusts, against the migrated schema', async () => {
    const given = env()
    const resource = await get(given, '/.well-known/oauth-protected-resource/mcp')
    expect(resource.status).toBe(200)
    expect(await resource.json()).toMatchObject({
      resource: 'https://planner.example.com/mcp',
      authorization_servers: ['https://planner.example.com/api/auth'],
    })

    const server = await get(given, '/.well-known/oauth-authorization-server/api/auth')
    expect(server.status).toBe(200)
    expect(await server.json()).toMatchObject({
      authorization_endpoint: 'https://planner.example.com/api/auth/oauth2/authorize',
      token_endpoint: 'https://planner.example.com/api/auth/oauth2/token',
      registration_endpoint: 'https://planner.example.com/api/auth/oauth2/register',
      client_id_metadata_document_supported: true,
      // Every token stands for a person who approved the app; none is issued to an app alone.
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
    })
  })

  it('refuses a token it did not issue', async () => {
    const response = await get(env(), '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer not-a-token' },
      body: '{}',
    })
    expect(response.status).toBe(401)
  })
})

describe('an agent app introducing itself', () => {
  const register = (from: string) =>
    get(env(), '/api/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': from },
      body: JSON.stringify({ client_name: 'Desk Agent', redirect_uris: ['http://127.0.0.1:4455/callback'], token_endpoint_auth_method: 'none' }),
    })

  it('may take the sign-in back on a local port, as desktop and command-line agents do', async () => {
    const response = await register('203.0.113.7')
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ client_name: 'Desk Agent', resources: ['https://planner.example.com/mcp'] })
  })

  it('is slowed down when one network address registers again and again', async () => {
    for (let attempt = 0; attempt < RATES.registerApp.ip.max; attempt++) expect((await register('203.0.113.8')).status).toBe(201)
    expect((await register('203.0.113.8')).status).toBe(429)
  })
})

describe('the migrated schema', () => {
  // better-auth refuses to run against tables that differ from what it writes,
  // which is how an upgrade without its migration shows up.
  it('is one the installed better-auth accepts', async () => {
    const response = await getAuth(env()).handler(new Request('https://planner.example.com/api/auth/ok'))
    expect(response.status).toBe(200)
  })
})
