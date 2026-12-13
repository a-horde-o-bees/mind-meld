// Stores to measure: a document built up over a year of days through the storage layer a room saves with, and
// what that leaves in the room's storage, kept as a file so every measurement of it starts from the same bytes.
import fs from 'node:fs'
import path from 'node:path'
import v8 from 'node:v8'
import * as Y from 'yjs'
import * as records from '@mind-meld/document/collab/records'
import { readMarkdown, writeMarkdown } from '@mind-meld/document/collab/markdown'
import { sizeOf } from '@mind-meld/document/collab/fullness'
import { slim } from '@mind-meld/document/collab/slim'
import { keyBetween } from '@mind-meld/document/lib/fractional'
import { History, type HistoryStorage } from '../src/history'
import { SavedDocument } from '../src/saved-document'
import { memoryStorage } from '../test/history-storage'

export const MB = 1024 * 1024
export const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
/** Every store's year ends at this midnight (UTC), so a store built twice is the same bytes. */
const END_DAY = Date.UTC(2026, 11, 12)

export const SHAPES = ['records', 'churned', 'text'] as const
export type Shape = (typeof SHAPES)[number]

export interface StoreInfo {
  shape: Shape
  /** The size asked for, as it names the store. */
  size: string
  targetMB: number
  seed: number
  days: number
  units: number
  encodedBytes: number
  roomEqualsAuthor: boolean
  structs: { clients: number; items: number; deletedItems: number; gcStructs: number }
  historyBytes: number
  countedBytes: number
  entries: number
  dayRecords: number
  snapshotChunks: number
  updatesApplied: number
  /** When the year ends: a room over the store wakes a minute after. */
  now: number
  buildSeconds: number
  /** Records alive at the end; pages, for text. */
  records: number
  [stat: string]: unknown
}

export interface Store {
  data: Map<string, unknown>
  info: StoreInfo
  /** The document as the room holds it at the end, encoded whole: what a copy that opens it starts from. */
  encoded: Uint8Array
}

// ---------- deterministic randomness ----------
export function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
    chance: (p: number) => next() < p,
  }
}
type Rng = ReturnType<typeof rng>

const WORDS = 'the of and to in is that for it as was with be by on not he this are or his from at which but have an had they you were their one all we can her has there been if more when will would who so no out up into than them only its time new some could these two may then do first any my now such like our over man me even most made after also did many before must through back years where much your way well down should because each just those people how too little state good very make world still own see men work long get here between both life being under never day same another know while last might us great old year off come since against go came right used take three'.split(' ')

function words(r: Rng, lo: number, hi: number): string {
  const n = r.int(lo, hi)
  const out: string[] = []
  for (let i = 0; i < n; i++) out.push(r.pick(WORDS))
  return out.join(' ')
}

/** An id shaped like the app's: twelve characters of base 36. */
function idOf(r: Rng): string {
  let s = ''
  for (let i = 0; i < 12; i++) s += Math.floor(r.next() * 36).toString(36)
  return s
}

// ---------- the document layer's record writes, without their reads ----------
// records.addRecord, setValue and deleteRecord each read every record of the table first, which makes building tens of
// thousands of records quadratic. These write the same Yjs structure without the reads; `checkFastWrites` compares the
// two byte for byte before every build, so a change to the document layer's writes stops the build instead of
// building a store the app would not make.
function fastAddRecord(doc: Y.Doc, table: string, id: string, order: string, values: Record<string, unknown>): void {
  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    entry.set('$order', order)
    entry.set('$parent', '$table')
    entry.set('$field', table)
    for (const [fieldId, value] of Object.entries(values)) if (value !== null) entry.set(fieldId, value)
    doc.getMap('records').set(id, entry)
  })
}
function fastSetValue(doc: Y.Doc, recordId: string, fieldId: string, value: unknown): void {
  const entry = doc.getMap('records').get(recordId) as Y.Map<unknown>
  doc.transact(() => {
    if (value === null) entry.delete(fieldId)
    else entry.set(fieldId, value)
  })
}
/** Only for a record with no links, outcomes, counts, conflicts, belongings or rich text, as the record shapes make. */
function fastDeleteRecord(doc: Y.Doc, id: string): void {
  doc.transact(() => {
    doc.getMap('records').delete(id)
  })
}

