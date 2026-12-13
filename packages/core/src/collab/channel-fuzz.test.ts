import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import type { Consequence } from './consequences'
import { CHANGE_TOO_LARGE, DOCUMENT_BACKSTOP, DOCUMENT_FULL, DOCUMENT_LIMIT, removesOnly } from './fullness'
import { applyChanges, isRemoval, makeAll, NeedsAccepting, NoRoom, OperationError, readRecords, readStructure, whatIf, type ChangeContext, type Created, type Past, type WhatIf } from './operations'
import { addPlaceConflict, listPlaceConflicts } from './place-conflicts'
import { addConflict, listConflicts } from './records'
import { listBlocks } from './blocks'
import { liftBlock, originOf } from './saved-blocks'
import { isText } from './restore'
import { attempt } from './rollback'
import { TEMPLATES } from './templates'

/*
 * Random lists of every kind of change the channel takes, each made by the
 * channel and by the way it made them while it rehearsed each list on a copy
 * of the document (`oracle` below, as it stood), compared answer for answer.
 */

// What the copy-based channel did, kept here to compare against.
const oracle = {
  rehearse(doc: Y.Doc, changes: unknown[], context: ChangeContext, measured = false) {
    const removing = changes.every(isRemoval)
    if (!removing && context.collectionFull !== undefined) throw new NoRoom(context.collectionFull)
    const draft = new Y.Doc()
    const consequences: Consequence[] = []
    try {
      const whole = Y.encodeStateAsUpdate(doc)
      if (!removing && whole.byteLength >= DOCUMENT_LIMIT) throw new NoRoom(DOCUMENT_FULL)
      Y.applyUpdate(draft, whole)
      let added = 0
      let items = false
      draft.on('update', (update: Uint8Array) => {
        added += update.byteLength
        items ||= !removesOnly(update)
      })
      const before = measured ? contentsOf(draft) : ''
      const created = draft.transact(() => makeAll(draft, changes, context, consequences))
      if (!removing && whole.byteLength + added > DOCUMENT_LIMIT) throw new NoRoom(CHANGE_TOO_LARGE)
      if (items && context.collectionFull !== undefined) throw new NoRoom(context.collectionFull)
      if (items && whole.byteLength >= DOCUMENT_BACKSTOP) throw new NoRoom(DOCUMENT_FULL)
      return { created, consequences, unchanged: measured ? contentsOf(draft) === before : undefined }
    } finally {
      draft.destroy()
    }
  },
  listOf(changes: unknown): unknown[] {
    if (!Array.isArray(changes) || changes.length === 0) throw new OperationError('give at least one change')
    if (changes.length > 500) throw new OperationError('at most 500 changes at a time')
    return changes
  },
  applyChanges(doc: Y.Doc, changes: unknown, context: ChangeContext, confirm: boolean, real: () => void): Created[] {
    const list = oracle.listOf(changes)
    const { consequences } = oracle.rehearse(doc, list, context)
    if (consequences.length > 0 && !confirm) throw new NeedsAccepting(consequences)
    real()
    return doc.transact(() => makeAll(doc, list, context))
  },
  whatIf(doc: Y.Doc, changes: unknown, context: ChangeContext): WhatIf {
    try {
      const { created, consequences, unchanged } = oracle.rehearse(doc, oracle.listOf(changes), context, true)
      if (consequences.length > 0) {
        const held = new NeedsAccepting(consequences)
        return { would: 'need_accepting', message: held.message, reason: held.reason, consequences }
      }
      return unchanged ? { would: 'change_nothing' } : { would: 'go_through', created }
    } catch (err) {
      if (err instanceof OperationError) return { would: 'refuse', message: err.message, reason: err.reason }
      throw err
    }
  },
}

