import type { Download } from './history-walk'
import type { Seen } from '../lib/seen'

/**
 * Downloading a document's history a page at a time, as the Worker answers
 * `/api/rooms/<room>/history/steps` and `/history/bytes`.
 *
 * The first page carries a mark of the history as it then stood, and each
 * later page is asked for with the mark the one before it gave. The room
 * answers 409 when anything already downloaded may no longer be what history
 * holds, and the download starts again from the first page. It ends on an
 * empty page asked for after every byte has arrived, so what it gives is the
 * history up to the head it began at, as it stood at that last page.
 */

/** A page as the Worker answers it. A step without `update` is fetched on its own. */
interface Page {
  mark: { generation: number; oldest: number }
  oldestBytes?: number
  total?: number
  steps: { version: number; from: number; to: number; by: string[]; structure: boolean; seen?: Seen; conflicts?: number; bytes: number; update?: string }[]
  names: Record<string, string>
  unnamed?: true
}

/** How many times a download begins before it gives up on a history that keeps changing under it. */
export const DOWNLOAD_TRIES = 3

export const KEPT_CHANGING = 'The history kept changing while it was opened. Try again.'

class Changed extends Error {}

/**
 * The whole history of `room`, through `get`, which fetches a path of the
 * app's origin. `progress` is told how far the download has got, from 0 to 1.
 */
export async function downloadHistory(room: string, get: (path: string) => Promise<Response>, progress: (fraction: number) => void = () => {}): Promise<Download> {
  for (let tries = 1; ; tries++) {
    try {
      return await downloadOnce(`/api/rooms/${encodeURIComponent(room)}/history`, get, progress)
    } catch (err) {
      if (!(err instanceof Changed)) throw err
      if (tries >= DOWNLOAD_TRIES) throw new Error(KEPT_CHANGING)
    }
  }
}

async function downloadOnce(path: string, get: (path: string) => Promise<Response>, progress: (fraction: number) => void): Promise<Download> {
  const first = await pageOf(get, `${path}/steps`)
  const download: Download = { oldest: first.mark.oldest, base: new Uint8Array(), steps: [], names: {} }
  const total = Math.max(1, first.total ?? 1)
  let got = 0
  progress(0)
  if (first.oldestBytes) {
    download.base = await bytesOf(get, `${path}/bytes?of=oldest&generation=${first.mark.generation}`, first.oldestBytes)
    got += first.oldestBytes
    progress(Math.min(1, got / total))
  }
  for (let page = first; ; ) {
    Object.assign(download.names, page.names)
    if (page.unnamed) download.unnamed = true
    if (page.steps.length === 0 && page !== first) break
    for (const { update, bytes, ...step } of page.steps) {
      const changes = update === undefined ? await bytesOf(get, `${path}/bytes?of=${step.version}&generation=${page.mark.generation}`, bytes) : fromBase64(update)
      download.steps.push({ ...step, update: changes })
      got += bytes
    }
    progress(Math.min(1, got / total))
    const after = download.steps[download.steps.length - 1]?.version ?? download.oldest
    page = await pageOf(get, `${path}/steps?after=${after}&mark=${encodeURIComponent(JSON.stringify(page.mark))}`)
  }
  progress(1)
  return download
}

async function pageOf(get: (path: string) => Promise<Response>, path: string): Promise<Page> {
  const response = await get(path)
  if (response.status === 409) throw new Changed()
  const payload = (await response.json().catch(() => ({}))) as Page & { error?: string }
  if (!response.ok) throw new Error(payload.error ?? 'The history could not be opened.')
  return payload
}

/** Bytes sent apart, read into one array of the size the page gave: any other size is a history that changed since. */
async function bytesOf(get: (path: string) => Promise<Response>, path: string, size: number): Promise<Uint8Array> {
  const response = await get(path)
  if (response.status === 409) throw new Changed()
  if (!response.ok || !response.body) {
    const payload = (await response.json().catch(() => ({}))) as { error?: string }
    throw new Error(payload.error ?? 'The history could not be opened.')
  }
  const bytes = new Uint8Array(size)
  let at = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (at + value.byteLength > size) throw new Changed()
      bytes.set(value, at)
      at += value.byteLength
    }
  } catch {
    // A part removed while it was being sent ends the body early.
    await reader.cancel().catch(() => {})
    throw new Changed()
  }
  if (at !== size) throw new Changed()
  return bytes
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}