/** A paragraph as the editor stores one: an element named for the node, holding one text. */
function newParagraph(fragment: Y.XmlFragment, kind: 'paragraph' | 'heading'): Y.XmlText {
  const element = new Y.XmlElement(kind)
  if (kind === 'heading') element.setAttribute('level', 2 as never)
  const text = new Y.XmlText()
  element.insert(0, [text])
  fragment.insert(fragment.length, [element])
  return text
}

/** Throws unless the writes above make byte-identical documents to the document layer's own, and a typed paragraph reads as the one the editor's writer makes. */
export function checkFastWrites(): void {
  const base = () => {
    const doc = new Y.Doc()
    doc.clientID = 42
    records.addTable(doc, 'Tasks', 'tasks')
    const name = records.addField(doc, { name: 'Name', kind: 'text', parent: 'tasks', id: 'fieldname001' }).id
    const notes = records.addField(doc, { name: 'Notes', kind: 'text', parent: 'tasks', id: 'fieldnotes01' }).id
    return { doc, name, notes }
  }
  const same = (a: Y.Doc, b: Y.Doc) => Buffer.compare(Y.encodeStateAsUpdate(a), Y.encodeStateAsUpdate(b)) === 0
  const fail = (what: string) => {
    throw new Error(`The store builder's fast ${what} no longer writes what the document layer does (packages/document/src/collab/records.ts): bring packages/worker/measure/stores.ts up to it.`)
  }
  const real = base()
  const fast = base()
  const r = rng(3)
  const ids: string[] = []
  let order: string | null = null
  for (let i = 0; i < 60; i++) {
    const id = idOf(r)
    ids.push(id)
    const values = { [real.name]: words(r, 2, 5), ...(i % 2 ? { [real.notes]: words(r, 3, 9) } : {}) }
    const made = records.addRecord(real.doc, { parent: records.inTable('tasks'), values, id })
    order = keyBetween(order, null)
    if (made.order !== order) fail('order keys')
    fastAddRecord(fast.doc, 'tasks', id, order, values)
  }
  if (!same(real.doc, fast.doc)) fail('addRecord')
  for (let i = 0; i < 40; i++) {
    const id = r.pick(ids)
    const value = i % 5 === 0 ? null : words(r, 2, 5)
    records.setValue(real.doc, id, real.notes, value)
    fastSetValue(fast.doc, id, fast.notes, value)
  }
  if (!same(real.doc, fast.doc)) fail('setValue')
  for (const id of ids.slice(0, 20)) {
    records.deleteRecord(real.doc, id)
    fastDeleteRecord(fast.doc, id)
  }
  if (!same(real.doc, fast.doc)) fail('deleteRecord')

  const typed = new Y.Doc().getXmlFragment('rt|f|r')
  for (const line of ['one two three four', 'five six seven']) {
    const text = newParagraph(typed, 'paragraph')
    for (const word of line.split(' ')) text.insert(text.length, text.length === 0 ? word : ` ${word}`)
  }
  const written = new Y.Doc().getXmlFragment('rt|f|r')
  writeMarkdown(written, 'one two three four\n\nfive six seven')
  if (typed.toString() !== written.toString() || readMarkdown(typed) !== 'one two three four\n\nfive six seven') fail('paragraphs')
}

// ---------- a year of changes ----------
interface Sim {
  author: Y.Doc
  /** Make the changes of day `d`, each one transaction on the author; `flush` hands what it emitted to the room. */
  day(d: number, flush: (who: string) => Promise<void>): Promise<void>
  stats(): { records: number } & Record<string, unknown>
}

