import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { accountOf, writerName } from '@mind-meld/document/lib/writers'
import type { Member } from './collections'
import { request } from './collections'

/**
 * Naming the writers a document records, as the app shows them: a conflict's
 * candidates. Today's names come from the collection's members, and for any
 * other account its history and conflicts name, from the server. What was learned is kept on
 * the device, so offline a writer reads as last known.
 */

const KEPT = 'mind-meld:writer-names'

/** What this device last learned each account is called, by account id: null for an account that is gone. */
export type Learned = Record<string, string | null>

/** What the server answers for the accounts a document's history and conflicts name. `unnamed` says nobody could look them up. */
export interface WritersAnswer {
  accounts: string[]
  people: Record<string, string>
  unnamed?: boolean
}

export function readLearned(storage: Pick<Storage, 'getItem'> = localStorage): Learned {
  try {
    const kept = JSON.parse(storage.getItem(KEPT) ?? '{}') as unknown
    if (typeof kept !== 'object' || kept === null || Array.isArray(kept)) return {}
    return Object.fromEntries(Object.entries(kept).filter(([, name]) => name === null || typeof name === 'string')) as Learned
  } catch {
    return {}
  }
}

export function keepLearned(learned: Learned, storage: Pick<Storage, 'setItem'> = localStorage): void {
  try {
    storage.setItem(KEPT, JSON.stringify(learned))
  } catch {
    // A device that cannot keep it names writers while online only.
  }
}

/** What `learned` becomes with the members of a collection and an answer of the server. An answer that could look nobody up teaches nothing. */
export function learn(learned: Learned, members: readonly Pick<Member, 'userId' | 'name'>[], answer?: WritersAnswer): Learned {
  const next = { ...learned }
  for (const member of members) next[member.userId] = member.name
  if (answer && !answer.unnamed) for (const account of answer.accounts) next[account] = Object.hasOwn(answer.people, account) ? answer.people[account]! : null
  return next
}

/** What to call a writer from what this device has learned. An account it has learned nothing of reads as unknown, never as gone. */
export function nameWriter(writer: string, learned: Learned): string {
  const account = accountOf(writer)
  if (account === null || !Object.hasOwn(learned, account)) return writerName(writer, {}, false)
  const name = learned[account] ?? null
  return writerName(writer, name === null ? {} : { [account]: name })
}

/** What the views of a document call each writer it records. */
export const WriterNames = createContext<(writer: string) => string>((writer) => nameWriter(writer, {}))

export const useWriterName = () => useContext(WriterNames)

/**
 * Name the writers of a room: every account among `writers` the members
 * cannot name is asked of the server once, after `members` has been asked
 * for. `members` is null until then.
 */
export function useWriterNames(room: string, members: readonly Member[] | null, writers: readonly string[]): (writer: string) => string {
  const [answered, setAnswered] = useState<{ room: string; answer: WritersAnswer } | null>(null)
  const asked = useRef<string | null>(null)
  const answer = answered?.room === room ? answered.answer : undefined
  const missing = members === null ? [] : writers.map(accountOf).filter((account) => account !== null && !members.some((member) => member.userId === account) && !answer?.accounts.includes(account))
  // Asked again only for a room not asked yet, or when a writer it did not answer for turns up.
  const ask = missing.length > 0 ? `${room}|${[...new Set(missing)].sort().join(',')}` : null
  useEffect(() => {
    if (ask === null || ask === asked.current) return
    asked.current = ask
    // An answer that comes back for another room is kept under that room, and read only there.
    request(`/api/rooms/${encodeURIComponent(room)}/writers`, 'GET').then(
      (payload) => setAnswered({ room, answer: payload as WritersAnswer }),
      () => {},
    )
  }, [room, ask])

  const learned = useMemo(() => {
    const next = learn(readLearned(), members ?? [], answer)
    keepLearned(next)
    return next
  }, [members, answer])
  return useMemo(() => (writer: string) => nameWriter(writer, learned), [learned])
}
