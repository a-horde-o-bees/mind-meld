import { useState, type FormEvent } from 'react'
import { cleanName, NAME_MAX, NAME_RULE, renameAccount } from '../lib/account'
import { signOut } from '../lib/auth-client'

/** The name field of joining and of choosing a name: never left empty, and never more than a name may be. */
export function NameInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label>
      Name
      <input required value={value} maxLength={NAME_MAX} autoComplete="name" onChange={(event) => onChange(event.target.value)} placeholder="Ana Lee" />
    </label>
  )
}

/**
 * What a signed-in account with no name sees, in place of the whole app, until
 * it chooses one. Saving it updates the session, which lets the app in.
 */
export function ChooseName({ email }: { email: string }) {
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    const name = cleanName(typed)
    if (name === null) {
      setError(NAME_RULE)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await renameAccount(name)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not work.')
      setBusy(false)
    }
  }

  return <ChooseNameView email={email} typed={typed} busy={busy} error={error} onType={setTyped} onSave={() => void save()} onSignOut={() => void signOut()} />
}

export function ChooseNameView({
  email,
  typed,
  busy,
  error,
  onType,
  onSave,
  onSignOut,
}: {
  email: string
  typed: string
  busy: boolean
  error: string | null
  onType: (typed: string) => void
  onSave: () => void
  onSignOut: () => void
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault()
    onSave()
  }
  return (
    <main className="auth">
      <div className="auth__panel">
        <h1 className="auth__brand">
          <span aria-hidden="true">⬡</span> Mind Meld
        </h1>
        <p className="auth__tagline">Choose your name before you carry on. It is what the other members of your collections see, and you can change it later in Settings.</p>
        <form className="auth__form" onSubmit={submit}>
          <NameInput value={typed} onChange={onType} />
          {error && <p className="auth__error">{error}</p>}
          <button type="submit" className="button button--primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save name'}
          </button>
        </form>
        <div className="auth__links">
          <button type="button" onClick={onSignOut}>
            Not {email}? Sign out
          </button>
        </div>
      </div>
    </main>
  )
}
