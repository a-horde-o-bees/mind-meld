import * as Y from 'yjs'

/**
 * Which parts of a document someone else just changed, and who it was.
 *
 * Nothing is sent to learn this. A change says which editor wrote it, the
 * server says once, as each person arrives, which editor is whose, and a
 * highlight lasts only as long as changes keep landing on the same spot.
 */

/** How long a highlight takes to fade once changes to its spot stop. */
export const GLOW_MS = 10_000

export interface Author {
  id: string
  name: string
}

export interface Glow {
  /** The record changed, or null when the change is to a field itself. */
  record: string | null
  /** The field changed, or null when the change is to a record as a whole. */
  field: string | null
  /** Null when the change came from an editor nobody has been named for. */
  author: Author | null
  at: number
}

export interface Highlights {
  /** Every live highlight; a new map each time one starts, moves or ends. */
  glows(): ReadonlyMap<string, Glow>
  subscribe(listener: () => void): () => void
  /** While someone else's change is being applied: who made it. Null at any other time. */
  arriving(): { author: Author | null } | null
  hearAuthors(message: string): void
  destroy(): void
}

const AUTHORS_PREFIX = 'authors:'

/** Who the server says is behind each editor, or null when the message is about something else. */
export function readAuthors(message: string): Map<number, Author> | null {
  if (!message.startsWith(AUTHORS_PREFIX)) return null
  const authors = new Map<number, Author>()
  try {
    const listed: unknown = JSON.parse(message.slice(AUTHORS_PREFIX.length))
    if (!Array.isArray(listed)) return authors
    for (const each of listed as { client?: unknown; id?: unknown; name?: unknown }[]) {
      if (typeof each?.client === 'number' && typeof each.id === 'string' && typeof each.name === 'string') {
        authors.set(each.client, { id: each.id, name: each.name })
      }
    }
  } catch {
    // A message this copy cannot read names nobody.
  }
  return authors
}

const RICH_PREFIX = 'rt|'

const spot = (record: string | null, field: string | null) => `${record ?? ''}|${field ?? ''}`

/** The editor whose changes a transaction carried: the one, other than this copy, that wrote something new. */
function writerOf(transaction: Y.Transaction): number | null {
  for (const [client, clock] of transaction.afterState) {
    if (client !== transaction.doc.clientID && clock > (transaction.beforeState.get(client) ?? 0)) return client
  }
  return null
}

/** The spots a transaction changed, as [record, field] pairs. */
function spotsOf(transaction: Y.Transaction): [string | null, string | null][] {
  const doc = transaction.doc
  const names = new Map<Y.AbstractType<any>, string>()
  for (const [name, type] of doc.share) names.set(type, name)

  const spots: [string | null, string | null][] = []
  for (const [type, keys] of transaction.changed as Map<Y.AbstractType<any>, Set<string | null>>) {
    // The entry a change sits in is the type directly under a top-level one.
    let entry: Y.AbstractType<any> | null = null
    let top: Y.AbstractType<any> = type
    while (top.parent) {
      entry = top
      top = top.parent as Y.AbstractType<any>
    }
    const name = names.get(top)
    if (name === undefined) continue
    const entryId = entry?._item?.parentSub ?? null
    // A top-level type this copy has not read yet is untyped until asked for by
    // name, which is why the maps below are fetched and not taken from `top`.

    if (name.startsWith(RICH_PREFIX)) {
      const [, field, record] = name.split('|')
      if (field && record) spots.push([record, field])
    } else if (name === 'records') {
      if (entryId !== null) {
        for (const key of keys) if (key !== null) spots.push([entryId, key.startsWith('$') ? null : key])
      } else {
        for (const key of keys) if (key !== null && doc.getMap(name).has(key)) spots.push([key, null])
      }
    } else if (name === 'fields') {
      if (entryId !== null) spots.push([null, entryId])
      else for (const key of keys) if (key !== null && doc.getMap(name).has(key)) spots.push([null, key])
    } else if (name === 'choices') {
      const choices = entryId !== null ? [entryId] : [...keys]
      for (const id of choices) {
        const choice = id === null ? undefined : doc.getMap(name).get(id)
        const field = choice instanceof Y.Map ? choice.get('field') : undefined
        if (typeof field === 'string') spots.push([null, field])
      }
    } else if (name === 'links' || name === 'outcomes' || name === 'counts') {
      // Each of these keys its entries by field, then record.
      const entries = entryId !== null ? [entryId] : [...keys]
      for (const key of entries) {
        const [field, record] = (key ?? '').split('|')
        if (field && record) spots.push([record, field])
      }
    }
  }
  return spots
}

