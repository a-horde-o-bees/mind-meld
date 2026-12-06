import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { deleteAccount, forgetThisDevice, listAgentApps, revokeAgentApp, siteOf, type AgentApp } from '../lib/account'
import type { Person } from '../lib/types'

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function approvedOn(app: AgentApp): string | null {
  const when = app.approvedAt == null ? NaN : new Date(app.approvedAt).getTime()
  return Number.isNaN(when) ? null : `Approved ${DATE.format(when)}`
}

/** The signed-in person's own account: the agent apps acting as them, and deleting the account. */
export function AccountDialog({ self, onClose }: { self: Person; onClose: () => void }) {
  const [apps, setApps] = useState<AgentApp[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)

  const attempt = useCallback(async (action: () => Promise<void>) => {
    setError(null)
    try {
      await action()
      setApps(await listAgentApps())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.')
    }
  }, [])

  useEffect(() => {
    void attempt(async () => {})
  }, [attempt])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const revoke = (app: AgentApp) => {
    const name = app.name || 'this app'
    if (!window.confirm(`Revoke ${name}? It stops being able to read or change anything as you, right away.`)) return
    void attempt(() => revokeAgentApp(app.clientId))
  }

  const matches = typed.trim().toLowerCase() === self.email.toLowerCase()

  const remove = async (event: FormEvent) => {
    event.preventDefault()
    if (!matches || busy) return
    setBusy(true)
    setError(null)
    try {
      await deleteAccount(typed)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.')
      setBusy(false)
      return
    }
    await forgetThisDevice()
    // A fresh load, so nothing of the account is left in memory to sync or show.
    location.assign('/')
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Account">
      <div className="modal__panel">
        <h2>Account</h2>
        <p className="detail__hint">Signed in as {self.email}</p>

        <h3 className="account__heading">Connected agent apps</h3>
        {!apps && !error && <p className="detail__hint">Loading…</p>}
        {apps?.length === 0 && (
          <p className="detail__hint">No agent app is connected. One appears here after you approve it.</p>
        )}
        {apps && apps.length > 0 && (
          <ul className="people">
            {apps.map((app) => (
              <li key={app.clientId} className="people__row">
                <span className="people__who">
                  <span>{app.name || 'Unnamed app'}</span>
                  <span className="people__email">{[siteOf(app), approvedOn(app)].filter(Boolean).join(' · ')}</span>
                </span>
                <button type="button" className="button" onClick={() => revoke(app)}>
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}

        <h3 className="account__heading">Delete account</h3>
        {!deleting ? (
          <div>
            <button type="button" className="button button--danger" onClick={() => setDeleting(true)}>
              Delete account…
            </button>
          </div>
        ) : (
          <form className="account__delete" onSubmit={(event) => void remove(event)}>
            <p>
              This deletes your account for good: your sign-in (including the link to Google), every session, every
              agent approval, your personal collection, and any collection that has no other members, with all their
              documents. It cannot be undone.
            </p>
            <p>
              Collections you share with other people stay with them, including what you wrote there. Where you are the
              only owner, another member becomes the owner.
            </p>
            <label>
              Type <strong>{self.email}</strong> to confirm
              <input
                type="email"
                autoFocus
                autoComplete="off"
                value={typed}
                aria-label="Your email address, to confirm"
                onChange={(event) => setTyped(event.target.value)}
              />
            </label>
            <div className="modal__actions">
              <button type="button" className="button" disabled={busy} onClick={() => { setDeleting(false); setTyped('') }}>
                Cancel
              </button>
              <button type="submit" className="button button--danger" disabled={!matches || busy}>
                {busy ? 'Deleting…' : 'Delete my account'}
              </button>
            </div>
          </form>
        )}

        {error && (
          <p className="people__error" role="alert">
            {error}
          </p>
        )}

        <div className="modal__actions">
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
