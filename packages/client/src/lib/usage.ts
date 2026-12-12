import { request } from './collections'

/** What one collection stores of what it may, as the server counts it. */
export interface CollectionUsage {
  id: string
  name: string
  used: number
  limit: number
}

/** Every collection the account is in, Private first and the rest in the order of its panel. */
export interface Usage {
  collections: CollectionUsage[]
}

export async function readUsage(): Promise<Usage> {
  return (await request('/api/usage', 'GET')) as Usage
}

const KB = 1024
const MB = 1024 * KB

/**
 * A stored size in KB or MB. Rounded up below a megabyte, so a document
 * holding anything never reads as nothing, and down above it, so a size reads
 * as the limit only once it has reached it.
 */
export function formatBytes(bytes: number, locale?: string): string {
  const kilobytes = Math.ceil(bytes / KB)
  if (kilobytes < 1024) return `${new Intl.NumberFormat(locale).format(kilobytes)} KB`
  // At least 1 for the few bytes short of a megabyte that round up past 1023 KB.
  const megabytes = Math.max(1, bytes / MB)
  const shown = megabytes < 10 ? Math.floor(megabytes * 10) / 10 : Math.floor(megabytes)
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(shown)} MB`
}
