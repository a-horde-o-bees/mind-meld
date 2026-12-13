import { request } from './collections'

export const RETENTION_MOST_DAYS = 3650

/** The days of history a typed number would keep, or null when the server would refuse it. */
export function parseRetention(typed: string): number | null {
  return /^\d{1,4}$/.test(typed.trim()) && Number(typed) <= RETENTION_MOST_DAYS ? Number(typed) : null
}

export const RETENTION_REFUSED = `History is kept for a whole number of days, from 0 to ${RETENTION_MOST_DAYS}.`

const daysOf = (days: number) => `${days} ${days === 1 ? 'day' : 'days'}`

/** The question asked before a collection keeps less history than it does, or null when the new number keeps as much or more. */
export function shorteningQuestion(collection: string, stored: number, next: number): string | null {
  if (next >= stored) return null
  return (
    `Keep history for ${daysOf(next)} instead of ${daysOf(stored)}? ` +
    `History older than ${daysOf(next)} is discarded for good, for “${collection}” and every document in it. It cannot be brought back.`
  )
}

/** The account's default: how many days of history a collection it creates starts with. */
export interface AccountRetention {
  days: number
}

const ACCOUNT = '/api/account/history'

export async function readAccountRetention(): Promise<AccountRetention> {
  return (await request(ACCOUNT, 'GET')) as AccountRetention
}

export async function saveAccountRetention(days: number): Promise<AccountRetention> {
  return (await request(ACCOUNT, 'PUT', { days })) as AccountRetention
}
