import type { Env } from './env'

export interface Mail {
  to: string
  subject: string
  html: string
  text: string
}

/**
 * Transactional email.
 *
 * Cloudflare has no outbound email product — Email Routing is inbound only, and
 * Workers cannot speak SMTP — so this goes out over Resend's HTTP API. With no
 * API key configured the message is logged instead, which keeps signup
 * verification and password reset exercisable under `wrangler dev`.
 */
export async function sendMail(env: Env, mail: Mail): Promise<void> {
  if (!env.RESEND_API_KEY) {
    console.log(
      `[mail] (no RESEND_API_KEY, not sent)\n  to: ${mail.to}\n  subject: ${mail.subject}\n  ${mail.text}`,
    )
    return
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [mail.to],
      ...(env.MAIL_REPLY_TO ? { reply_to: env.MAIL_REPLY_TO } : {}),
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
    }),
  })

  if (!response.ok) {
    // Surface the provider's reason: a bounced verification mail otherwise
    // looks to the user like a broken signup with no explanation anywhere.
    throw new Error(`resend rejected the message (${response.status}): ${await response.text()}`)
  }
}

export function actionEmail(heading: string, body: string, url: string, cta: string): Pick<Mail, 'html' | 'text'> {
  return {
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.5;color:#111">
  <h2 style="margin:0 0 12px">${heading}</h2>
  <p style="margin:0 0 20px">${body}</p>
  <p style="margin:0 0 20px"><a href="${url}" style="background:#3b6ef6;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">${cta}</a></p>
  <p style="margin:0;color:#666;font-size:13px">If the button does not work, paste this link into your browser:<br>${url}</p>
</div>`,
    text: `${heading}\n\n${body}\n\n${cta}: ${url}\n`,
  }
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]!)
}

/**
 * Tells someone they were invited to a collection, which they join or decline
 * in the app. The inviter's name and the collection's name are whatever their
 * authors typed, so they are escaped before they reach the HTML body.
 */
export function inviteEmail(
  inviter: string,
  collection: string,
  role: 'editor' | 'reader',
  appUrl: string,
  hasAccount: boolean,
): Pick<Mail, 'subject' | 'html' | 'text'> {
  const heading = `${inviter} invited you to ${role === 'editor' ? 'edit' : 'read'} “${collection}”`
  const body = hasAccount
    ? 'The invitation waits in your list of collections in Mind Meld. Open it there to join or decline.'
    : 'Create a Mind Meld account with this email address. The invitation then waits in your list of collections, to join or decline.'
  const cta = hasAccount ? 'Open Mind Meld' : 'Create an account'
  return {
    subject: `${heading} on Mind Meld`,
    html: actionEmail(escapeHtml(heading), body, appUrl, cta).html,
    text: actionEmail(heading, body, appUrl, cta).text,
  }
}
