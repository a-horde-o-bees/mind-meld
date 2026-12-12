import { useCallback, useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import {
  changePassword,
  cleanName,
  deleteAccount,
  forgetThisDevice,
  hasPassword,
  listAgentApps,
  NAME_MAX,
  PASSWORD_MIN,
  renameAccount,
  revokeAgentApp,
  siteOf,
  type AgentApp,
} from '../lib/account'
import { signOutEverywhere } from '../lib/auth-client'
import { readAccountRetention, resetAccountRetention, saveAccountRetention, type AccountRetention } from '../lib/retention'
import { formatBytes, readUsage, type Usage } from '../lib/usage'
import { canWrite, type Collection } from '../lib/collections'
import { buildHash } from '../lib/router'
import { DIFF_MARKS, readAppearance, saveAppearance, type Appearance } from '../lib/appearance'
import { PALETTES, hueAt, shadeOf } from '../collab/colours'
import { RetentionForm } from './RetentionForm'
import type { Person } from '@mind-meld/document/lib/types'

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function approvedOn(app: AgentApp): string | null {
  const when = app.approvedAt == null ? NaN : new Date(app.approvedAt).getTime()
  return Number.isNaN(when) ? null : `Approved ${DATE.format(when)}`
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'That did not work.')

/** Everything a signed-in person can change about their own account. */
export function Settings({ self, collections, onClose }: { self: Person; collections: Collection[]; onClose: () => void }) {
  return (
    <section className="settings" aria-label="Settings">
      <div className="settings__page">
        <header className="settings__header">
          <h1>Settings</h1>
          <button type="button" className="button" onClick={onClose}>
            Done
          </button>
        </header>

        <Profile self={self} />
        <Password />
        <Devices />
        <Storage collections={collections} />
        <HistoryDefaults />
        <Look />
        <AgentApps />
        <DeleteAccount self={self} />
      </div>
    </section>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings__section">
      <h2>{title}</h2>
      {children}
    </section>
  )
}

function Outcome({ error, notice }: { error: string | null; notice?: string | null }) {
  if (error) {
    return (
      <p className="members__error" role="alert">
        {error}
      </p>
    )
  }
  return notice ? (
    <p className="detail__hint" role="status">
      {notice}
    </p>
  ) : null
}

function Profile({ self }: { self: Person }) {
  const [name, setName] = useState(self.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const clean = cleanName(name)
  const changed = clean !== null && clean !== self.name

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!changed || busy) return
    setBusy(true)
    setError(null)
    setSaved(false)
    try {
      await renameAccount(clean)
      setName(clean)
      setSaved(true)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title="Profile">
      <form className="settings__form" onSubmit={(event) => void save(event)}>
        <label>
          Name
          <input
            value={name}
            maxLength={NAME_MAX}
            autoComplete="name"
            onChange={(event) => { setName(event.target.value); setSaved(false) }}
          />
        </label>
        <label>
          Email
          <input value={self.email} readOnly disabled />
        </label>
        <p className="detail__hint">Your name is what the other members of your collections see. Your email cannot be changed.</p>
        <Outcome error={error} notice={saved ? 'Name saved.' : null} />
        <div>
          <button type="submit" className="button button--primary" disabled={!changed || busy}>
            {busy ? 'Saving…' : 'Save name'}
          </button>
        </div>
      </form>
    </Section>
  )
}

function Password() {
  // Null until the server says whether this account signs in with a password at all.
  const [has, setHas] = useState<boolean | null>(null)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [changed, setChanged] = useState(false)

  useEffect(() => {
    let cancelled = false
    hasPassword().then(
      (answer) => { if (!cancelled) setHas(answer) },
      (err: unknown) => { if (!cancelled) setError(messageOf(err)) },
    )
    return () => {
      cancelled = true
    }
  }, [])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    setChanged(false)
    try {
      await changePassword(current, next)
      setCurrent('')
      setNext('')
      setChanged(true)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title="Password">
      {has === null && !error && <p className="detail__hint">Loading…</p>}
      {has === false && (
        <p className="detail__hint">This account signs in with Google and has no password of its own.</p>
      )}
      {has && (
        <form className="settings__form" onSubmit={(event) => void submit(event)}>
          <label>
            Current password
            <input
              required
              type="password"
              value={current}
              autoComplete="current-password"
              onChange={(event) => setCurrent(event.target.value)}
            />
          </label>
          <label>
            New password
            <input
              required
              type="password"
              value={next}
              minLength={PASSWORD_MIN}
              autoComplete="new-password"
              placeholder={`At least ${PASSWORD_MIN} characters`}
              onChange={(event) => setNext(event.target.value)}
            />
          </label>
          <p className="detail__hint">Changing your password logs you out on every other device.</p>
          <Outcome error={error} notice={changed ? 'Password changed.' : null} />
          <div>
            <button type="submit" className="button button--primary" disabled={busy || !current || next.length < PASSWORD_MIN}>
              {busy ? 'Changing…' : 'Change password'}
            </button>
          </div>
        </form>
      )}
      {!has && <Outcome error={error} />}
    </Section>
  )
}

function Devices() {
  const [error, setError] = useState<string | null>(null)
  const everywhere = () => {
    if (!window.confirm('Log out on every device, including this one?')) return
    signOutEverywhere().catch((err: unknown) => setError(messageOf(err)))
  }
  return (
    <Section title="Devices">
      <p className="detail__hint">
        You stay logged in on each device for 60 days after you last used it. Logging out everywhere ends every
        session at once, including this one.
      </p>
      <Outcome error={error} />
      <div>
        <button type="button" className="button" onClick={everywhere}>
          Log out everywhere
        </button>
      </div>
    </Section>
  )
}

function Storage({ collections }: { collections: Collection[] }) {
  const [usage, setUsage] = useState<Usage | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    readUsage().then(
      (answer) => { if (!cancelled) setUsage(answer) },
      () => { if (!cancelled) setFailed(true) },
    )
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <Section title="Storage">
      <StorageFigures usage={usage} failed={failed} editable={new Set(collections.filter(canWrite).map((collection) => collection.id))} />
    </Section>
  )
}