/** Every value a document holds, keys sorted, without what was only ever looked up. */
function contentsOf(doc: Y.Doc): string {
  const ordered = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(ordered)
      : typeof value === 'object' && value !== null
        ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered((value as Record<string, unknown>)[key])]))
        : value
  const held = [...doc.share.keys()].sort().flatMap((name) => {
    const type = doc.share.get(name)!
    const value = type instanceof Y.XmlFragment ? type.toString() : isText(name) ? doc.getXmlFragment(name).toString() : ordered(doc.getMap(name).toJSON())
    return value === '' || (typeof value === 'object' && value !== null && Object.keys(value).length === 0) ? [] : [[name, value]]
  })
  return JSON.stringify(held)
}

/** A repeatable stream of numbers. */
function random(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1))
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
  const chance = (p: number) => next() < p
  const WORDS = ['the', 'fern', 'water', 'blue', 'of', 'and', 'tide', 'stone', 'lamp', 'é', '😀']
  const words = (low: number, high: number) => Array.from({ length: int(low, high) }, () => pick(WORDS)).join(' ')
  return { next, int, pick, chance, words }
}

// Ids come from a counter, so that a list made twice from the same point makes the same ids.
let nextId = 1
const ids = { from: (start: number) => (nextId = start) }

beforeEach(() => {
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(bytes: T): T => {
    const view = bytes as unknown as Uint8Array
    let n = nextId++
    for (let at = 0; at < view.length; at++) {
      view[at] = n % 36
      n = Math.floor(n / 36)
    }
    return bytes
  })
})
afterEach(() => vi.restoreAllMocks())

const PEOPLE = { u1: 'Ana', u2: 'Ben' }

type Change = Record<string, unknown>

function world(seed: number) {
  const doc = new Y.Doc()
  doc.clientID = 1000 + seed
  ids.from(seed * 1_000_000)
  applyChanges(doc, [{ op: 'apply_template', template: 'tasks' }])
  applyChanges(
    doc,
    [
      { op: 'add_field', table: 't-tasks', name: 'Size', kind: 'number' },
      { op: 'add_field', table: 't-tasks', name: 'Done', kind: 'checkbox' },
      { op: 'add_field', table: 't-tasks', name: 'Due', kind: 'date' },
      { op: 'add_field', table: 't-tasks', name: 'Tally', kind: 'counter' },
      { op: 'add_field', table: 't-tasks', name: 'Site', kind: 'link' },
      { op: 'add_field', table: 't-tasks', name: 'Next', kind: 'reference', target: 't-tasks', several: true },
      { op: 'add_table', name: 'Places', as: 'p' },
      { op: 'add_field', table: '@p', name: 'Name', kind: 'text' },
      { op: 'add_block', block: { kind: 'text' }, id: 'words' },
      { op: 'add_block', block: { kind: 'stack', heading: 'Group' }, id: 'group' },
    ],
    { people: PEOPLE },
  )
  return doc
}

