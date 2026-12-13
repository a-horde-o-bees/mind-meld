import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { getAuth, googleConfigured, serverConfig, sessionCookies } from '../src/auth'
import { sendMail } from '../src/mailer'
import { listVar, type Env } from '../src/env'
import { collectionOfListRoom, isValidRoom, listRoomOf } from '../src/routing'
import { joinSnapshot, snapshotKey, splitSnapshot, staleKeys } from '../src/snapshot'

const env = (overrides: Partial<Env> = {}): Env =>
  ({
    APP_URL: 'https://planner.example.com',
    MAIL_FROM: 'Mind Meld <planner@example.com>',
    ANDROID_PACKAGE: '',
    ANDROID_FINGERPRINTS: '',
    ...overrides,
  }) as Env

describe('room names', () => {
  it('accepts the shapes this app creates', () => {
    expect(isValidRoom('collection_0b9f6c1e-7a52-4c1d-9a55-2f6f1f7f0c11')).toBe(true)
    expect(isValidRoom('document_ABC-123_x')).toBe(true)
    expect(isValidRoom('document_a1b2c3')).toBe(true)
  })

  it('names a collection’s list `collection_` and a document `document_`, and refuses the earlier names', () => {
    expect(listRoomOf('c1')).toBe('collection_c1')
    expect(collectionOfListRoom('collection_c1')).toBe('c1')
    expect(collectionOfListRoom('document_a1')).toBeNull()
    expect(isValidRoom('index_c1')).toBe(false)
    expect(isValidRoom('doc_a1b2c3')).toBe(false)
  })

  it('refuses anything else', () => {
    // Room names become storage names and appear in URLs, so traversal,
    // separators and unknown prefixes all have to be refused.
    expect(isValidRoom('../etc/passwd')).toBe(false)
    expect(isValidRoom('document_a/b')).toBe(false)
    expect(isValidRoom('other_abc')).toBe(false)
    expect(isValidRoom('note_a1b2c3')).toBe(false)
    expect(isValidRoom('workspace')).toBe(false)
    expect(isValidRoom('document_')).toBe(false)
    expect(isValidRoom('')).toBe(false)
    expect(isValidRoom(`document_${'x'.repeat(49)}`)).toBe(false)
  })
})

describe('config parsing', () => {
  it('splits lists on commas and whitespace, and lowercases', () => {
    expect(listVar(' Example.com, other.org\n third.net ')).toEqual([
      'example.com',
      'other.org',
      'third.net',
    ])
    expect(listVar('')).toEqual([])
    expect(listVar(undefined)).toEqual([])
  })
})

describe('configuration contract', () => {
  // Every field of Env must be named in wrangler.jsonc or .env.example, so no
  // setting is discoverable only by reading source.
  it('documents every Env field in wrangler.jsonc or .env.example', () => {
    const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    const documented = read('wrangler.jsonc') + read('.env.example')
    const fields = [...read('src/env.ts').matchAll(/^ {2}(\w+)\??:/gm)].map((match) => match[1]!)
    expect(fields.length).toBeGreaterThan(0)
    const undocumented = fields.filter((field) => !documented.includes(field))
    expect(undocumented).toEqual([])
  })
})

