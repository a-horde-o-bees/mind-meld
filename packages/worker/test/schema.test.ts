import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

const directory = new URL('../migrations/', import.meta.url)
const applySchema = (sqlite: DatabaseSync) => {
  for (const file of readdirSync(directory).sort()) sqlite.exec(readFileSync(new URL(file, directory), 'utf8'))
}

const schema = (sqlite: DatabaseSync) => sqlite.prepare(`select "type", "name", "tbl_name", "sql" from sqlite_master order by "name"`).all()

function fresh(): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:')
  applySchema(sqlite)
  sqlite.exec(`
    insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values ('ana', 'Ana', 'ana@example.com', 1, 0, 0), ('ben', 'Ben', 'ben@example.com', 1, 0, 0);
    insert into "collection" ("id", "name", "personalOf", "createdAt", "historyDays") values ('mine', 'Private', 'ana', 0, 365), ('c', 'Household', null, 0, 30);
    insert into "collection_member" ("collectionId", "userId", "role") values ('c', 'ana', 'editor'), ('c', 'ben', 'reader');
    insert into "collection_invite" ("id", "collectionId", "email", "role", "createdAt") values ('i1', 'c', 'cy@example.com', 'reader', 5);
    insert into "collection_inviter" ("collectionId", "email", "userId", "invitedAt") values ('c', 'cy@example.com', 'ana', 5);
  `)
  return sqlite
}

describe('the schema', () => {
  it('applies to an empty database with foreign keys on, and again over itself, changing nothing', () => {
    const sqlite = fresh()
    expect(sqlite.prepare(`pragma foreign_keys`).get()).toEqual({ foreign_keys: 1 })
    const tables = (schema(sqlite) as { type: string; name: string }[]).filter((each) => each.type === 'table').map((each) => each.name)
    const rows = () => Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by 1, 2`).all()]))
    const before = { schema: schema(sqlite), rows: rows() }

    applySchema(sqlite)

    expect({ schema: schema(sqlite), rows: rows() }).toEqual(before)
    expect(sqlite.prepare(`pragma foreign_key_check`).all()).toEqual([])
  })

  it('refuses any role but editor and reader, for a member or an invite', () => {
    const sqlite = fresh()
    expect(() => sqlite.exec(`update "collection_member" set "role" = 'owner' where "userId" = 'ben'`)).toThrow(/CHECK/)
    expect(() => sqlite.exec(`insert into "collection_invite" values ('i2', 'c', 'eve@example.com', 'owner', 7)`)).toThrow(/CHECK/)
  })

  it('refuses an invite without an id, or with the id of another', () => {
    const sqlite = fresh()
    expect(() => sqlite.exec(`insert into "collection_invite" ("collectionId", "email", "role", "createdAt") values ('c', 'eve@example.com', 'reader', 9)`)).toThrow(/NOT NULL/)
    expect(() => sqlite.exec(`insert into "collection_invite" values ('i1', 'mine', 'eve@example.com', 'reader', 9)`)).toThrow(/UNIQUE/)
  })

  it('refuses a collection without its days of history', () => {
    const sqlite = fresh()
    expect(() => sqlite.exec(`insert into "collection" ("id", "name", "createdAt") values ('bare', 'Bare', 6)`)).toThrow(/NOT NULL/)
    expect(() => sqlite.exec(`update "collection" set "historyDays" = null where "id" = 'c'`)).toThrow(/NOT NULL/)
  })

  it('gives an account one personal collection at most', () => {
    const sqlite = fresh()
    expect(() => sqlite.exec(`insert into "collection" ("id", "name", "personalOf", "createdAt", "historyDays") values ('again', 'Private', 'ana', 6, 1)`)).toThrow(/UNIQUE/)
  })

  it('refuses an inviter of an invite that is not there, and lets the inviters go with their invite', () => {
    const sqlite = fresh()
    expect(() => sqlite.exec(`insert into "collection_inviter" values ('c', 'eve@example.com', 'ana', 7)`)).toThrow(/FOREIGN KEY/)
    sqlite.exec(`delete from "collection_invite" where "id" = 'i1'`)
    expect(sqlite.prepare(`select count(*) as "n" from "collection_inviter"`).get()).toEqual({ n: 0 })
  })

  it('never gives an online change the id of one deleted', () => {
    const sqlite = fresh()
    sqlite.exec(`insert into "online_change" ("collectionId", "at", "writer", "op") values ('c', 5, 'ana', 'make_collection'), ('c', 5, 'ana', 'rename_collection')`)
    sqlite.exec(`delete from "online_change" where "id" = 2`)
    sqlite.exec(`insert into "online_change" ("collectionId", "at", "writer", "op") values ('c', 6, 'ana', 'rename_collection')`)
    expect(sqlite.prepare(`select "id" from "online_change" order by "id"`).all()).toEqual([{ id: 1 }, { id: 3 }])
  })
})
