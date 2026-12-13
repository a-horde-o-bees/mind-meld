import { cimd } from '@better-auth/cimd'
import { mcp } from '@better-auth/mcp'
import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { jwt } from 'better-auth/plugins'
import { cleanAccountName, NAME_RULE } from './account'
import { listVar, type Env } from './env'
import { actionEmail, sendMail } from './mailer'
import { assertSignupOpen, guardAuthAttempt, GuardError, TURNSTILE_HEADER, turnstileConfigured } from './signup-guard'

const DAY = 60 * 60 * 24

export interface SessionUser {
  id: string
  name: string
  email: string
  image: string | null
}

/**
 * Better Auth is configured per request because its bindings (D1, secrets) only
 * exist on the request's `env`. The instance is memoised per `env` object so a
 * single request that touches auth several times builds it once.
 */
const cache = new WeakMap<Env, ReturnType<typeof build>>()

export function getAuth(env: Env) {
  let auth = cache.get(env)
  if (!auth) {
    auth = build(env)
    cache.set(env, auth)
  }
  return auth
}

/**
 * Whether Google sign-in is live. The single truth shared by the Better Auth
 * provider registration below and `/api/config`, so the client's button can
 * never disagree with what the server accepts.
 */
export function googleConfigured(env: Env): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)
}

/**
 * Body of `GET /api/config`. `app` is a positive identity: a client served from
 * cache on an origin that no longer runs Mind Meld gets some other answer here
 * (Cloudflare's "worker not found" page, a stranger's Worker) and can tell.
 * Never drop the field: a deploy without it shows every cached client the
 * defunct-origin notice until it reloads against a build that has it again.
 */
export function serverConfig(env: Env): {
  app: 'mind-meld'
  origin: string
  providers: { google: boolean }
  turnstileSiteKey: string | null
} {
  return {
    app: 'mind-meld',
    // Google sign-in and email links come back to this address only, so a
    // client served from any other one sends people here to sign in.
    origin: env.APP_URL,
    providers: { google: googleConfigured(env) },
    // Null hides the sign-up form's check, and the server refuses sign-up to match.
    turnstileSiteKey: turnstileConfigured(env) ? env.TURNSTILE_SITE_KEY! : null,
  }
}

/** The address agents connect to, which is also what their access tokens are issued for. */
export function mcpResource(env: Env): string {
  return `${env.APP_URL}/mcp`
}

/** Where a person approves an agent's request to connect. A page of the client app. */
export const AUTHORIZE_PAGE = '/authorize'

