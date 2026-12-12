import * as Y from 'yjs'
import { CONFLICT_MAPS, conflictEntry, entriesOf, placeOfEntry, plain, same, writerOf, type ConflictMap, type Place } from '@mind-meld/document/collab/conflict-entries'
import { SYSTEM_WRITER, UNKNOWN_WRITER } from '@mind-meld/document/lib/writers'
import { addPlaceConflict } from '@mind-meld/document/collab/place-conflicts'
import { addConflict } from '@mind-meld/document/collab/records'
import type { HistoryStorage, WrittenAt } from './history'
import { whereOf } from './history-lost'

/** Where a room keeps each conflict entry it wrote, by the map and key the entry has in the document. */
const RECORDED = 'flagged:'

const at = (map: ConflictMap, key: string) => `${map}|${key}`

/**
 * The conflict entries a room wrote into its document, kept where no copy can write.
 *
 * A conflict entry is an ordinary entry of the document, so any editor's app could
 * write one, or change whose an entry says it is. Each entry the room writes is
 * recorded here, and each change anyone else makes to one is checked
 * against the record as it arrives: one the room never wrote is taken out,
 * and one that differs from what it wrote is put back. Taking an entry out is
 * how a conflict is settled, so that is never undone, and an entry a restore
 * brings back is one the room wrote, so it is recorded already.
 *
 * Free of Worker-runtime imports, so it runs against plain documents in tests.
 */
export class ConflictGuard {
  private recorded = new Map<string, unknown>()
  private unsaved = new Map<string, unknown>()
  /** Conflict entries someone other than the room changed since the last check, as `map|key`. */
  private touched = new Set<string>()
  /** The places whose value someone changed since the last check, with who wrote what stands there now. */
  private places = new Map<string, { place: Place; writer: string }>()

  constructor(private readonly storage: HistoryStorage) {}

  /** Read what is recorded. Call `review` once the room can write, before it serves anyone. */
  async load(): Promise<void> {
    const stored = await this.storage.list<unknown>({ prefix: RECORDED })
    this.recorded = new Map([...stored].map(([key, held]) => [key.slice(RECORDED.length), held]))
  }

  /**
   * Hold every conflict entry the document holds to the record, as it stands after a
   * sleep in which a change may have been saved without being checked. An entry
   * that differs from its record is put back. One with no record is judged by
   * who sent it, as `writerAt` says from the number and clock it was written
   * at: one stored with a name was written before rooms kept a record and is
   * kept as it stands; one the room sent, whose record it lost, is kept; one a
   * known writer sent is taken out, since no copy may write one, even under a
   * number the room writes under; and one nobody can tell keeps its value
   * under no writer. Call it from inside the room's own writing, so what it
   * writes is recorded.
   */
  review(doc: Y.Doc, writerAt: (at: WrittenAt) => string): void {
    doc.transact(() => {
      for (const name of CONFLICT_MAPS) {
        const map = doc.getMap<unknown>(name)
        for (const [key, held] of [...map]) {
          const recorded = this.recorded.get(at(name, key))
          if (recorded !== undefined) {
            if (!same(plain(held), recorded)) map.set(key, structuredClone(recorded))
            continue
          }
          const writer = typeof held === 'object' && held !== null ? (held as { writer?: unknown }).writer : undefined
          if (typeof writer !== 'string') {
            this.record(name, key, held)
            continue
          }
          const by = writerAt(map._map.get(key)!.id)
          if (by === SYSTEM_WRITER) this.record(name, key, held)
          else if (by === UNKNOWN_WRITER) map.set(key, conflictEntry((held as { value?: unknown }).value ?? null, UNKNOWN_WRITER))
          else map.delete(key)
        }
      }
    })
  }

