import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

/**
 * The slice of D1 the Worker uses, over an in-memory SQLite database with the
 * real migrations applied, so the SQL under test is the SQL that ships.
 */
export function migratedDatabase(): D1Database {
  const sqlite = new DatabaseSync(':memory:')
  const directory = new URL('../migrations/', import.meta.url)
  for (const file of readdirSync(directory).sort()) {
    sqlite.exec(readFileSync(new URL(file, directory), 'utf8'))
  }

  const statement = (sql: string, values: SQLInputValue[] = []) => ({
    bind: (...bound: SQLInputValue[]) => statement(sql, bound),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    // better-auth's adapter runs everything through `all`, writes included,
    // and reads how many rows changed from `meta`.
    allSync: () => {
      if (/^\s*(select|pragma|with)\b/i.test(sql) || /\breturning\b/i.test(sql)) {
        return { success: true, results: sqlite.prepare(sql).all(...values), meta: { changes: 0 } }
      }
      const done = sqlite.prepare(sql).run(...values)
      return { success: true, results: [], meta: { changes: Number(done.changes), last_row_id: Number(done.lastInsertRowid) } }
    },
    all: async () => statement(sql, values).allSync(),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  })

  return {
    prepare: (sql: string) => statement(sql),
    exec: async (sql: string) => void sqlite.exec(sql),
    // Synchronous between begin and commit, as a D1 batch is atomic: two
    // overlapping batches must not share one transaction.
    batch: async (statements: { allSync: () => unknown }[]) => {
      sqlite.exec('begin')
      try {
        const answers = statements.map((each) => each.allSync())
        sqlite.exec('commit')
        return answers
      } catch (err) {
        sqlite.exec('rollback')
        throw err
      }
    },
  } as unknown as D1Database
}

export async function addUser(db: D1Database, id: string): Promise<string> {
  await db
    .prepare(
      `insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       values (?, ?, ?, 1, 0, 0)`,
    )
    .bind(id, id, `${id}@example.com`)
    .run()
  return id
}

export async function addMember(
  db: D1Database,
  collectionId: string,
  userId: string,
  role: 'editor' | 'reader',
): Promise<void> {
  await db
    .prepare(`insert into "collection_member" ("collectionId", "userId", "role") values (?, ?, ?)`)
    .bind(collectionId, userId, role)
    .run()
}

/**
 * The same database, counting what D1 counts against a Worker invocation's
 * queries: each `first`, `all` and `run`, and a whole `batch` as one.
 */
export function counting(db: D1Database): { db: D1Database; queries: () => number; reset: () => void } {
  let queries = 0
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, key) {
        if (key === 'bind') return (...values: unknown[]) => wrap(target.bind(...values))
        if (key === 'first' || key === 'all' || key === 'run' || key === 'raw') {
          return (...args: unknown[]) => {
            queries += 1
            return (target[key] as (...a: unknown[]) => unknown)(...args)
          }
        }
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  const counted = {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    exec: (sql: string) => {
      queries += 1
      return db.exec(sql)
    },
    batch: (statements: D1PreparedStatement[]) => {
      queries += 1
      return db.batch(statements)
    },
  } as unknown as D1Database
  return { db: counted, queries: () => queries, reset: () => (queries = 0) }
}