function build(env: Env) {
  if (!env.BETTER_AUTH_SECRET) throw new Error('BETTER_AUTH_SECRET is not set')

  const google = googleConfigured(env)
    ? {
        google: {
          clientId: env.GOOGLE_CLIENT_ID!,
          clientSecret: env.GOOGLE_CLIENT_SECRET!,
        },
      }
    : {}

  return betterAuth({
    appName: 'Mind Meld',
    baseURL: env.APP_URL,
    basePath: '/api/auth',
    secret: env.BETTER_AUTH_SECRET,
    database: env.DB,
    // The deployed origin, plus any extra dev origins (the Vite server runs on
    // its own port and proxies here, so its origin arrives on every request).
    trustedOrigins: [env.APP_URL, ...listVar(env.MIND_MELD_EXTRA_ORIGINS)],

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      sendResetPassword: async ({ user, url }) => {
        await sendMail(env, {
          to: user.email,
          subject: 'Reset your Mind Meld password',
          ...actionEmail(
            'Reset your password',
            'Someone asked to reset the password for this account. If that was not you, ignore this message and nothing changes.',
            url,
            'Choose a new password',
          ),
        })
      },
    },

    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        await sendMail(env, {
          to: user.email,
          subject: 'Confirm your Mind Meld address',
          ...actionEmail(
            'Confirm your email address',
            'Confirm this address to finish setting up your Mind Meld account.',
            url,
            'Confirm address',
          ),
        })
      },
    },

    socialProviders: google,

    // Agents get their tokens from the OAuth endpoints below, so the session
    // JWT route that the jwt plugin would add is switched off: nothing here
    // needs it, and it would sign browser sessions with the same key.
    disabledPaths: ['/token'],

    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      // Lets an agent act as a person who signs in and approves it. The token
      // it gets names only that person; what they may touch is looked up in
      // the collections on every call, so a change of role applies at once.
      mcp({
        resource: mcpResource(env),
        loginPage: AUTHORIZE_PAGE,
        consentPage: AUTHORIZE_PAGE,
        // Agent apps introduce themselves in one of two ways: by a metadata
        // document at an address they own (below), or, for apps that predate
        // that, by registering themselves here. Neither grants anything until
        // a signed-in person approves the app.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Desktop and command-line agents take the sign-in back on a local
        // port, which a registration read as a website's would be refused.
        clientRegistrationDefaultApplicationType: 'infer',
        // No app acts on its own behalf here: every token stands for a person.
        grantTypes: ['authorization_code', 'refresh_token'],
        // Auth is rebuilt for each request, and without this the plugin
        // would read its resource table on every one of them.
        resourceSeedScope: 'process',
      }),
      cimd({
        metadataProfile: 'mcp-2026-07-28',
        // A Worker's fetch leaves from Cloudflare's network and cannot reach
        // a private address, which is what the plugin asks of its transport.
        fetchClientMetadataResource: (input, init) => fetch(input, { ...init, redirect: 'manual' }),
      }),
    ],

    session: {
      // Sliding window: an active teammate is never signed out, while a device
      // left idle for two months stops being a way in.
      expiresIn: 60 * DAY,
      updateAge: 1 * DAY,
    },

    advanced: {
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        // Persistent rather than browser-session scoped, so "stay logged in"
        // survives closing the app or restarting the phone.
        secure: env.APP_URL.startsWith('https://'),
      },
    },

    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/sign-up/email' && cleanAccountName((ctx.body as { name?: unknown } | undefined)?.name) === null) {
          throw new APIError('BAD_REQUEST', { message: NAME_RULE })
        }
        const headers = ctx.headers ?? ctx.request?.headers
        await guarded(() =>
          guardAuthAttempt(env, {
            path: ctx.path,
            email: (ctx.body as { email?: unknown } | undefined)?.email,
            token: headers?.get(TURNSTILE_HEADER) ?? null,
            ip: headers?.get('cf-connecting-ip') ?? null,
          }),
        )
      }),
    },

    databaseHooks: {
      user: {
        create: {
          // The only gate on the Google path, which never passes through the
          // sign-up endpoint the hook above guards. A name Google does not
          // supply is left empty, and the app asks the person for one first.
          before: async (user) => {
            await guarded(async () => assertSignupOpen(env))
            return { data: { ...user, name: cleanAccountName(user.name) ?? '' } }
          },
        },
        update: {
          before: async (user) => {
            if (!('name' in user)) return { data: user }
            const name = cleanAccountName(user.name)
            if (!name) throw new APIError('BAD_REQUEST', { message: NAME_RULE })
            return { data: { ...user, name } }
          },
        },
      },
    },
  })
}

/** Report a refusal in the shape Better Auth turns into a response with a readable message. */
async function guarded(check: () => Promise<void>): Promise<void> {
  try {
    await check()
  } catch (err) {
    if (err instanceof GuardError) throw new APIError(err.status, { message: err.message })
    throw err
  }
}

export async function getSessionUser(env: Env, request: Request): Promise<SessionUser | null> {
  const session = await getAuth(env).api.getSession({ headers: request.headers })
  if (!session?.user) return null
  return {
    id: session.user.id,
    name: session.user.name,
    email: session.user.email,
    image: session.user.image ?? null,
  }
}

/**
 * The part of a cookie header that proves the session. A socket's state is
 * kept with the socket while the room sleeps, in at most 16 KB, and a browser
 * may send far more than that in cookies that are nobody's session.
 */
export function sessionCookies(header: string): string {
  return header
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => pair.slice(0, pair.indexOf('=')).endsWith('session_token'))
    .join('; ')
}
