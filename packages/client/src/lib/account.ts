import { authClient } from './auth-client'
import { request } from './collections'

/** An agent app this account approved, as the server lists it. */
export interface AgentApp {
  clientId: string
  name: string | null
  uri: string | null
  approvedAt: string | number | null
}

export async function listAgentApps(): Promise<AgentApp[]> {
  return ((await request('/api/account/agents', 'GET')) as { apps: AgentApp[] }).apps
}

export async function revokeAgentApp(clientId: string): Promise<void> {
  await request('/api/account/agents', 'DELETE', { clientId })
}

/** `email` is the address the person typed to confirm; the server checks it against the account. */
export async function deleteAccount(email: string): Promise<void> {
  await request('/api/account', 'DELETE', { email })
}

export const NAME_MAX = 80
export const NAME_RULE = `A name is 1 to ${NAME_MAX} characters.`
export const PASSWORD_MIN = 8

/** A display name as the server will store it, or null when it would refuse it. */
export function cleanName(name: string): string | null {
  const clean = name.replace(/\s+/g, ' ').trim()
  return clean !== '' && clean.length <= NAME_MAX ? clean : null
}

/** Whether a signed-in account has yet to choose a name, which it does before anything else in the app. */
export function needsName(user: { name?: string | null }): boolean {
  return !user.name?.trim()
}

function settled<T>(result: { data: T; error: { message?: string } | null }): T {
  if (result.error) throw new Error(result.error.message || 'That did not work.')
  return result.data
}

export async function renameAccount(name: string): Promise<void> {
  settled(await authClient.updateUser({ name }))
}

/** Every other session ends with the old password, so a device someone else holds is logged out. */
export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  settled(await authClient.changePassword({ currentPassword, newPassword, revokeOtherSessions: true }))
}

/** Whether the account signs in with a password, as opposed to only through Google. */
export async function hasPassword(): Promise<boolean> {
  const accounts = settled(await authClient.listAccounts()) ?? []
  return accounts.some((account) => account.providerId === 'credential')
}

function hostOf(address: string | null): string | null {
  try {
    const url = address ? new URL(address) : null
    return url && /^https?:$/.test(url.protocol) ? url.host : null
  } catch {
    return null
  }
}

/**
 * The site that stands behind an app, to show beside the name it gave itself.
 * An app that identifies itself by an address it owns is shown by that
 * address, which it cannot make up the way it can a name or a homepage.
 */
export function siteOf(app: Pick<AgentApp, 'clientId' | 'uri'>): string | null {
  return hostOf(app.clientId) ?? hostOf(app.uri)
}

const LOCAL_PREFIX = 'mind-meld:'

/**
 * Remove every copy of the account's documents and settings kept on this
 * device. Best effort: a browser that cannot list its databases keeps them
 * until its site data is cleared.
 */
export async function forgetThisDevice(
  storage: Pick<Storage, 'length' | 'key' | 'removeItem'> = localStorage,
  databases: Pick<IDBFactory, 'databases' | 'deleteDatabase'> = indexedDB,
): Promise<void> {
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
  for (const key of keys) if (key?.startsWith(LOCAL_PREFIX)) storage.removeItem(key)
  try {
    for (const { name } of await databases.databases()) {
      if (name?.startsWith(LOCAL_PREFIX)) databases.deleteDatabase(name)
    }
  } catch {
    // Listing databases is not available everywhere.
  }
}
