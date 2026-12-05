import type { DocRoom } from './room'

export interface Env {
  DocRoom: DurableObjectNamespace<DocRoom>
  DB: D1Database
  ASSETS: Fetcher

  APP_URL: string
  MAIL_FROM: string
  ANDROID_PACKAGE: string
  ANDROID_FINGERPRINTS: string
  MIND_MELD_EXTRA_ORIGINS?: string
  MIND_MELD_SESSION_RECHECK_MS?: string

  BETTER_AUTH_SECRET?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  RESEND_API_KEY?: string
  TURNSTILE_SITE_KEY?: string
  TURNSTILE_SECRET_KEY?: string
  MAIL_REPLY_TO?: string
}

export function listVar(value: string | undefined): string[] {
  return (value ?? '')
    .split(/[,\s]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
}