const OWNERS = ['Ana', 'Ben', 'Chidi', 'Dara', 'Elif', 'Farid', 'Goran', 'Hana']
const WRITERS = ['ana', 'ben']

/** Whole units for each day so that they add up to `total`. */
function perDay(total: number, days: number): number[] {
  const out: number[] = []
  let given = 0
  for (let d = 0; d < days; d++) {
    const upTo = Math.round(((d + 1) * total) / days)
    out.push(upTo - given)
    given = upTo
  }
  return out
}

/** A browser tab opens its document as a new Y.Doc, so each session writes under a new number. */
function newSession(author: Y.Doc, r: Rng): void {
  author.clientID = r.int(1, 0xffffffff)
}

function recordSim(units: number, days: number, seed: number, churn: boolean): Sim {
  // Order keys grow by a character every six records appended to one table, so tables are kept to a few hundred.
  const perTable = 300
  const r = rng(seed)
  const author = new Y.Doc()
  author.clientID = 1
  interface Table { id: string; f: Record<'name' | 'status' | 'done' | 'due' | 'estimate' | 'owner' | 'notes', string>; choices: string[]; order: string | null; count: number }
  const tables: Table[] = []
  const newTable = (): Table => {
    const id = idOf(r)
    records.addTable(author, `Tasks ${tables.length + 1}`, id)
    const field = (name: string, kind: records.FieldKind) => records.addField(author, { name, kind, parent: id, id: idOf(r) }).id
    const f = { name: field('Name', 'text'), status: field('Status', 'choice'), done: field('Done', 'checkbox'), due: field('Due', 'date'), estimate: field('Estimate', 'number'), owner: field('Owner', 'text'), notes: field('Notes', 'text') }
    const choices = ['Todo', 'Doing', 'Blocked', 'Done'].map((name) => records.addChoice(author, f.status, name, idOf(r)).id)
    const table = { id, f, choices, order: null, count: 0 }
    tables.push(table)
    return table
  }
  let table = newTable()
  const adds = perDay(units, days)
  const live: [string, Table][] = []
  const hot: [string, Table][] = []
  let created = 0, edits = 0, deleted = 0
  const date = () => `2026-${String(r.int(1, 12)).padStart(2, '0')}-${String(r.int(1, 28)).padStart(2, '0')}`
  const add = () => {
    if (table.count >= perTable) table = newTable()
    const { f } = table
    const id = idOf(r)
    table.order = keyBetween(table.order, null)
    table.count++
    const values: Record<string, unknown> = { [f.name]: words(r, 2, 5), [f.status]: r.pick(table.choices), [f.due]: date(), [f.owner]: r.pick(OWNERS) }
    if (r.chance(0.4)) values[f.done] = true
    if (r.chance(0.7)) values[f.estimate] = r.int(1, 40)
    if (r.chance(0.5)) values[f.notes] = words(r, 3, 12)
    fastAddRecord(author, table.id, id, table.order, values)
    live.push([id, table])
    if (churn && r.chance(0.4)) hot.push([id, table])
    created++
  }
  const edit = () => {
    if (hot.length === 0) return
    const [id, of] = r.pick(hot)
    const entry = author.getMap('records').get(id) as Y.Map<unknown> | undefined
    if (!entry) return
    const roll = r.next()
    if (roll < 0.5) fastSetValue(author, id, of.f.status, r.pick(of.choices))
    else if (roll < 0.7) fastSetValue(author, id, of.f.done, entry.get(of.f.done) === true ? null : true)
    else if (roll < 0.9) fastSetValue(author, id, of.f.name, words(r, 2, 5))
    else fastSetValue(author, id, of.f.notes, words(r, 3, 12))
    edits++
  }
  const remove = () => {
    if (live.length < 10) return
    const at = r.int(0, live.length - 1)
    const [id] = live[at]!
    live[at] = live[live.length - 1]!
    live.pop()
    fastDeleteRecord(author, id)
    deleted++
  }
  let editDebt = 0, deleteDebt = 0
  return {
    author,
    async day(d, flush) {
      for (let s = 0; s < 2; s++) {
        newSession(author, r)
        const who = WRITERS[s]!
        const n = s === 0 ? Math.ceil(adds[d]! / 2) : Math.floor(adds[d]! / 2)
        for (let i = 0; i < n; i++) {
          add()
          await flush(who)
          if (churn) {
            // 40% of records are edited about ten times each, and 15% of all records are deleted.
            editDebt += 4
            deleteDebt += 0.15
            while (editDebt >= 1) { editDebt--; edit(); await flush(who) }
            while (deleteDebt >= 1) { deleteDebt--; remove(); await flush(who) }
          }
        }
      }
    },
    stats: () => ({ records: live.length, tables: tables.length, recordsCreated: created, edits, recordsDeleted: deleted }),
  }
}