/** What a list of changes can name in the document as it is now. */
function lister(doc: Y.Doc, r: ReturnType<typeof random>, versions: Map<number, Past>) {
  const structure = readStructure(doc)
  const tables = structure.tables
  const allFields = tables.flatMap((table) => table.fields.map((field) => ({ ...field, table: table.id })))
  const recordsOf = (table: string) => (tables.some((each) => each.id === table) ? readRecords(doc, { table }).map((record) => record.id) : [])
  const allRecords = tables.flatMap((table) => recordsOf(table.id).map((id) => ({ id, table: table.id })))
  const blockList = listBlocks(doc)
  const fieldOf = (kind: string) => allFields.filter((field) => field.kind === kind)
  const maybe = <T>(list: T[], or: T): T => (list.length > 0 && !r.chance(0.05) ? r.pick(list) : or)
  const table = () => maybe(tables.map((each) => each.id), 'nowhere')
  const field = () => maybe(allFields.map((each) => each.id), 'nofield')
  const record = () => maybe(allRecords.map((each) => each.id), 'norecord')
  const block = () => maybe(blockList.map((each) => each.id), 'noblock')
  const version = () => (versions.size > 0 && !r.chance(0.1) ? r.pick([...versions.keys()]) : 999)
  const schedule = () => ({ start: `2026-0${r.int(1, 9)}-1${r.int(0, 9)}`, repeat: r.pick([{ kind: 'none' }, { kind: 'daily', every: r.int(1, 3) }, { kind: 'weekly', every: 1, days: [1, 3] }]) })
  const valueFor = (each: (typeof allFields)[number]): unknown => {
    if (r.chance(0.08)) return r.pick([null, '', { bad: true }, [1, 2], 'u3'])
    switch (each.kind) {
      case 'number':
        return r.int(0, 99)
      case 'checkbox':
        return r.chance(0.5)
      case 'date':
        return `2026-0${r.int(1, 9)}-1${r.int(0, 9)}`
      case 'choice':
        return maybe((each.choices ?? []).map((choice) => choice.id), 'nochoice')
      case 'person':
        return r.pick(['u1', 'u2'])
      case 'schedule':
        return schedule()
      case 'reference':
        return each.several ? [record(), record()] : record()
      case 'link':
        return `https://example.test/${r.int(0, 9)}`
      case 'richtext':
        return `${r.words(1, 4)} **${r.words(1, 2)}**`
      default:
        return r.words(1, 4)
    }
  }
  const valuesFor = (fields: typeof allFields): Record<string, unknown> => Object.fromEntries(fields.filter(() => r.chance(0.5)).map((each) => [each.id, valueFor(each)]))
  const fieldsOfRecord = (id: string) => allFields.filter((each) => each.table === allRecords.find((one) => one.id === id)?.table && each.kind !== 'counter' && each.kind !== 'calculated')
  const blockConfig = (): Record<string, unknown> =>
    r.pick([
      { kind: 'text' },
      { kind: 'stack', heading: r.words(1, 2) },
      { kind: 'list', of: table(), fields: 'all' },
      { kind: 'table', of: table(), fields: [field()] },
      { kind: 'field', field: field() },
      { kind: 'columns' },
      { kind: 'list', of: table(), fields: 'all', opens: block() },
    ])
  const place = () => (r.chance(0.5) ? {} : { in: r.chance(0.3) ? null : block(), ...(r.chance(0.5) ? { index: r.int(0, 4) } : {}) })
  const saved = () => {
    try {
      return liftBlock(doc, block()).saved
    } catch {
      return { name: 'nothing', blocks: [], slots: [] }
    }
  }
  const placed = blockList.filter((each) => originOf(doc, each.id) !== null).map((each) => each.id)
  const conflicts = listConflicts(doc)
  const placeConflicts = listPlaceConflicts(doc)

  const one = (named: string[]): Change => {
    const roll = r.int(0, 47)
    const at = named.length > 0 && r.chance(0.3) ? `@${r.pick(named)}` : null
    switch (roll) {
      case 0:
        return { op: 'add_table', name: r.words(1, 2), as: 't' }
      case 1:
        return { op: 'change_table', table: table(), name: r.words(1, 2) }
      case 2:
        return { op: 'delete_table', table: r.chance(0.5) ? 'nowhere' : table() }
      case 3:
        return { op: 'name_records_by', of: table(), field: field() }
      case 4: {
        const kind = r.pick(['text', 'number', 'checkbox', 'date', 'choice', 'richtext', 'reference', 'schedule', 'counter', 'person', 'calculated'])
        return { op: 'add_field', table: at ?? table(), name: r.words(1, 2), kind, as: 'f', ...(kind === 'choice' ? { choices: ['a', 'b'] } : {}), ...(kind === 'reference' ? { target: table(), several: r.chance(0.5) } : {}), ...(r.chance(0.2) ? { required: true } : {}), ...(r.chance(0.1) ? { unique: true } : {}) }
      }
      case 5:
      case 6: {
        const chosen = field()
        return {
          op: 'change_field',
          field: chosen,
          ...(r.chance(0.4) ? { name: r.words(1, 2) } : {}),
          ...(r.chance(0.2) ? { kind: r.pick(['text', 'number', 'date', 'choice']) } : {}),
          ...(r.chance(0.2) ? { required: r.chance(0.5) } : {}),
          ...(r.chance(0.2) ? { unique: r.chance(0.5) } : {}),
          ...(r.chance(0.2) ? { index: r.int(0, 5) } : {}),
          ...(r.chance(0.1) ? { several: r.chance(0.5) } : {}),
          ...(r.chance(0.1) ? { hidden: r.chance(0.5) } : {}),
          ...(r.chance(0.1) ? { limits: { min: 1, max: r.int(2, 50) } } : {}),
        }
      }
      case 7:
        return { op: 'delete_field', field: field() }
      case 8:
        return { op: 'add_choice', field: maybe(fieldOf('choice').map((each) => each.id), field()), name: r.words(1, 1), as: 'c' }
      case 9:
        return { op: 'rename_choice', choice: maybe(fieldOf('choice').flatMap((each) => (each.choices ?? []).map((choice) => choice.id)), 'nochoice'), name: r.words(1, 1) }
      case 10:
        return { op: 'delete_choice', choice: maybe(fieldOf('choice').flatMap((each) => (each.choices ?? []).map((choice) => choice.id)), 'nochoice') }
      case 11:
      case 12:
      case 13: {
        const into = at ?? table()
        return { op: 'add_record', table: into, values: valuesFor(allFields.filter((each) => each.table === into && each.kind !== 'counter' && each.kind !== 'calculated')), as: 'r' }
      }
      case 14:
      case 15:
      case 16: {
        const chosen = at ?? record()
        return { op: 'set_values', record: chosen, values: valuesFor(fieldsOfRecord(chosen)) }
      }
      case 17:
        return { op: 'set_values', record: record(), values: Object.fromEntries(fieldsOfRecord(record()).map((each) => [each.id, null])) }
      case 18:
        return { op: 'delete_record', record: at ?? record() }
      case 19: {
        const chosen = record()
        const among = recordsOf(allRecords.find((each) => each.id === chosen)?.table ?? 'nowhere')
        return r.pick([{ op: 'move_record', record: chosen, index: r.int(0, 5) }, { op: 'move_record', record: chosen, index: r.int(0, 3), among }, { op: 'move_record', record: chosen, index: r.int(0, 3), among, nestBy: 't-part' }])
      }
      case 20:
        return { op: 'count', record: record(), field: maybe(fieldOf('counter').map((each) => each.id), field()), by: r.int(-3, 3) }
      case 21:
      case 22:
        return { op: 'add_link', field: maybe(fieldOf('reference').filter((each) => each.several).map((each) => each.id), field()), from: at ?? record(), to: record(), ...(r.chance(0.3) ? { index: 0 } : {}) }
      case 23:
        return { op: 'remove_link', field: maybe(fieldOf('reference').map((each) => each.id), field()), from: record(), to: record() }
      case 24:
        return { op: 'move_link', field: maybe(fieldOf('reference').map((each) => each.id), field()), from: record(), to: record(), index: r.int(0, 2) }
      case 25:
        return { op: 'set_outcome', record: record(), field: maybe(fieldOf('schedule').map((each) => each.id), field()), scheduled: `2026-0${r.int(1, 9)}-1${r.int(0, 9)}`, state: r.pick(['done', 'skipped', 'open', 'lost']) }
      case 26:
        return { op: 'clear_outcome', record: record(), field: maybe(fieldOf('schedule').map((each) => each.id), field()), scheduled: `2026-0${r.int(1, 9)}-1${r.int(0, 9)}` }
      case 27: {
        if (conflicts.length > 0 && r.chance(0.8)) {
          const open = r.pick(conflicts)
          return { op: 'settle_conflict', record: open.record.id, field: open.field.id, value: r.chance(0.8) ? r.pick(open.candidates).value : 'neither' }
        }
        if (placeConflicts.length > 0) {
          const open = r.pick(placeConflicts)
          return { op: 'settle_conflict', map: open.map, id: open.id, key: open.key, value: r.chance(0.8) ? r.pick(open.candidates).value : 'neither' }
        }
        return { op: 'settle_conflict', record: record(), field: field(), value: null }
      }
      case 28:
      case 29:
        return { op: 'add_block', block: blockConfig(), ...place(), ...(r.chance(0.2) ? { id: `b${r.int(0, 30)}` } : {}), as: 'b' }
      case 30:
        return { op: 'change_block', block: at ?? block(), set: r.pick([{ name: r.words(1, 2) }, { heading: r.words(1, 2) }, { opens: null }, { fields: 'all' }, { of: table() }, { kind: 'list' }]) }
      case 31:
        return { op: 'move_block', block: block(), ...place() }
      case 32:
        return { op: 'delete_block', block: at ?? block() }
      case 33:
        return { op: 'duplicate_block', block: block() }
      case 34:
        return { op: 'place_block', saved: saved(), ...place(), ...(r.chance(0.5) ? { from: { collection: 'c1', block: 'k1', version: `v${r.int(1, 3)}` } } : {}), ...(r.chance(0.2) ? { unwired: true } : {}) }
      case 35:
        return { op: 'place_block', saved: saved(), replace: maybe(placed, block()), from: { collection: 'c1', block: 'k1', version: `v${r.int(1, 3)}` } }
      case 36:
        return { op: 'set_origin', block: block(), origin: r.chance(0.8) ? { collection: 'c1', block: 'k1', version: 'v1', filling: {}, pieces: [block()] } : { nonsense: true } }
      case 37:
        return { op: 'apply_template', template: r.pick(TEMPLATES).key }
      case 38:
        return { op: 'restore_version', version: version() }
      case 39:
        return { op: 'restore_record', version: version(), record: record() }
      case 40:
        return { op: 'restore_field', version: version(), record: record(), field: field() }
      case 41:
        return { op: 'restore_removed_field', version: version(), field: field() }
      case 42:
      case 43:
        return r.chance(0.5)
          ? { op: 'write_text', block: 'words', markdown: r.chance(0.1) ? '' : `# ${r.words(1, 3)}\n\n${r.words(3, 10)}\n\n- ${r.words(1, 2)}\n- **${r.words(1, 2)}**` }
          : { op: 'write_text', record: record(), field: maybe(fieldOf('richtext').map((each) => each.id), field()), markdown: r.words(2, 8) }
      case 44:
      case 45:
        return { op: 'edit_text', block: 'words', find: r.pick(['the', 'fern', 'zzz', '\n\n', 'o', '😀']), replace: r.chance(0.3) ? '' : r.words(1, 2) }
      case 46:
        return { op: 'edit_text', record: record(), field: maybe(fieldOf('richtext').map((each) => each.id), field()), find: r.pick(['the', 'fern', 'water']), replace: r.words(1, 2) }
      default:
        return { op: r.pick(['unknown_op', 'set_values']), record: 'norecord', values: {} }
    }
  }
  return () => {
    const named: string[] = []
    return Array.from({ length: r.chance(0.6) ? 1 : r.int(2, 5) }, () => {
      const change = one(named)
      if (typeof change.as === 'string') named.push(change.as)
      return change
    })
  }
}

