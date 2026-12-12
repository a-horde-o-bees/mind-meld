import { request } from './collections'

export const RETENTION_MOST_DAYS = 3650

/** The days of history a typed number would keep, or null when the server would refuse it. */
export function parseRetention(typed: string): number | null {
  return /^\d{1,4}$/.test(typed.trim()) && Number(typed) <= RETENTION_MOST_DAYS ? Number(typed) : null
}

export interface AccountRetention {
  days: number
  /** Whether the account set its own, as opposed to following the app's recommended number. */
  custom: boolean
  recommended: number
}

const ACCOUNT = '/api/account/history'

export async function readAccountRetention(): Promise<AccountRetention> {
  return (await request(ACCOUNT, 'GET')) as AccountRetention
}

export async function saveAccountRetention(days: number): Promise<AccountRetention> {
  return (await request(ACCOUNT, 'PUT', { days })) as AccountRetention
}

export async function resetAccountRetention(): Promise<AccountRetention> {
  return (await request(ACCOUNT, 'DELETE')) as AccountRetention
}

const ofCollection = (id: string) => `/api/collections/${encodeURIComponent(id)}/history`

/** The days of history a collection's editors set, or null while each document follows its creator's default. */
export async function readCollectionRetention(id: string): Promise<number | null> {
  return ((await request(ofCollection(id), 'GET')) as { days: number | null }).days
}

export async function saveCollectionRetention(id: string, days: number): Promise<void> {
  await request(ofCollection(id), 'PUT', { days })
}

export async function resetCollectionRetention(id: string): Promise<void> {
  await request(ofCollection(id), 'DELETE')
}
