import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { onCollectionsChanged } from '../collab/notices'
import {
  addPerson,
  cancelInvite,
  canWrite,
  invitedNotice,
  listMembers,
  removalQuestion,
  removeMember,
  ROLE_LABELS,
  setRole,
  waitingInvite,
  type Collection,
  type Invite,
  type Member,
  type Role,
} from '../lib/collections'
import { readCollectionRetention, saveCollectionRetention } from '../lib/retention'
import type { Person } from '@mind-meld/document/lib/types'
import { RetentionForm } from './RetentionForm'
import { Avatar } from './ui'

const ROLES = Object.keys(ROLE_LABELS) as Role[]

/** The name to rename a collection to from what was typed, or null where saving would change nothing. */
export function nameToSave(draft: string, current: string): string | null {
  const name = draft.trim()
  return name === '' || name === current ? null : name
}

export function NameForm({
  name,
  draft,
  onDraft,
  onSave,
}: {
  name: string
  draft: string
  onDraft: (draft: string) => void
  onSave: (name: string) => void
}) {
  const next = nameToSave(draft, name)
  const save = (event: FormEvent) => {
    event.preventDefault()
    if (next !== null) onSave(next)
  }
  return (
    <form className="members__add" onSubmit={save}>
      <input value={draft} aria-label="Collection name" onChange={(event) => onDraft(event.target.value)} />
      <button type="submit" className="button button--primary" disabled={next === null}>
        Save
      </button>
    </form>
  )
}

function NameSection({ name, editable, onSave }: { name: string; editable: boolean; onSave: (name: string) => void }) {
  const [draft, setDraft] = useState(name)

  useEffect(() => {
    setDraft(name)
  }, [name])

  return (
    <section className="members__section">
      <h3>Name</h3>
      {editable ? <NameForm name={name} draft={draft} onDraft={setDraft} onSave={onSave} /> : <p>{name}</p>}
    </section>
  )
}

/** How many days the collection's documents keep their history; `days` is null until it has loaded. */
export function HistorySection({ days, editable, onSave }: { days: number | null; editable: boolean; onSave: (days: number) => void }) {
  return (
    <section className="members__section">
      <h3>Change history</h3>
      {days !== null && (
        <>
          <p className="detail__hint">
            Every document in this collection keeps its history for this many days.
            {editable && ' Shortening it discards what is older for good.'}
          </p>
          <RetentionForm value={days} editable={editable} onSave={onSave} />
        </>
      )}
    </section>
  )
}

