import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { onCollectionsChanged } from '../collab/notices'
import { onlineOf, refusalSaid } from '../collab/online'
import {
  canWrite,
  INVITED,
  inviteRoleChange,
  invitedWho,
  removalQuestion,
  roleChange,
  ROLE_LABELS,
  type Collection,
  type Invite,
  type Member,
  type Role,
} from '../lib/collections'
import { shorteningQuestion } from '../lib/retention'
import type { Person } from '@mind-meld/core/lib/types'
import { EditableField, HistoryDaysField } from './EditableField'
import { Avatar } from './ui'

const ROLES = Object.keys(ROLE_LABELS) as Role[]

export const COLLECTION_NAME_MAX = 80

/** The name a collection is renamed to from what was typed, as the server stores it, or null when it would refuse it. */
export function parseCollectionName(typed: string): string | null {
  const name = typed.trim()
  return name !== '' && name.length <= COLLECTION_NAME_MAX ? name : null
}

export function NameSection({ name, editable, onSave }: { name: string; editable: boolean; onSave: (name: string, was: string) => Promise<void> }) {
  return (
    <section className="members__section">
      <h3>Name</h3>
      <EditableField
        what="name"
        label="Collection name"
        value={name}
        editable={editable}
        parse={parseCollectionName}
        invalid={`A collection name is 1 to ${COLLECTION_NAME_MAX} characters.`}
        input={{ maxLength: COLLECTION_NAME_MAX, className: 'field__text' }}
        onSave={onSave}
      />
    </section>
  )
}

/** How many days the collection's documents keep their history; `days` is null until it has loaded. */
export function HistorySection({
  name,
  days,
  editable,
  onSave,
}: {
  name: string
  days: number | null
  editable: boolean
  onSave: (days: number, was: number) => Promise<void>
}) {
  return (
    <section className="members__section">
      <h3>Change history</h3>
      {days !== null && (
        <>
          <p className="detail__hint">
            Every document in this collection keeps its history for this many days.
            {editable && ' Shortening it discards what is older for good.'}
          </p>
          <HistoryDaysField
            value={days}
            editable={editable}
            confirm={(next) => {
              const question = shorteningQuestion(name, days, next)
              return question === null || window.confirm(question)
            }}
            onSave={onSave}
          />
        </>
      )}
    </section>
  )
}

function RoleSelect({ role, label, onChange }: { role: Role; label: string; onChange: (role: Role) => void }) {
  return (
    <select value={role} aria-label={label} onChange={(event) => onChange(event.target.value as Role)}>
      {ROLES.map((option) => (
        <option key={option} value={option}>
          {ROLE_LABELS[option]}
        </option>
      ))}
    </select>
  )
}

