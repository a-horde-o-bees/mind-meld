import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

const directory = new URL('../migrations/', import.meta.url)
const files = readdirSync(directory).sort()
const apply = (sqlite: DatabaseSync, file: string) => sqlite.exec(readFileSync(new URL(file, directory), 'utf8'))

describe('the editor role migration', () => {
  it('makes every owner an editor, keeps everything else, and refuses owner from then on', () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const file of files.filter((each) => each < '0012')) apply(sqlite, file)
    sqlite.exec(`
      insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values ('ana', 'ana', 'ana@example.com', 1, 0, 0), ('ben', 'ben', 'ben@example.com', 1, 0, 0);
      insert into "collection" ("id", "name", "createdAt") values ('c', 'Household', 0);
      insert into "collection_member" ("collectionId", "userId", "role", "order") values ('c', 'ana', 'owner', 'a0'), ('c', 'ben', 'reader', null);
      insert into "collection_invite" ("collectionId", "email", "role", "createdAt") values ('c', 'cy@example.com', 'owner', 5), ('c', 'dee@example.com', 'reader', 6);
    `)

    apply(sqlite, files.find((each) => each.startsWith('0012'))!)

    expect(sqlite.prepare(`select "userId", "role", "order" from "collection_member" order by "userId"`).all()).toEqual([
      { userId: 'ana', role: 'editor', order: 'a0' },
      { userId: 'ben', role: 'reader', order: null },
    ])
    expect(sqlite.prepare(`select "email", "role", "createdAt" from "collection_invite" order by "email"`).all()).toEqual([
      { email: 'cy@example.com', role: 'editor', createdAt: 5 },
      { email: 'dee@example.com', role: 'reader', createdAt: 6 },
    ])
    expect(() => sqlite.exec(`update "collection_member" set "role" = 'owner' where "userId" = 'ben'`)).toThrow(/CHECK/)
    expect(() => sqlite.exec(`insert into "collection_invite" values ('c', 'eve@example.com', 'owner', 7)`)).toThrow(/CHECK/)

    sqlite.exec(`delete from "collection" where "id" = 'c'`)
    expect(sqlite.prepare(`select count(*) as "n" from "collection_member"`).get()).toEqual({ n: 0 })
    expect(sqlite.prepare(`select count(*) as "n" from "collection_invite"`).get()).toEqual({ n: 0 })
  })
})

describe('the history days migration', () => {
  it('makes each setting the sum of its two periods, up to the most allowed, and drops the two', () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const file of files.filter((each) => each < '0013')) apply(sqlite, file)
    sqlite.exec(`
      insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values ('ana', 'ana', 'ana@example.com', 1, 0, 0), ('ben', 'ben', 'ben@example.com', 1, 0, 0), ('cy', 'cy', 'cy@example.com', 1, 0, 0);
      insert into "collection" ("id", "name", "createdAt", "historyDetailDays", "historySnapshotDays") values ('set', 'Set', 0, 7, 90), ('long', 'Long', 0, 3650, 3650), ('unset', 'Unset', 0, null, null);
      insert into "history_default" ("userId", "detailDays", "snapshotDays") values ('ana', 30, 365), ('ben', 0, 0), ('cy', 2000, 2000);
    `)

    apply(sqlite, files.find((each) => each.startsWith('0013'))!)

    expect(sqlite.prepare(`select "id", "historyDays" from "collection" order by "id"`).all()).toEqual([
      { id: 'long', historyDays: 3650 },
      { id: 'set', historyDays: 97 },
      { id: 'unset', historyDays: null },
    ])
    expect(sqlite.prepare(`select "userId", "days" from "history_default" order by "userId"`).all()).toEqual([
      { userId: 'ana', days: 395 },
      { userId: 'ben', days: 0 },
      { userId: 'cy', days: 3650 },
    ])
    const columns = (table: string) => sqlite.prepare(`select "name" from pragma_table_info('${table}')`).all().map((row) => row.name)
    expect(columns('collection')).not.toContain('historyDetailDays')
    expect(columns('collection')).not.toContain('historySnapshotDays')
    expect(columns('history_default')).toEqual(['userId', 'days'])

    sqlite.exec(`delete from "user" where "id" = 'ana'`)
    expect(sqlite.prepare(`select count(*) as "n" from "history_default"`).get()).toEqual({ n: 2 })
  })
})