type Outcome = { made: Created[] } | { needs: Consequence[] } | { refused: string }

function outcome(run: () => Created[]): Outcome {
  try {
    return { made: run() }
  } catch (err) {
    if (err instanceof NeedsAccepting) return { needs: err.consequences }
    if (err instanceof OperationError) return { refused: err.message }
    throw err
  }
}

/** How a document stands, in everything a later sync or a reload reads. */
const standing = (doc: Y.Doc) => [Y.encodeStateAsUpdate(doc), Y.encodeStateAsUpdateV2(doc), Y.encodeStateVector(doc)].map((bytes) => Buffer.from(bytes).toString('base64')).join(' ')

function copyOf(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  copy.clientID = doc.clientID
  return copy
}

/** Everything a document's listeners heard while `run` ran: updates in either encoding, observers, and transactions that changed anything. */
function heard(doc: Y.Doc, run: () => void): { updates: number; observed: number; busy: number } {
  const found = { updates: 0, observed: 0, busy: 0 }
  const update = () => found.updates++
  const busy = (tr: Y.Transaction) => {
    if (tr.changed.size > 0 || tr.changedParentTypes.size > 0 || tr.deleteSet.clients.size > 0 || [...tr.afterState].some(([client, clock]) => tr.beforeState.get(client) !== clock)) found.busy++
  }
  const deep = () => found.observed++
  const roots = [...doc.share.values()]
  doc.on('update', update)
  doc.on('updateV2', update)
  doc.on('afterTransaction', busy)
  for (const root of roots) root.observeDeep(deep)
  try {
    run()
  } finally {
    doc.off('update', update)
    doc.off('updateV2', update)
    doc.off('afterTransaction', busy)
    for (const root of roots) root.unobserveDeep(deep)
  }
  return found
}

