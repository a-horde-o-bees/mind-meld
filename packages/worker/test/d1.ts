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
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    runSync: () => void sqlite.prepare(sql).run(...values),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  })

  return {
    prepare: (sql: string) => statement(sql),
    // Synchronous between begin and commit, as a D1 batch is atomic: two
    // overlapping batches must not share one transaction.
    batch: async (statements: { runSync: () => void }[]) => {
      sqlite.exec('begin')
      try {
        for (const each of statements) each.runSync()
        sqlite.exec('commit')
      } catch (err) {
        sqlite.exec('rollback')
        throw err
      }
      return []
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
  role: 'owner' | 'editor' | 'reader',
): Promise<void> {
  await db
    .prepare(`insert into "collection_member" ("collectionId", "userId", "role") values (?, ?, ?)`)
    .bind(collectionId, userId, role)
    .run()
}
