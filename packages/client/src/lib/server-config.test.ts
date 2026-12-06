import { afterEach, describe, expect, it, vi } from 'vitest'
import { probeServer, signInElsewhere } from './server-config'

const json = (body: unknown, status = 200) => () =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  )

const text = (body: string, status: number) => () =>
  Promise.resolve(new Response(body, { status, headers: { 'content-type': 'text/plain' } }))

describe('probeServer', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is ok when the server identifies itself, and reads the providers', async () => {
    const respond = json({ app: 'mind-meld', providers: { google: true } })
    let probed: string | undefined
    expect(
      await probeServer((url) => {
        probed = url
        return respond()
      }),
    ).toEqual({
      status: 'ok',
      config: { origin: null, providers: { google: true }, turnstileSiteKey: null },
    })
    expect(probed).toBe('/api/config')
    expect(await probeServer(json({ app: 'mind-meld', providers: { google: false } }))).toEqual({
      status: 'ok',
      config: { origin: null, providers: { google: false }, turnstileSiteKey: null },
    })
  })

  it('reads the Turnstile site key, and treats anything but a non-empty string as none', async () => {
    const key = async (turnstileSiteKey: unknown) => {
      const probe = await probeServer(json({ app: 'mind-meld', providers: {}, turnstileSiteKey }))
      return probe.status === 'ok' ? probe.config.turnstileSiteKey : probe.status
    }
    expect(await key('0x4AAA')).toBe('0x4AAA')
    expect(await key('')).toBeNull()
    expect(await key(null)).toBeNull()
    expect(await key(true)).toBeNull()
  })

  it('treats a provider flag that is not exactly true as off', async () => {
    const probe = await probeServer(json({ app: 'mind-meld', providers: { google: 'yes' } }))
    expect(probe).toEqual({ status: 'ok', config: { origin: null, providers: { google: false }, turnstileSiteKey: null } })
    expect(await probeServer(json({ app: 'mind-meld' }))).toEqual({
      status: 'ok',
      config: { origin: null, providers: { google: false }, turnstileSiteKey: null },
    })
  })

  it('is defunct when a server answers without the identity', async () => {
    // Cloudflare's page for a Worker that no longer exists.
    expect(await probeServer(text('error code: 1042', 404))).toEqual({ status: 'defunct' })
    // Some other app, or a stale Worker, answering JSON without the field.
    expect(await probeServer(json({ providers: { google: true } }))).toEqual({ status: 'defunct' })
    expect(await probeServer(json(null))).toEqual({ status: 'defunct' })
    expect(await probeServer(json({ app: 'other' }))).toEqual({ status: 'defunct' })
  })

  it('is offline when the request fails', async () => {
    expect(await probeServer(() => Promise.reject(new TypeError('Failed to fetch')))).toEqual({
      status: 'offline',
    })
  })

  it('is offline, not defunct, when our origin answers 5xx', async () => {
    expect(await probeServer(text('error code: 1101', 500))).toEqual({ status: 'offline' })
    expect(await probeServer(json({ error: 'boom' }, 503))).toEqual({ status: 'offline' })
  })

  it('is offline, not defunct, when something intercepted the probe', async () => {
    // A captive portal's sign-in page, reached by redirect. `redirected` is
    // read-only on a constructed Response, so the test defines it.
    const redirected = new Response('<html>sign in</html>', { status: 200 })
    Object.defineProperty(redirected, 'redirected', { value: true })
    expect(await probeServer(() => Promise.resolve(redirected))).toEqual({ status: 'offline' })

    // A proxy answering from its own origin without a redirect.
    vi.stubGlobal('location', { origin: 'https://mind-meld.example' })
    const elsewhere = new Response('<html>sign in</html>', { status: 200 })
    Object.defineProperty(elsewhere, 'url', { value: 'https://portal.example/login' })
    expect(await probeServer(() => Promise.resolve(elsewhere))).toEqual({ status: 'offline' })
  })
})

describe('where sign-in happens', () => {
  const config = (origin: string | null) => ({ origin, providers: { google: true }, turnstileSiteKey: null })
  const at = (url: string) => new URL(url)

  it('reads the address the server signs people in at', async () => {
    const probe = await probeServer(json({ app: 'mind-meld', origin: 'https://planner.example.com' }))
    expect(probe.status === 'ok' && probe.config.origin).toBe('https://planner.example.com')
  })

  it('moves to the server\'s address from any other host', () => {
    expect(signInElsewhere(config('https://planner.example.com'), at('https://planner.workers.example/doc/1'))).toBe(
      'https://planner.example.com',
    )
  })

  it('stays put on the server\'s own address, and on another port of the same host', () => {
    expect(signInElsewhere(config('https://planner.example.com'), at('https://planner.example.com/'))).toBeNull()
    expect(signInElsewhere(config('http://localhost:8787'), at('http://localhost:5173/'))).toBeNull()
  })

  it('stays put when the server names no usable address', () => {
    expect(signInElsewhere(config(null), at('https://planner.example.com/'))).toBeNull()
    expect(signInElsewhere(config('not a url'), at('https://planner.example.com/'))).toBeNull()
  })
})