function fuzz(seed: number, rounds: number) {
  const r = random(seed)
  const doc = world(seed)
  const peer = new Y.Doc()
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc))
  doc.on('update', (update: Uint8Array) => Y.applyUpdate(peer, update))
  const versions = new Map<number, Past>([[0, { doc: copyOf(doc), at: null }]])
  const tally = { made: 0, needs: 0, refused: 0, would: {} as Record<string, number>, ops: new Set<string>(), over: 0 }
  for (let round = 0; round < rounds; round++) {
    if (round % 10 === 9) versions.set(round, { doc: copyOf(doc), at: 1_700_000_000_000 + round })
    if (round % 15 === 7) {
      const tasks = readStructure(doc).tables.some((table) => table.id === 't-tasks')
      const [one] = tasks ? readRecords(doc, { table: 't-tasks' }) : []
      if (one) addConflict(doc, one.id, 't-title', [{ value: r.words(1, 2), by: 'Ana' }, { value: r.words(1, 2), by: 'Ben' }])
      const fields = readStructure(doc).tables.flatMap((table) => table.fields)
      if (fields.length > 0) addPlaceConflict(doc, { map: 'fields', id: r.pick(fields).id, key: 'name' }, [{ value: r.words(1, 1), by: 'Ana' }, { value: r.words(1, 1), by: 'Ben' }])
    }
    const list = lister(doc, r, versions)()
    for (const change of list) tally.ops.add(change.op as string)
    const context: ChangeContext = { people: PEOPLE, past: (version) => versions.get(version), ...(r.chance(0.1) ? { collectionFull: 'Its collection is full.' } : {}) }
    const confirm = r.chance(0.5)
    const at = (seed * 1000 + round) * 1000
    const said = JSON.stringify(list)

    // What-if, both ways, on the document itself.
    const before = standing(doc)
    ids.from(at)
    const expected = oracle.whatIf(doc, list, context)
    ids.from(at)
    let answered: WhatIf | undefined
    const whatIfHeard = heard(doc, () => (answered = whatIf(doc, list, context)))
    expect(answered, said).toEqual(expected)
    expect(standing(doc), said).toEqual(before)
    expect(whatIfHeard, said).toEqual({ updates: 0, observed: 0, busy: 0 })
    tally.would[expected.would] = (tally.would[expected.would] ?? 0) + 1

    // The change: the copy-based way on a copy, the channel on the document.
    const copy = copyOf(doc)
    ids.from(at)
    const wanted = outcome(() => oracle.applyChanges(copy, list, context, confirm, () => ids.from(at)))
    ids.from(at)
    let got: Outcome | undefined
    let update: Uint8Array | null = null
    const record = (made: Uint8Array) => (update = made)
    doc.on('update', record)
    const changeHeard = heard(doc, () => (got = outcome(() => applyChanges(doc, list, context, { confirm }))))
    doc.off('update', record)
    expect(got, said).toEqual(wanted)
    expect(contentsOf(doc), said).toEqual(contentsOf(copy))
    if ('made' in got!) {
      tally.made++
      expect(changeHeard.updates, said).toBeLessThanOrEqual(2)
      if (update !== null) {
        // What the channel counts as the list's bytes is never less than the update it sent.
        const replay = new Y.Doc()
        Y.applyUpdate(replay, Buffer.from(before.split(' ')[0]!, 'base64'))
        replay.clientID = doc.clientID
        ids.from(at)
        let counted = 0
        try {
          attempt(
            replay,
            () => makeAll(replay, list, context),
            (_, made) => {
              counted = made.bytes()
              return false
            },
          )
        } catch {
          counted = Number.NaN
        }
        expect(counted, said).toBeGreaterThanOrEqual((update as Uint8Array).byteLength)
        tally.over = Math.max(tally.over, counted - (update as Uint8Array).byteLength)
      }
    } else {
      if ('needs' in got!) tally.needs++
      else tally.refused++
      expect(standing(doc), said).toEqual(before)
      expect(changeHeard, said).toEqual({ updates: 0, observed: 0, busy: 0 })
    }
  }
  // Fed only what the document sent, a peer holds the same; so does a copy loaded from it.
  expect(contentsOf(peer)).toEqual(contentsOf(doc))
  expect(Y.encodeStateVector(peer)).toEqual(Y.encodeStateVector(doc))
  expect(Y.equalSnapshots(Y.snapshot(peer), Y.snapshot(doc))).toBe(true)
  expect(contentsOf(copyOf(doc))).toEqual(contentsOf(doc))
  return tally
}

