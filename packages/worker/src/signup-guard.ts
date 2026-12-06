import type { Env } from './env'
import { RATES, withinRate } from './limits'

/**
 * What stands between the internet and the endpoints that create accounts or
 * send email: a Turnstile check and rate limits per network address and per
 * target email address.
 */

export class GuardError extends Error {
  constructor(
    readonly status: 'FORBIDDEN' | 'TOO_MANY_REQUESTS',
    message: string,
  ) {
    super(message)
  }
}

export const TURNSTILE_HEADER = 'x-turnstile-token'

const GUARDED = {
  '/sign-up/email': { rate: RATES.signUp, name: 'sign-up', challenged: true },
  '/send-verification-email': { rate: RATES.signUp, name: 'sign-up', challenged: true },
  '/request-password-reset': { rate: RATES.passwordReset, name: 'reset', challenged: true },
  '/sign-in/email': { rate: RATES.signIn, name: 'sign-in', challenged: false },
  '/change-password': { rate: RATES.changePassword, name: 'change-password', challenged: false },
  '/oauth2/register': { rate: RATES.registerApp, name: 'register-app', challenged: false },
} as const

/** Both halves, since the client cannot produce a token the secret would accept without the site key. */
export function turnstileConfigured(env: Env): boolean {
  return Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY)
}

export const SIGNUP_CLOSED = 'Sign-up is not open on this server yet.'

/** New accounts exist only behind the Turnstile check, on every path that creates one. */
export function assertSignupOpen(env: Env): void {
  if (!turnstileConfigured(env)) throw new GuardError('FORBIDDEN', SIGNUP_CLOSED)
}

export async function verifyTurnstile(env: Env, token: string | null, ip: string | null): Promise<boolean> {
  if (!token) return false
  const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY ?? '', response: token })
  if (ip) form.set('remoteip', ip)
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
    })
    return ((await response.json()) as { success?: unknown }).success === true
  } catch (err) {
    console.error('[turnstile] verification failed:', err)
    return false
  }
}

export interface AuthAttempt {
  path: string
  email: unknown
  token: string | null
  ip: string | null
}

const SLOW_DOWN = 'Too many attempts. Try again later.'

/**
 * Run before Better Auth handles a request. The network address is counted
 * first so a flood costs one database write each and never reaches Turnstile;
 * the target address is counted last so only a request that passed the check
 * can use up someone else's allowance.
 */
export async function guardAuthAttempt(env: Env, attempt: AuthAttempt, now = Date.now()): Promise<void> {
  const guarded = GUARDED[attempt.path as keyof typeof GUARDED]
  if (!guarded) return
  if (attempt.path === '/sign-up/email') assertSignupOpen(env)

  const { rate, name } = guarded
  if (!(await withinRate(env.DB, `${name}:ip:${attempt.ip ?? 'unknown'}`, rate.ip, now))) {
    throw new GuardError('TOO_MANY_REQUESTS', SLOW_DOWN)
  }

  // Without keys the reset form still works for the accounts that exist.
  if (guarded.challenged && turnstileConfigured(env)) {
    if (!(await verifyTurnstile(env, attempt.token, attempt.ip))) {
      throw new GuardError('FORBIDDEN', 'The check that you are human did not pass. Try again.')
    }
  }

  if ('email' in rate && typeof attempt.email === 'string') {
    const address = attempt.email.trim().toLowerCase()
    if (!(await withinRate(env.DB, `${name}:email:${address}`, rate.email, now))) {
      throw new GuardError('TOO_MANY_REQUESTS', SLOW_DOWN)
    }
  }
}
