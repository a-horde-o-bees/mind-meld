import { useEffect, useState } from 'react'
import { needsName } from '../lib/account'
import { authClient, signOut, useSession } from '../lib/auth-client'
import { AuthScreens } from './AuthScreens'
import { ChooseName } from './ChooseName'

/**
 * Where a person lands when an agent app asks to connect to their account.
 * The server sends them here with the request in the address, signed; nothing
 * on this page is trusted to describe the request except what the server
 * confirms when asked.
 */
export function Authorize() {
  const { data: session, isPending } = useSession()
  if (isPending) return <main className="auth" aria-busy="true" />
  // Signing in from here carries the request along, and the server answers
  // with where to go next.
  if (!session?.user) return <AuthScreens />
  if (needsName(session.user)) return <ChooseName email={session.user.email} />
  return <Approve email={session.user.email} />
}

interface AskingApp {
  name: string
  /** The site the person is sent back to, which an app cannot make up the way it can its name. */
  returnsTo: string | null
}

function hostOf(address: string | null): string | null {
  try {
    return address ? new URL(address).host : null
  } catch {
    return null
  }
}

function Approve({ email }: { email: string }) {
  const request = new URLSearchParams(location.search)
  const clientId = request.get('client_id')
  const [app, setApp] = useState<AskingApp | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!clientId) return
    let cancelled = false
    void authClient.oauth2.publicClient({ query: { client_id: clientId } }).then(({ data, error: failed }) => {
      if (cancelled) return
      if (failed || !data) setError('That app could not be looked up. Start connecting again from the app.')
      else setApp({ name: data.client_name || 'An app', returnsTo: hostOf(request.get('redirect_uri')) })
    })
    return () => {
      cancelled = true
    }
    // The request is read once: this page is loaded anew for each one.
  }, [clientId])

  const decide = async (accept: boolean) => {
    setBusy(true)
    setError(null)
    const { data, error: failed } = await authClient.oauth2.consent({ accept })
    if (failed || !data?.url) {
      setError(failed?.message ?? 'That did not go through. Start connecting again from the app.')
      setBusy(false)
      return
    }
    location.assign(data.url)
  }

  return (
    <main className="auth">
      <div className="auth__panel">
        <h1 className="auth__brand">
          <span aria-hidden="true">⬡</span> Mind Meld
        </h1>
        {!clientId ? (
          <>
            <p className="auth__tagline">Nothing is asking to connect. This page opens when you connect an agent app to Mind Meld.</p>
            <a className="button button--primary" href="/">
              Open Mind Meld
            </a>
          </>
        ) : (
          <>
            <p className="auth__tagline">
              <strong>{app?.name ?? '…'}</strong> is asking to work in Mind Meld as you ({email}).
            </p>
            <p className="auth__footnote">
              It will be able to read and change everything you can, in your Private collection and in every collection
              you belong to, with the role you have in each. Allow it only if you started connecting this app yourself.
              {app?.returnsTo && <> You will be sent back to {app.returnsTo}.</>}
            </p>
            {error && <p className="auth__error">{error}</p>}
            <div className="auth__form">
              <button type="button" className="button button--primary" disabled={busy || !app} onClick={() => void decide(true)}>
                Allow
              </button>
              <button type="button" className="button button--ghost" disabled={busy} onClick={() => void decide(false)}>
                Deny
              </button>
            </div>
            <div className="auth__links">
              <button type="button" onClick={() => void signOut()}>
                Not {email}? Sign out
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  )
}