describe('the channel, against the copy-based way it made lists', () => {
  it.each([1, 2, 3])('answers and changes the same for random lists of every kind of change, seed %i', (seed) => {
    const tally = fuzz(seed, 100)
    expect(tally.made).toBeGreaterThan(20)
    expect(tally.needs + tally.refused).toBeGreaterThan(20)
    expect(Object.keys(tally.would).sort()).toEqual(['change_nothing', 'go_through', 'need_accepting', 'refuse'])
  })

  it('tries every kind of change', () => {
    const ops = new Set<string>()
    for (const seed of [4, 5]) for (const op of fuzz(seed, 60).ops) ops.add(op)
    expect([...ops].sort()).toEqual(
      [
        'add_block', 'add_choice', 'add_field', 'add_link', 'add_record', 'add_table', 'apply_template', 'change_block', 'change_field', 'change_table',
        'clear_outcome', 'count', 'delete_block', 'delete_choice', 'delete_field', 'delete_record', 'delete_table', 'duplicate_block', 'edit_text',
        'move_block', 'move_link', 'move_record', 'name_records_by', 'place_block', 'remove_link', 'rename_choice', 'restore_field', 'restore_record',
        'restore_removed_field', 'restore_version', 'set_origin', 'set_outcome', 'set_values', 'settle_conflict', 'unknown_op', 'write_text',
      ].sort(),
    )
  })

  it('applies each template to an empty document as it did', () => {
    for (const template of TEMPLATES) {
      const list = [{ op: 'apply_template', template: template.key }]
      const doc = new Y.Doc()
      ids.from(1)
      const expected = oracle.whatIf(doc, list, {})
      ids.from(1)
      expect(whatIf(doc, list, {})).toEqual(expected)
      expect(doc.store.clients.size).toBe(0)
      const copy = copyOf(doc)
      ids.from(1)
      const wanted = outcome(() => oracle.applyChanges(copy, list, {}, false, () => ids.from(1)))
      ids.from(1)
      expect(outcome(() => applyChanges(doc, list))).toEqual(wanted)
      expect(contentsOf(doc)).toEqual(contentsOf(copy))
    }
  })
})