/** A collection's settings. The personal one has only its change history: nobody else is in it, and its name is the app's. */
export function CollectionSettingsDialog({
  collection,
  self,
  documents,
  onRename,
  onClose,
  onLeft,
}: {
  collection: Collection
  self: Person
  /** How many documents the collection holds, for the question asked before leaving deletes it. */
  documents: number
  /** Renames the collection; a refusal throws. */
  onRename: (name: string) => Promise<void>
  onClose: () => void
  /** The person left; `deleted` when they were its last editor and the collection went with them. */
  onLeft: (deleted: boolean) => void
}) {
  const [membership, setMembership] = useState<{ members: Member[]; invites: Invite[] } | null>(null)
  const [retention, setRetention] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [role, setNewRole] = useState<Role>('editor')
  const editor = canWrite(collection)
  const shared = !collection.personal

  const load = useCallback(async () => {
    const [listed, days] = await Promise.all([shared ? listMembers(collection.id) : null, readCollectionRetention(collection.id)])
    setMembership(listed)
    setRetention(days)
  }, [collection.id, shared])

  const attempt = useCallback(
    async (action: () => Promise<void>) => {
      setError(null)
      setNotice(null)
      try {
        await action()
        await load()
      } catch (err) {
        setError(err instanceof Error ? err.message : 'That did not work.')
      }
    },
    [load],
  )

  useEffect(() => {
    void attempt(async () => {})
  }, [attempt])

  // Someone joining, declining or being invited by another editor shows while the table is open.
  useEffect(() => onCollectionsChanged(() => void load().catch(() => {})), [load])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const add = (event: FormEvent) => {
    event.preventDefault()
    void attempt(async () => {
      const added = await addPerson(collection.id, email, role)
      setEmail('')
      setNotice(invitedNotice(added))
    })
  }

  const remove = (member: Member) => {
    const leaving = member.userId === self.id
    const { question, deletes } = removalQuestion(collection, membership?.members ?? [], member, self.id, documents)
    if (!window.confirm(question)) return
    void attempt(async () => {
      await removeMember(collection.id, member.userId, deletes)
      if (leaving) onLeft(deletes)
    })
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`Settings for ${collection.name}`}>
      <div className="modal__panel">
        <h2>Settings for “{collection.name}”</h2>

        {shared && <NameSection name={collection.name} editable={editor} onSave={(name) => void attempt(() => onRename(name))} />}

        {shared && (
          <section className="members__section">
            <h3>Members</h3>

            {!membership && !error && <p className="detail__hint">Loading…</p>}

            {membership && (
              <div className="members__scroll">
                <table className="members__table">
                  <thead>
                    <tr>
                      <th scope="col">Member</th>
                      <th scope="col">Role</th>
                      <th scope="col">
                        <span className="visually-hidden">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {membership.members.map((member) => (
                      <tr key={member.userId}>
                        <td>
                          <span className="members__person">
                            <Avatar person={{ ...member, id: member.userId }} size={24} />
                            <span className="members__who">
                              <span>{member.name}</span>
                              <span className="members__email">{member.email}</span>
                            </span>
                          </span>
                        </td>
                        <td>
                          {editor ? (
                            <select
                              value={member.role}
                              aria-label={`Role of ${member.name}`}
                              onChange={(event) =>
                                void attempt(() => setRole(collection.id, member.userId, event.target.value as Role))
                              }
                            >
                              {ROLES.map((option) => (
                                <option key={option} value={option}>
                                  {ROLE_LABELS[option]}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="members__role">{ROLE_LABELS[member.role]}</span>
                          )}
                        </td>
                        <td>
                          {(editor || member.userId === self.id) && (
                            <button type="button" className="button button--ghost" onClick={() => remove(member)}>
                              {member.userId === self.id ? 'Leave' : 'Remove'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}

                    {membership.invites.map((invite) => (
                      <tr key={invite.email}>
                        <td>
                          <span className="members__person">
                            <span className="members__no-avatar" aria-hidden="true" />
                            <span className="members__who">
                              <span>{invite.email}</span>
                              <span className="members__email">{waitingInvite(invite)}</span>
                            </span>
                          </span>
                        </td>
                        <td>
                          <span className="members__role">{ROLE_LABELS[invite.role]}</span>
                        </td>
                        <td>
                          {editor && (
                            <button
                              type="button"
                              className="button button--ghost"
                              onClick={() => void attempt(() => cancelInvite(collection.id, invite.email))}
                            >
                              Withdraw
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {editor && (
              <form className="members__add" onSubmit={add}>
                <input
                  type="email"
                  required
                  value={email}
                  placeholder="Email address"
                  aria-label="Email address to invite"
                  onChange={(event) => setEmail(event.target.value)}
                />
                <select value={role} aria-label="Role" onChange={(event) => setNewRole(event.target.value as Role)}>
                  {ROLES.map((option) => (
                    <option key={option} value={option}>
                      {ROLE_LABELS[option]}
                    </option>
                  ))}
                </select>
                <button type="submit" className="button button--primary">
                  Invite
                </button>
              </form>
            )}
          </section>
        )}

        <HistorySection
          days={retention}
          editable={editor}
          onSave={(days) => void attempt(() => saveCollectionRetention(collection.id, days))}
        />

        {notice && <p className="detail__hint">{notice}</p>}
        {error && (
          <p className="members__error" role="alert">
            {error}
          </p>
        )}

        <div className="modal__actions">
          <button type="button" className="button" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