/** What each collection stores of what it may, or why that is not shown, and for an editor the way to free it. */
export function StorageFigures({ usage, failed, editable = new Set() }: { usage: Usage | null; failed: boolean; editable?: ReadonlySet<string> }) {
  return (
    <>
      <p className="detail__hint">
        Each collection has storage of its own. Every document in it counts towards it, with its history, whoever created it.
      </p>
      {!usage && !failed && <p className="detail__hint">Loading…</p>}
      {failed && <p className="detail__hint">What your collections store could not be loaded. Open settings again once you are online.</p>}
      {usage && (
        <ul className="settings__usage">
          {usage.collections.map((collection) => (
            <li key={collection.id}>
              {collection.name}: {formatBytes(collection.used)} of {formatBytes(collection.limit)}
              {editable.has(collection.id) && (
                <>
                  {' '}
                  <a className="settings__free" href={buildHash({ page: 'storage', collectionId: collection.id })}>
                    Free up storage
                  </a>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function HistoryDefaults() {
  const [limits, setLimits] = useState<AccountRetention | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const attempt = useCallback(async (action: () => Promise<AccountRetention>, done?: string) => {
    setError(null)
    setNotice(null)
    try {
      setLimits(await action())
      setNotice(done ?? null)
    } catch (err) {
      setError(messageOf(err))
    }
  }, [])

  useEffect(() => {
    void attempt(readAccountRetention)
  }, [attempt])

  return (
    <Section title="Change history">
      <p className="detail__hint">
        How many days the documents you create keep their history, unless an editor of their collection set a number of its own.
        History counts towards its collection's storage, and shortening it discards what is older for good.
      </p>
      {!limits && !error && <p className="detail__hint">Loading…</p>}
      {limits && (
        <RetentionForm
          value={limits.days}
          editable
          resetLabel="Reset to default"
          canReset={limits.custom}
          onSave={(days) => void attempt(() => saveAccountRetention(days), 'Saved.')}
          onReset={() => void attempt(resetAccountRetention, `Back to the recommended ${limits.recommended} days.`)}
        />
      )}
      <Outcome error={error} notice={notice} />
    </Section>
  )
}

function Look() {
  const [appearance, setAppearance] = useState<Appearance | null>(null)
  const [error, setError] = useState<string | null>(null)

  const attempt = useCallback(async (action: () => Promise<Appearance>) => {
    setError(null)
    try {
      setAppearance(await action())
    } catch (err) {
      setError(messageOf(err))
    }
  }, [])

  useEffect(() => {
    void attempt(readAppearance)
  }, [attempt])

  return (
    <Section title="Appearance">
      <p className="detail__hint">
        How a document's history marks what a change added and removed. Removed text is always struck through. Your choice follows your account
        to every device.
      </p>
      {!appearance && !error && <p className="detail__hint">Loading…</p>}
      {appearance && (
        <div className="marks" role="radiogroup" aria-label="How changes are marked">
          {DIFF_MARKS.map((mark) => (
            <label key={mark.id} className="marks__choice">
              <input type="radio" name="diff-mark" checked={appearance.diffMark === mark.id} onChange={() => void attempt(() => saveAppearance({ ...appearance, diffMark: mark.id }))} />
              <span>
                <b>{mark.name}</b>
                <span className="detail__hint">{mark.hint}</span>
              </span>
              <span className="marks__sample" data-diff={mark.id} aria-hidden="true">
                Ship <del>everything together</del> <ins>in two parts</ins>
              </span>
            </label>
          ))}
        </div>
      )}
      {appearance && (
        <>
          <p className="detail__hint">The colours other users' changes are outlined in. Each user in a document gets the next colour as they appear.</p>
          <div className="marks" role="radiogroup" aria-label="Colours for other users">
            {PALETTES.map((palette) => (
              <label key={palette.id} className="marks__choice">
                <input
                  type="radio"
                  name="palette"
                  checked={appearance.palette === palette.id}
                  onChange={() => void attempt(() => saveAppearance({ ...appearance, palette: palette.id }))}
                />
                <span>
                  <b>{palette.name}</b>
                  <span className="detail__hint">{palette.hint}</span>
                </span>
                <span className="marks__swatches" aria-hidden="true">
                  {Array.from({ length: 8 }, (_, position) => {
                    const hue = hueAt(position, palette.id)
                    return <span key={position} style={{ '--lit-hue': hue, '--lit-shade': `${shadeOf(hue, palette.id)}%` } as CSSProperties} />
                  })}
                </span>
              </label>
            ))}
          </div>
        </>
      )}
      <Outcome error={error} />
    </Section>
  )
}

function AgentApps() {
  const [apps, setApps] = useState<AgentApp[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const attempt = useCallback(async (action: () => Promise<void>) => {
    setError(null)
    try {
      await action()
      setApps(await listAgentApps())
    } catch (err) {
      setError(messageOf(err))
    }
  }, [])

  useEffect(() => {
    void attempt(async () => {})
  }, [attempt])

  const revoke = (app: AgentApp) => {
    const name = app.name || 'this app'
    if (!window.confirm(`Revoke ${name}? It stops being able to read or change anything as you, right away.`)) return
    void attempt(() => revokeAgentApp(app.clientId))
  }

  return (
    <Section title="Connected agent apps">
      <p className="detail__hint">An agent app you approved acts as you: it can read and change everything you can.</p>
      {!apps && !error && <p className="detail__hint">Loading…</p>}
      {apps?.length === 0 && (
        <p className="detail__hint">No agent app is connected. One appears here after you approve it.</p>
      )}
      {apps && apps.length > 0 && (
        <ul className="members">
          {apps.map((app) => (
            <li key={app.clientId} className="members__row">
              <span className="members__who">
                <span>{app.name || 'Unnamed app'}</span>
                <span className="members__email">{[siteOf(app), approvedOn(app)].filter(Boolean).join(' · ')}</span>
              </span>
              <button type="button" className="button" onClick={() => revoke(app)}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
      <Outcome error={error} />
    </Section>
  )
}

function DeleteAccount({ self }: { self: Person }) {
  const [deleting, setDeleting] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const matches = typed.trim().toLowerCase() === self.email.toLowerCase()

  const remove = async (event: FormEvent) => {
    event.preventDefault()
    if (!matches || busy) return
    setBusy(true)
    setError(null)
    try {
      await deleteAccount(typed)
    } catch (err) {
      setError(messageOf(err))
      setBusy(false)
      return
    }
    await forgetThisDevice()
    // A fresh load, so nothing of the account is left in memory to sync or show.
    location.assign('/')
  }

  return (
    <Section title="Delete account">
      {!deleting ? (
        <div>
          <button type="button" className="button button--danger" onClick={() => setDeleting(true)}>
            Delete account…
          </button>
        </div>
      ) : (
        <form className="settings__form" onSubmit={(event) => void remove(event)}>
          <p>
            This deletes your account for good: your sign-in (including the link to Google), every session, every
            agent approval, your Private collection, and every collection where you are the last editor, with all
            their documents, even where other members can read them. It cannot be undone.
          </p>
          <p>
            A collection that has another editor stays with its members, including what you wrote there.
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
          <Outcome error={error} />
          <div className="settings__actions">
            <button type="button" className="button" disabled={busy} onClick={() => { setDeleting(false); setTyped('') }}>
              Cancel
            </button>
            <button type="submit" className="button button--danger" disabled={!matches || busy}>
              {busy ? 'Deleting…' : 'Delete my account'}
            </button>
          </div>
        </form>
      )}
    </Section>
  )
}