export function createHighlights(
  doc: Y.Doc,
  /** Whether a change with this origin came from another copy while this one was already up to date. */
  isLive: (origin: unknown) => boolean,
  now: () => number = Date.now,
): Highlights {
  const authors = new Map<number, Author>()
  const listeners = new Set<() => void>()
  let glows: ReadonlyMap<string, Glow> = new Map()
  let arriving: { author: Author | null } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const publish = (next: Map<string, Glow>) => {
    glows = next
    if (timer !== null) clearTimeout(timer)
    timer = null
    if (next.size > 0) {
      const first = Math.min(...[...next.values()].map((glow) => glow.at))
      timer = setTimeout(expire, Math.max(0, first + GLOW_MS - now()))
    }
    for (const listener of [...listeners]) listener()
  }

  const expire = () => {
    const cutoff = now() - GLOW_MS
    publish(new Map([...glows].filter(([, glow]) => glow.at > cutoff)))
  }

  // Set before the document's observers run, so an editor redrawing for this
  // change can ask who made it.
  const onBefore = (transaction: Y.Transaction) => {
    if (!isLive(transaction.origin)) return
    const writer = writerOf(transaction)
    if (writer !== null) arriving = { author: authors.get(writer) ?? null }
  }

  const onAfter = (transaction: Y.Transaction) => {
    const current = arriving
    arriving = null
    if (!current) return
    const spots = spotsOf(transaction)
    if (spots.length === 0) return
    const next = new Map(glows)
    const at = now()
    for (const [record, field] of spots) next.set(spot(record, field), { record, field, author: current.author, at })
    publish(next)
  }

  doc.on('beforeObserverCalls', onBefore)
  doc.on('afterTransaction', onAfter)

  return {
    glows: () => glows,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    arriving: () => arriving,
    hearAuthors(message) {
      const heard = readAuthors(message)
      if (heard) for (const [client, author] of heard) authors.set(client, author)
    },
    destroy() {
      if (timer !== null) clearTimeout(timer)
      timer = null
      listeners.clear()
      doc.off('beforeObserverCalls', onBefore)
      doc.off('afterTransaction', onAfter)
    },
  }
}

export interface Shown {
  /** The row lit as a whole, by record. */
  rows: Map<string, Glow>
  /** The cells lit, by `record:field`. */
  cells: Map<string, Glow>
  /** The column headings lit, by field. */
  headings: Map<string, Glow>
}

/**
 * Where each highlight shows in one table: on the cell changed, or on the
 * nearest thing around it that the table is showing. A change to a hidden
 * field lights its row; a change inside a list that is folded shut lights the
 * list's cell; a change the table shows through something opened beneath the
 * row is left to whatever is open.
 */
export function showIn(
  glows: ReadonlyMap<string, Glow>,
  table: {
    parent: { record: string; field: string } | null
    parentOf: (record: string) => { record: string; field: string } | null
    showsField: (field: string) => boolean
    isOpen: (record: string, field: string) => boolean
  },
): Shown {
  const shown: Shown = { rows: new Map(), cells: new Map(), headings: new Map() }
  const keep = (into: Map<string, Glow>, key: string, glow: Glow) => {
    const there = into.get(key)
    if (!there || there.at < glow.at) into.set(key, glow)
  }

  for (const glow of glows.values()) {
    if (glow.record === null) {
      if (glow.field !== null && table.showsField(glow.field)) keep(shown.headings, glow.field, glow)
      continue
    }
    // Climb from the record changed to the one of its ancestors in this table.
    let record = glow.record
    let field = glow.field
    let found = false
    for (let depth = 0; depth < 64; depth += 1) {
      const parent = table.parentOf(record)
      if (parent?.record === table.parent?.record && parent?.field === table.parent?.field) {
        found = true
        break
      }
      if (!parent) break
      record = parent.record
      field = parent.field
    }
    if (!found) continue
    if (field === null || !table.showsField(field)) keep(shown.rows, record, glow)
    else if (!table.isOpen(record, field)) keep(shown.cells, `${record}:${field}`, glow)
  }
  return shown
}

const HUES = [210, 280, 330, 20, 150, 180, 250, 45]

/** The colour a person's changes show in: the same for the same person everywhere. */
export function hueOf(author: Author | null): number {
  if (!author) return 0
  let hash = 0
  for (let index = 0; index < author.id.length; index += 1) hash = (hash * 31 + author.id.charCodeAt(index)) >>> 0
  return HUES[hash % HUES.length]!
}