function textSim(units: number, days: number, seed: number): Sim {
  const r = rng(seed)
  const author = new Y.Doc()
  author.clientID = 1
  const table = records.addTable(author, 'Pages', 'pages')
  const title = records.addField(author, { name: 'Title', kind: 'text', parent: table.id })
  const summary = records.addField(author, { name: 'Summary', kind: 'text', parent: table.id })
  const body = records.addField(author, { name: 'Body', kind: 'richtext', parent: table.id })
  const CHUNKS_PER_PAGE = 800
  interface Page { id: string; fragment: Y.XmlFragment; paragraphs: Y.XmlText[]; chunks: number; limit: number }
  const pages: Page[] = []
  const open: (Page | null)[] = [null, null]
  let order: string | null = null
  let chunks = 0
  const newPage = (): Page => {
    const id = idOf(r)
    order = keyBetween(order, null)
    fastAddRecord(author, table.id, id, order, { [title.id]: words(r, 3, 7), [summary.id]: words(r, 30, 60) })
    const page: Page = { id, fragment: records.richText(author, id, body.id), paragraphs: [], chunks: 0, limit: r.int(250, 900) }
    pages.push(page)
    return page
  }
  // Typing at the end, now and then a new paragraph or heading, an insertion or deletion inside, a bold word.
  const type = (page: Page) => {
    const chunk = `${words(r, 4, 10)} `
    const last = page.paragraphs[page.paragraphs.length - 1]
    const roll = r.next()
    author.transact(() => {
      if (!last || (roll < 0.86 && last.length > page.limit)) {
        const heading = r.chance(0.12)
        const text = newParagraph(page.fragment, heading ? 'heading' : 'paragraph')
        text.insert(0, heading ? words(r, 2, 6) : chunk)
        if (!heading) page.paragraphs.push(text)
        page.limit = r.int(250, 900)
      } else if (roll < 0.86) last.insert(last.length, chunk)
      else if (roll < 0.92) {
        const into = r.pick(page.paragraphs)
        into.insert(r.int(0, into.length), chunk)
      } else if (roll < 0.97) {
        const from = r.pick(page.paragraphs)
        if (from.length > 20) {
          const n = r.int(1, 15)
          from.delete(r.int(0, from.length - n), n)
        } else from.insert(from.length, chunk)
      } else {
        last.insert(last.length, chunk.trimEnd(), { strong: {} })
        last.insert(last.length, ' ', { strong: null })
      }
    })
    page.chunks++
    chunks++
  }
  const budget = perDay(units, days)
  return {
    author,
    async day(d, flush) {
      for (let s = 0; s < 2; s++) {
        newSession(author, r)
        const who = WRITERS[s]!
        const n = s === 0 ? Math.ceil(budget[d]! / 2) : Math.floor(budget[d]! / 2)
        if (n === 0) continue
        let page: Page
        if (pages.length > 4 && r.chance(0.15)) page = r.pick(pages)
        else {
          if (!open[s] || open[s]!.chunks >= CHUNKS_PER_PAGE) { open[s] = newPage(); await flush(who) }
          page = open[s]!
        }
        for (let i = 0; i < n; i++) {
          if (page === open[s] && page.chunks >= CHUNKS_PER_PAGE) { page = open[s] = newPage(); await flush(who) }
          type(page)
          await flush(who)
        }
      }
    },
    stats: () => ({ records: pages.length, chunks }),
  }
}

