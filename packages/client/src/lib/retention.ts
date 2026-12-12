import { request } from './collections'

/** How long history is kept: days every change is kept as made, then days a day's changes are kept as one snapshot. */
export interface Retention {
  detailDays: number
  snapshotDays: number
}

export const RETENTION_MOST_DAYS = 3650

/** What a pair of typed day counts would store, or null when the server would refuse them. */
export function parseRetention(detail: string, snapshot: string): Retention | null {
  const days = (typed: string) => (/^\d{1,4}$/.test(typed.trim()) && Number(typed) <= RETENTION_MOST_DAYS ? Number(typed) : null)
  const detailDays = days(detail)
  const snapshotDays = days(snapshot)
  return detailDays === null || snapshotDays === null ? null : { detailDays, snapshotDays }
}

export interface AccountRetention {
  retention: Retention
  /** Whether the account set its own, as opposed to following the app's recommended limits. */
  custom: boolean
  recommended: Retention
}

const ACCOUNT = '/api/account/history'

export async function readAccountRetention(): Promise<AccountRetention> {
  return (await request(ACCOUNT, 'GET')) as AccountRetention
}

export async function saveAccountRetention(retention: Retention): Promise<AccountRetention> {
  return (await request(ACCOUNT, 'PUT', retention)) as AccountRetention
}

export async function resetAccountRetention(): Promise<AccountRetention> {
  return (await request(ACCOUNT, 'DELETE')) as AccountRetention
}

const ofCollection = (id: string) => `/api/collections/${encodeURIComponent(id)}/history`

/** What a collection's editors set, or null while each document follows its creator's default. */
export async function readCollectionRetention(id: string): Promise<Retention | null> {
  return ((await request(ofCollection(id), 'GET')) as { retention: Retention | null }).retention
}

export async function saveCollectionRetention(id: string, retention: Retention): Promise<void> {
  await request(ofCollection(id), 'PUT', retention)
}

export async function resetCollectionRetention(id: string): Promise<void> {
  await request(ofCollection(id), 'DELETE')
}