describe('google provider detection', () => {
  it('is configured only when both halves of the credential exist', () => {
    expect(googleConfigured(env({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }))).toBe(
      true,
    )
    expect(googleConfigured(env({ GOOGLE_CLIENT_ID: 'id' }))).toBe(false)
    expect(googleConfigured(env({ GOOGLE_CLIENT_SECRET: 'secret' }))).toBe(false)
    expect(googleConfigured(env())).toBe(false)
    // An empty string is unset, not configured.
    expect(googleConfigured(env({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' }))).toBe(false)
  })
})

describe('server config', () => {
  it('identifies the app so a cached client can tell a live origin from a dead one', () => {
    expect(serverConfig(env())).toEqual({
      app: 'mind-meld',
      origin: 'https://planner.example.com',
      providers: { google: false },
      turnstileSiteKey: null,
    })
    expect(
      serverConfig(env({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' })).providers
        .google,
    ).toBe(true)
  })
})

describe('the Turnstile site key the client is given', () => {
  it('is published only when the secret that verifies its tokens is set too', () => {
    expect(serverConfig(env({ TURNSTILE_SITE_KEY: 'site' })).turnstileSiteKey).toBeNull()
    expect(
      serverConfig(env({ TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' })).turnstileSiteKey,
    ).toBe('site')
  })
})

describe('snapshot chunking', () => {
  const bytes = (length: number) =>
    Uint8Array.from({ length }, (_, index) => index % 251)

  it('round-trips a value smaller than one chunk', () => {
    const original = bytes(100)
    const chunks = splitSnapshot(original, 1024)
    expect(chunks).toHaveLength(1)
    expect(joinSnapshot(chunks)).toEqual(original)
  })

  it('round-trips a value spanning several chunks', () => {
    const original = bytes(4097)
    const chunks = splitSnapshot(original, 1024)
    expect(chunks).toHaveLength(5)
    expect(chunks.at(-1)!.byteLength).toBe(1)
    expect(joinSnapshot(chunks)).toEqual(original)
  })

  it('round-trips a value that divides exactly', () => {
    const original = bytes(2048)
    const chunks = splitSnapshot(original, 1024)
    expect(chunks).toHaveLength(2)
    expect(joinSnapshot(chunks)).toEqual(original)
  })

  it('produces no chunks for an empty update', () => {
    expect(splitSnapshot(new Uint8Array(0))).toEqual([])
    expect(joinSnapshot([])).toEqual(new Uint8Array(0))
  })

  it('round-trips a real Yjs document', () => {
    const doc = new Y.Doc()
    const tasks = doc.getMap('tasks')
    for (let index = 0; index < 200; index += 1) {
      const task = new Y.Map()
      task.set('id', `t${index}`)
      task.set('title', `Task number ${index} with some text to take up room`)
      tasks.set(`t${index}`, task)
    }

    const update = Y.encodeStateAsUpdate(doc)
    const restored = new Y.Doc()
    Y.applyUpdate(restored, joinSnapshot(splitSnapshot(update, 512)))
    expect(restored.getMap('tasks').size).toBe(200)
    expect((restored.getMap('tasks').get('t42') as Y.Map<unknown>).get('title')).toBe(
      'Task number 42 with some text to take up room',
    )
  })

  it('names the keys left over by a shrinking snapshot', () => {
    expect(staleKeys(5, 2)).toEqual([snapshotKey(2), snapshotKey(3), snapshotKey(4)])
    expect(staleKeys(2, 5)).toEqual([])
    expect(staleKeys(3, 3)).toEqual([])
  })

  it('refuses a nonsensical chunk size', () => {
    expect(() => splitSnapshot(bytes(10), 0)).toThrow()
  })
})

describe('session signing secret', () => {
  it('refuses to build auth without BETTER_AUTH_SECRET', () => {
    expect(() => getAuth(env())).toThrow('BETTER_AUTH_SECRET')
  })
})

describe('outgoing mail', () => {
  afterEach(() => vi.unstubAllGlobals())

  const sent = async (overrides: Partial<Env>) => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    await sendMail(env({ RESEND_API_KEY: 'key', ...overrides }), {
      to: 'ana@example.com',
      subject: 'Hello',
      html: '<p>Hello</p>',
      text: 'Hello',
    })
    return JSON.parse(fetchMock.mock.calls[0]![1].body as string)
  }

  it('sends from the configured sender', async () => {
    expect((await sent({})).from).toBe('Mind Meld <planner@example.com>')
  })

  it('directs replies to MAIL_REPLY_TO when it is set', async () => {
    expect((await sent({ MAIL_REPLY_TO: 'support@example.com' })).reply_to).toBe(
      'support@example.com',
    )
  })

  it('sends no reply-to header without one', async () => {
    expect(await sent({})).not.toHaveProperty('reply_to')
  })
})

describe('the cookies kept with an open socket', () => {
  it('are the session ones only, whatever prefix the browser was given', () => {
    const header = 'theme=dark; better-auth.session_token=abc.def; other=1; __Secure-better-auth.session_token=xyz=='
    expect(sessionCookies(header)).toBe('better-auth.session_token=abc.def; __Secure-better-auth.session_token=xyz==')
    expect(sessionCookies('')).toBe('')
  })
})
