/**
 * Bindings, vars and required secrets come from `wrangler.jsonc` by way of
 * `npm run types`. The optional secrets are declared here because no
 * deployment is required to set them.
 */
export interface Env extends Cloudflare.DevEnv {
  MIND_MELD_ALLOWED_DOMAINS?: string
  MIND_MELD_ALLOWED_EMAILS?: string
  MIND_MELD_EXTRA_ORIGINS?: string
  MIND_MELD_SESSION_RECHECK_MS?: string

  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  RESEND_API_KEY?: string
}

export function listVar(value: string | undefined): string[] {
  return (value ?? '')
    .split(/[,\s]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
}

export function isTruthy(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}