/** Who is in the collection and who is invited. An editor changes roles, removes others, and changes and withdraws invites; nobody's own row holds a button. */
export function MembersTable({
  members,
  invites,
  selfId,
  editor,
  onRole,
  onRemove,
  onInviteRole,
  onWithdraw,
}: {
  members: Member[]
  invites: Invite[]
  selfId: string
  editor: boolean
  onRole: (member: Member, role: Role) => void
  onRemove: (member: Member) => void
  onInviteRole: (invite: Invite, role: Role) => void
  onWithdraw: (invite: Invite) => void
}) {
  return (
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
          {members.map((member) => (
            <tr key={member.userId}>
              <td>
                <span className="members__person">
                  <Avatar person={{ ...member, id: member.userId }} size={24} />
                  <span className="members__who">
                    <span>{member.name}</span>
                    {member.email !== undefined && <span className="members__email">{member.email}</span>}
                  </span>
                </span>
              </td>
              <td>
                {editor ? (
                  <RoleSelect role={member.role} label={`Role of ${member.name}`} onChange={(next) => onRole(member, next)} />
                ) : (
                  <span className="members__role">{ROLE_LABELS[member.role]}</span>
                )}
              </td>
              <td>
                {editor && member.userId !== selfId && (
                  <button type="button" className="button button--ghost" onClick={() => onRemove(member)}>
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}

          {invites.map((invite) => (
            <tr key={invite.id}>
              <td>
                <span className="members__person">
                  <span className="members__no-avatar" aria-hidden="true" />
                  <span className="members__who">
                    <span>{invitedWho(invite)}</span>
                    <span className="members__email">Not joined yet</span>
                  </span>
                </span>
              </td>
              <td>
                {editor ? (
                  <RoleSelect role={invite.role} label={`Role offered to ${invitedWho(invite)}`} onChange={(next) => onInviteRole(invite, next)} />
                ) : (
                  <span className="members__role">{ROLE_LABELS[invite.role]}</span>
                )}
              </td>
              <td>
                {editor && (
                  <button type="button" className="button button--ghost" onClick={() => onWithdraw(invite)}>
                    Withdraw
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** The button a member leaves with, apart from the table, for editors and readers alike. */
export function LeaveButton({ disabled, onLeave }: { disabled: boolean; onLeave: () => void }) {
  return (
    <div className="members__leave">
      <button type="button" className="button button--danger" disabled={disabled} onClick={onLeave}>
        Leave collection
      </button>
    </div>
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
  /** Renames the collection from the name `was`; a refusal throws once the collection's name as it stands is shown. */
  onRename: (name: string, was: string) => Promise<void>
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
  const channel = useMemo(() => onlineOf(collection.id), [collection.id])

  const load = useCallback(async () => {
    const [listed, kept] = await Promise.all([shared ? channel.read({ of: 'members' }) : null, channel.read({ of: 'history_days' })])
    setMembership(listed)
    setRetention(kept.days)
  }, [channel, shared])

  const attempt = useCallback(
    async (action: () => Promise<void>) => {
      setError(null)
      setNotice(null)
      try {
        await action()
      } catch (err) {
        setError(refusalSaid(err))
      }
      // Refused or not, what stands now is shown, so a change made next is made against it.
      await load().catch((err: unknown) => setError((shown) => shown ?? refusalSaid(err)))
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
      if (event.key === 'Escape' && !event.defaultPrevented) onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const add = (event: FormEvent) => {
    event.preventDefault()
    void attempt(async () => {
      await channel.change([{ op: 'invite', email, role }])
      setEmail('')
      setNotice(INVITED)
    })
  }

  const me = membership?.members.find((member) => member.userId === self.id)

  const remove = (member: Member) => {
    const leaving = member.userId === self.id
    const { question, deletes } = removalQuestion(collection, membership?.members ?? [], member, self.id, documents)
    if (!window.confirm(question)) return
    // The question asked was accepted, so where it said the collection goes, that is accepted with it.
    void attempt(async () => {
      const [done] = await channel.change([{ op: 'remove_member', member: member.userId }], { confirm: deletes })
      if (leaving) onLeft(done?.op === 'remove_member' && done.deleted === true)
    })
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`Settings for ${collection.name}`}>
      <div className="modal__panel">
        <h2>Settings for “{collection.name}”</h2>

        {shared && <NameSection name={collection.name} editable={editor} onSave={onRename} />}

        {shared && (
          <section className="members__section">
            <h3>Members</h3>

            {!membership && !error && <p className="detail__hint">Loading…</p>}

            {membership && (
              <MembersTable
                members={membership.members}
                invites={membership.invites}
                selfId={self.id}
                editor={editor}
                onRole={(member, next) => void attempt(async () => void (await channel.change([roleChange(member, next)])))}
                onRemove={remove}
                onInviteRole={(invite, next) => void attempt(async () => void (await channel.change([inviteRoleChange(invite, next)])))}
                onWithdraw={(invite) => void attempt(async () => void (await channel.change([{ op: 'cancel_invite', invite: invite.id }])))}
              />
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
                <RoleSelect role={role} label="Role" onChange={setNewRole} />
                <button type="submit" className="button button--primary">
                  Invite
                </button>
              </form>
            )}

            <LeaveButton disabled={!me} onLeave={() => me && remove(me)} />
          </section>
        )}

        <HistorySection
          name={collection.name}
          days={retention}
          editable={editor}
          onSave={async (days, was) => {
            // Asked already, where it keeps less than it does, so what that discards is accepted with it.
            try {
              await channel.change([{ op: 'keep_history', days, was }], { confirm: true })
            } catch (err) {
              await channel.read({ of: 'history_days' }).then((kept) => setRetention(kept.days), () => {})
              throw new Error(refusalSaid(err))
            }
            setRetention(days)
          }}
        />

        {notice && <p className="detail__hint">{notice}</p>}
        {error && (
          <p className="members__error" role="alert">
            {error}
          </p>
        )}

        <div className="modal__actions">
          <button type="button" className="button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