  /**
   * Watch every change to `doc`. `writer` names who sent a change from the
   * origin it carries, `writerAt` who sent what was written at a number and
   * clock, and `own` says whether the room wrote it itself: what the room
   * writes to a conflict entry is recorded, and what anyone else writes is checked at
   * the next `check`.
   */
  watch(doc: Y.Doc, writer: (origin: unknown) => string, writerAt: (at: WrittenAt) => string, own: (origin: unknown) => boolean): void {
    doc.on('afterTransaction', (tr: Y.Transaction) => {
      const mine = own(tr.origin)
      for (const map of CONFLICT_MAPS) {
        const keys = tr.changed.get(doc.getMap(map) as Y.AbstractType<any>)
        if (!keys) continue
        for (const key of keys) {
          if (key === null) continue
          if (!mine) this.touched.add(at(map, key))
          else if (doc.getMap(map).has(key)) this.record(map, key, doc.getMap(map).get(key))
        }
      }
      if (mine || CONFLICT_MAPS.every((map) => doc.getMap(map).size === 0)) return
      const changedBy = writer(tr.origin)
      for (const [type, keys] of tr.changed) {
        if (CONFLICT_MAPS.some((map) => (doc.getMap(map) as Y.AbstractType<any>) === type)) continue
        for (const key of keys) {
          const where = key === null ? null : whereOf(type, key)
          if (!where || where.id === null) continue
          const place = { map: where.map, id: where.id, key: where.key }
          // What stands is this change's own value, or one it uncovered by removing it: the history knows who wrote that.
          const head = type._map.get(where.key)
          const theirs = !head || head.id.clock >= (tr.beforeState.get(head.id.client) ?? 0) || Y.isDeleted(tr.deleteSet, head.id)
          this.places.set(`${place.map}|${place.id}|${place.key}`, { place, writer: theirs ? changedBy : writerAt(head.id) })
        }
      }
    })
  }

  /**
   * Undo what anyone but the room wrote to a conflict entry, and add what was written
   * since at a place in conflict by someone who had not seen the conflict, as one
   * more value set there, under who wrote it. Call it from inside the room's
   * own writing, so what it writes is recorded.
   */
  check(doc: Y.Doc): void {
    const touched = this.touched
    const places = this.places
    this.touched = new Set()
    this.places = new Map()
    if (touched.size === 0 && places.size === 0) return
    doc.transact(() => {
      for (const each of touched) {
        const split = each.indexOf('|')
        const map = doc.getMap<unknown>(each.slice(0, split))
        const key = each.slice(split + 1)
        if (!map.has(key)) continue
        const recorded = this.recorded.get(each)
        if (recorded === undefined) map.delete(key)
        else if (!same(plain(map.get(key)), recorded)) map.set(key, structuredClone(recorded))
      }
      if (places.size === 0) return
      const entered = new Map<string, unknown[]>()
      for (const name of CONFLICT_MAPS) {
        for (const [key, held] of doc.getMap<unknown>(name)) {
          const place = placeOfEntry(name, key)
          if (!place) continue
          const prefix = `${name}|${entriesOf(place).prefix}`
          entered.set(prefix, [...(entered.get(prefix) ?? []), (held as { value?: unknown } | null)?.value])
        }
      }
      for (const { place, writer } of places.values()) {
        const { map, prefix } = entriesOf(place)
        const values = entered.get(`${map}|${prefix}`)
        const entry = doc.getMap<unknown>(place.map).get(place.id)
        if (!values || !(entry instanceof Y.Map)) continue
        const stands = plain(entry.get(place.key))
        if (values.some((value) => same(plain(value), stands))) continue
        const value = [{ value: stands, by: writer }]
        if (map === 'conflicts') addConflict(doc, place.id, place.key, value)
        else addPlaceConflict(doc, place, value)
      }
    })
  }

  /** Every writer named by a conflict entry the document holds. */
  writers(doc: Y.Doc): string[] {
    const found = new Set<string>()
    for (const map of CONFLICT_MAPS) {
      for (const key of doc.getMap(map).keys()) {
        const recorded = this.recorded.get(at(map, key))
        if (recorded !== undefined) found.add(writerOf(recorded))
      }
    }
    return [...found]
  }

  /** Store what was recorded since the last call. */
  async flush(): Promise<void> {
    if (this.unsaved.size === 0) return
    const puts = Object.fromEntries([...this.unsaved].map(([key, held]) => [`${RECORDED}${key}`, held]))
    this.unsaved = new Map()
    await this.storage.put(puts)
  }

  private record(map: ConflictMap, key: string, held: unknown): void {
    const kept = plain(held)
    if (same(this.recorded.get(at(map, key)), kept)) return
    this.recorded.set(at(map, key), kept)
    this.unsaved.set(at(map, key), kept)
  }
}