function simOf(shape: Shape, units: number, days: number, seed: number): Sim {
  if (shape === 'records') return recordSim(units, days, seed, false)
  if (shape === 'churned') return recordSim(units, days, seed, true)
  return textSim(units, days, seed)
}

/** Run a sim on its author alone, to learn how many units make the size asked for. */
async function authorOnly(shape: Shape, units: number, days: number, seed: number): Promise<number> {
  const sim = simOf(shape, units, days, seed)
  for (let d = 0; d < days; d++) await sim.day(d, async () => {})
  return Y.encodeStateAsUpdate(sim.author).byteLength
}

/**
 * Wake a room over `store` as `Room.onLoad` does, short of what only a socket or the database needs: load, the size
 * bound, slim, and the history watching the document.
 */
async function wake(store: HistoryStorage, clock: () => number, authorOf: (origin: unknown) => string) {
  const doc = new Y.Doc({ gc: true })
  const history = new History(store)
  const saved = new SavedDocument(store, history, () => 'document_measured', () => {}, () => Promise.resolve())
  const loaded = await saved.load(doc, clock)
  const size = sizeOf(doc)
  if (loaded.exact) size.learn(loaded.bytes)
  else size.loadedFrom(loaded.bytes)
  slim(doc)
  history.watch(doc, authorOf, clock)
  return { doc, history, saved }
}

function structCounts(doc: Y.Doc) {
  let items = 0, deletedItems = 0, gcStructs = 0
  for (const structs of doc.store.clients.values()) {
    for (const struct of structs) {
      if (struct instanceof Y.GC) gcStructs++
      else if ((struct as Y.Item).deleted) deletedItems++
      else items++
    }
  }
  return { clients: doc.store.clients.size, items, deletedItems, gcStructs }
}

/**
 * Build a store of about `targetMB` (MiB, encoded) of one shape, its changes spread over `days` days and saved as a
 * room saves them: through the history and the saved document, a wake every day, a save every ten changes. The
 * room's own gate on size is not in this path, which is how a store past the document's limit is built.
 */
