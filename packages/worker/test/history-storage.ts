import type { HistoryStorage } from '../src/history'

/** A room's storage as a plain sorted map. */
export function memoryStorage(): HistoryStorage & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>()
  return {
    data,
    async get(keys: string | string[]) {
      // A copy, as a Durable Object's storage gives: what a room changes in memory is not stored until it is put.
      if (typeof keys === 'string') return structuredClone(data.get(keys)) as never
      return new Map(keys.filter((key) => data.has(key)).map((key) => [key, structuredClone(data.get(key))])) as never
    },
    async put(entries: string | Record<string, unknown>, value?: unknown) {
      for (const [key, each] of typeof entries === 'string' ? [[entries, value] as const] : Object.entries(entries)) data.set(key, structuredClone(each))
    },
    async delete(keys: string | string[]) {
      if (typeof keys === 'string') return data.delete(keys) as never
      return keys.filter((key) => data.delete(key)).length as never
    },
    async list(options) {
      let keys = [...data.keys()].filter((key) => key.startsWith(options.prefix) && (!options.start || key >= options.start) && (!options.end || key < options.end)).sort()
      if (options.reverse) keys.reverse()
      if (options.limit) keys = keys.slice(0, options.limit)
      return new Map(keys.map((key) => [key, structuredClone(data.get(key))])) as never
    },
  }
}