export async function buildStore(shape: Shape, size: string, options: { seed?: number; days?: number } = {}): Promise<Store> {
  checkFastWrites()
  const targetMB = Number(size)
  const seed = options.seed ?? 7
  const days = options.days ?? 365
  const began = Date.now()

  // Sizes are not linear in units, so the exponent is fitted as it goes.
  const want = targetMB * MB
  let u1 = shape === 'text' ? 3000 : 800
  let s1 = await authorOnly(shape, u1, days, seed)
  let units = Math.max(1, Math.round((u1 * want) / s1))
  for (let pass = 0; pass < 8; pass++) {
    const got = await authorOnly(shape, units, days, seed)
    if (Math.abs(got - want) / want < 0.01) break
    const power = Math.max(0.5, Math.min(3, Math.log(got / s1) / Math.log(units / u1)))
    ;[u1, s1] = [units, got]
    units = Math.max(1, Math.round(units * (want / got) ** (1 / power)))
  }

  const start = END_DAY - days * DAY
  const sim = simOf(shape, units, days, seed)
  const store = memoryStorage()
  let now = start
  let queue: Uint8Array[] = []
  sim.author.on('update', (update: Uint8Array) => queue.push(update))
  const r = rng(seed + 1)
  let applied = 0
  for (let d = 0; d < days; d++) {
    now = start + d * DAY + 9 * HOUR
    const room = await wake(store, () => now, (origin) => (typeof origin === 'string' ? origin : 'agent'))
    if (d === 0) {
      // The tables, fields and choices, made before the first day.
      const setup = Y.encodeStateAsUpdate(sim.author)
      room.history.arriving(room.doc, setup)
      Y.applyUpdate(room.doc, setup, 'ana')
      await room.saved.save(room.doc)
    }
    const save = async () => {
      await room.saved.save(room.doc)
      if (room.history.compactDue(now)) await room.saved.thinHistory(now, 365, room.doc)
    }
    await sim.day(d, async (who) => {
      for (const update of queue) {
        now += r.int(2, 12) * 1000
        // As the room takes a message: the history reads an arriving update first, then the document takes it.
        room.history.arriving(room.doc, update)
        Y.applyUpdate(room.doc, update, who)
        if (++applied % 10 === 0) await save()
      }
      queue = []
    })
    await save()
    await room.saved.whenFilled()
    if (now >= start + (d + 1) * DAY) throw new Error(`day ${d} ran past midnight: fewer changes a day, or more days`)
  }

  now = END_DAY + 9 * HOUR
  const room = await wake(store, () => now, () => 'agent')
  await room.saved.whenFilled()
  const encoded = Y.encodeStateAsUpdate(room.doc)
  const keys = [...store.data.keys()]
  const info: StoreInfo = {
    shape, size, targetMB, seed, days, units,
    encodedBytes: encoded.byteLength,
    roomEqualsAuthor: Y.equalSnapshots(Y.snapshot(room.doc), Y.snapshot(sim.author)),
    structs: structCounts(room.doc),
    historyBytes: room.history.bytes,
    countedBytes: room.saved.bytes,
    entries: keys.filter((key) => key.startsWith('history:entry:')).length,
    dayRecords: keys.filter((key) => key.startsWith('history:day:')).length,
    snapshotChunks: keys.filter((key) => /^snapshot:\d+$/.test(key)).length,
    updatesApplied: applied,
    now,
    buildSeconds: Math.round((Date.now() - began) / 1000),
    ...sim.stats(),
  }
  if (!info.roomEqualsAuthor) throw new Error(`the room's document differs from the one that made the changes (${shape}-${size})`)
  return { data: store.data, info, encoded }
}

export function storeName(shape: Shape, size: string): string {
  return `${shape}-${size}`
}

export function writeStore(file: string, store: Store, builder: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(`${file}.part`, v8.serialize({ ...store, builder }))
  fs.renameSync(`${file}.part`, file)
}

/** The store in `file`, if it was built by `builder`: one built by other code may not be what that code would build. */
export function readStore(file: string, builder: string): Store | null {
  if (!fs.existsSync(file)) return null
  const read = v8.deserialize(fs.readFileSync(file)) as Store & { builder: string }
  return read.builder === builder ? { data: read.data, info: read.info, encoded: read.encoded } : null
}

/** The table made first, which every version of the document from its first day holds. */
export function firstTable(doc: Y.Doc): string {
  const tables = [...(doc.getMap('tables') as Y.Map<Y.Map<unknown>>)].sort((a, b) => (String(a[1].get('order')) < String(b[1].get('order')) ? -1 : 1))
  if (tables.length === 0) throw new Error('the document holds no table')
  return tables[0]![0]
}

/** The last version made by half the year back, which a past read and a restore use, and the midnight two days later that a cut in the middle cuts at. */
export function pastPoints(store: Store): { mid: number; middle: number } {
  const half = Math.floor(store.info.days / 2)
  const halfway = store.info.now - half * DAY
  let mid = 0
  for (const [key, value] of store.data) {
    const entry = value as { to?: unknown; version?: unknown }
    if (key.startsWith('history:entry:') && typeof entry.to === 'number' && typeof entry.version === 'number' && entry.to <= halfway) mid = Math.max(mid, entry.version)
  }
  // Read from the history's own rows; a change to how they are stored shows here rather than as a read of nothing.
  if (mid === 0) throw new Error('no history entry of the store ends by half the year back: has the shape of `history:entry:` rows changed?')
  return { mid, middle: Math.floor((store.info.now - (half - 2) * DAY) / DAY) * DAY }
}
