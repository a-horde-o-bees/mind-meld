import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { DEFAULT_HISTORY_DAYS } from '../src/history'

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

describe('the invitations migration', () => {
  it('keeps every waiting invite with no inviter, keeps inviters with their invite, and drops the creator index', () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const file of files.filter((each) => each < '0014')) apply(sqlite, file)
    sqlite.exec(`
      insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values ('ana', 'ana', 'ana@example.com', 1, 0, 0), ('ben', 'ben', 'ben@example.com', 1, 0, 0);
      insert into "collection" ("id", "name", "createdAt", "createdBy") values ('c', 'Household', 0, 'ana');
      insert into "collection_member" ("collectionId", "userId", "role") values ('c', 'ana', 'editor');
      insert into "collection_invite" ("collectionId", "email", "role", "createdAt") values ('c', 'cy@example.com', 'editor', 5), ('c', 'dee@example.com', 'reader', 6);
    `)

    apply(sqlite, files.find((each) => each.startsWith('0014'))!)

    expect(sqlite.prepare(`select "email", "role", "createdAt" from "collection_invite" order by "email"`).all()).toEqual([
      { email: 'cy@example.com', role: 'editor', createdAt: 5 },
      { email: 'dee@example.com', role: 'reader', createdAt: 6 },
    ])
    expect(sqlite.prepare(`select count(*) as "n" from "collection_inviter"`).get()).toEqual({ n: 0 })
    expect(sqlite.prepare(`select "userId", "role" from "collection_member"`).all()).toEqual([{ userId: 'ana', role: 'editor' }])
    expect(sqlite.prepare(`select "name" from sqlite_master where "name" = 'collection_createdBy_idx'`).all()).toEqual([])

    expect(() => sqlite.exec(`insert into "collection_inviter" values ('c', 'eve@example.com', 'ana', 7)`)).toThrow(/FOREIGN KEY/)
    sqlite.exec(`insert into "collection_inviter" values ('c', 'cy@example.com', 'ana', 7), ('c', 'cy@example.com', 'ben', 8), ('c', 'dee@example.com', 'ana', 9)`)
    sqlite.exec(`delete from "user" where "id" = 'ben'`)
    expect(sqlite.prepare(`select "email", "userId" from "collection_inviter" order by "email"`).all()).toEqual([
      { email: 'cy@example.com', userId: 'ana' },
      { email: 'dee@example.com', userId: 'ana' },
    ])
    sqlite.exec(`delete from "collection_invite" where "email" = 'cy@example.com'`)
    expect(sqlite.prepare(`select "email" from "collection_inviter"`).all()).toEqual([{ email: 'dee@example.com' }])
    sqlite.exec(`delete from "collection" where "id" = 'c'`)
    expect(sqlite.prepare(`select count(*) as "n" from "collection_inviter"`).get()).toEqual({ n: 0 })
  })
})

describe('the collection creator migration', () => {
  it('drops the creator column and keeps every row, index and cascade of the tables around it', () => {
    const sqlite = new DatabaseSync(':memory:')
    expect(sqlite.prepare(`pragma foreign_keys`).get()).toEqual({ foreign_keys: 1 })
    for (const file of files.filter((each) => each < '0015')) apply(sqlite, file)
    sqlite.exec(`
      insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values ('ana', 'ana', 'ana@example.com', 1, 0, 0), ('ben', 'ben', 'ben@example.com', 1, 0, 0), ('cy', 'cy', 'cy@example.com', 1, 0, 0);
      insert into "collection" ("id", "name", "personalOf", "createdAt", "createdBy", "historyDays") values ('mine', 'Private', 'ana', 1, 'ana', null), ('shared', 'Household', null, 2, 'ana', 30), ('other', 'Work', null, 3, null, null);
      insert into "collection_member" ("collectionId", "userId", "role", "order") values ('mine', 'ana', 'editor', 'a0'), ('shared', 'ana', 'editor', 'a1'), ('shared', 'ben', 'reader', null), ('other', 'cy', 'editor', 'Zz');
      insert into "collection_invite" ("collectionId", "email", "role", "createdAt") values ('shared', 'dee@example.com', 'editor', 5), ('other', 'eve@example.com', 'reader', 6);
      insert into "collection_inviter" ("collectionId", "email", "userId", "invitedAt") values ('shared', 'dee@example.com', 'ana', 7), ('shared', 'dee@example.com', 'ben', 8), ('other', 'eve@example.com', 'cy', 9);
      insert into "document" ("room", "collectionId", "createdBy", "bytes") values ('doc_a', 'mine', 'ana', 100), ('doc_b', 'shared', 'ben', 2048), ('doc_c', 'shared', null, 0), ('doc_d', 'other', 'cy', 7);
    `)
    const rows = (table: string) => sqlite.prepare(`select * from "${table}" order by 1, 2, 3`).all()
    const tables = ['user', 'collection_member', 'collection_invite', 'collection_inviter', 'document']
    const before = Object.fromEntries(tables.map((table) => [table, rows(table)]))
    const schema = () => sqlite.prepare(`select "type", "name", "sql" from sqlite_master where "tbl_name" != 'collection' order by "name"`).all()
    const schemaBefore = schema()

    apply(sqlite, files.find((each) => each.startsWith('0015'))!)

    for (const table of tables) expect(rows(table)).toEqual(before[table])
    expect(rows('collection')).toEqual([
      { id: 'mine', name: 'Private', personalOf: 'ana', createdAt: 1, historyDays: null },
      { id: 'other', name: 'Work', personalOf: null, createdAt: 3, historyDays: null },
      { id: 'shared', name: 'Household', personalOf: null, createdAt: 2, historyDays: 30 },
    ])
    expect(schema()).toEqual(schemaBefore)
    expect(sqlite.prepare(`select "unique", "origin" from pragma_index_list('collection') order by "origin"`).all()).toEqual([
      { unique: 1, origin: 'pk' },
      { unique: 1, origin: 'u' },
    ])
    expect(sqlite.prepare(`select "table", "from", "to", "on_delete" from pragma_foreign_key_list('collection')`).all()).toEqual([
      { table: 'user', from: 'personalOf', to: 'id', on_delete: 'CASCADE' },
    ])
    expect(sqlite.prepare(`pragma foreign_key_check`).all()).toEqual([])

    expect(() => sqlite.exec(`insert into "collection" ("id", "name", "personalOf", "createdAt") values ('again', 'Private', 'ana', 4)`)).toThrow(/UNIQUE/)
    expect(() => sqlite.exec(`insert into "collection" ("id", "name", "createdAt") values ('shared', 'Twice', 4)`)).toThrow(/UNIQUE/)
    expect(() => sqlite.exec(`insert into "collection_member" ("collectionId", "userId", "role") values ('gone', 'ana', 'editor')`)).toThrow(/FOREIGN KEY/)
    expect(() => sqlite.exec(`insert into "document" ("room", "collectionId") values ('doc_x', 'gone')`)).toThrow(/FOREIGN KEY/)

    const count = (table: string, where: string) => sqlite.prepare(`select count(*) as "n" from "${table}" where ${where}`).get()
    sqlite.exec(`delete from "collection" where "id" = 'shared'`)
    for (const table of ['collection_member', 'collection_invite', 'collection_inviter', 'document']) {
      expect(count(table, `"collectionId" = 'shared'`)).toEqual({ n: 0 })
    }
    expect(count('collection_member', `"collectionId" = 'other'`)).toEqual({ n: 1 })

    sqlite.exec(`delete from "user" where "id" = 'ana'`)
    expect(count('collection', `"id" = 'mine'`)).toEqual({ n: 0 })
    expect(count('collection_member', `"collectionId" = 'mine'`)).toEqual({ n: 0 })
    expect(count('document', `"collectionId" = 'mine'`)).toEqual({ n: 0 })

    sqlite.exec(`delete from "user" where "id" = 'cy'`)
    expect(rows('collection_member')).toEqual([])
    expect(rows('collection_inviter')).toEqual([])
    expect(rows('collection_invite')).toEqual([{ collectionId: 'other', email: 'eve@example.com', role: 'reader', createdAt: 6 }])
    expect(rows('document')).toEqual([{ room: 'doc_d', collectionId: 'other', createdBy: null, bytes: 7 }])
  })
})

describe('the clean slate migration', () => {
  it('drops every document’s row and keeps accounts, collections, members, invites and settings', () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const file of files.filter((each) => each < '0016')) apply(sqlite, file)
    sqlite.exec(`
      insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values ('ana', 'ana', 'ana@example.com', 1, 0, 0), ('ben', 'ben', 'ben@example.com', 1, 0, 0);
      insert into "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") values ('s', 9, 't', 0, 0, 'ana');
      insert into "collection" ("id", "name", "personalOf", "createdAt", "historyDays") values ('mine', 'Private', 'ana', 1, null), ('shared', 'Household', null, 2, 30);
      insert into "collection_member" ("collectionId", "userId", "role", "order") values ('mine', 'ana', 'editor', 'a0'), ('shared', 'ana', 'editor', 'a1'), ('shared', 'ben', 'reader', null);
      insert into "collection_invite" ("collectionId", "email", "role", "createdAt") values ('shared', 'cy@example.com', 'editor', 5);
      insert into "collection_inviter" ("collectionId", "email", "userId", "invitedAt") values ('shared', 'cy@example.com', 'ana', 6);
      insert into "history_default" ("userId", "days") values ('ana', 30);
      insert into "appearance" ("userId", "diffMark", "palette") values ('ana', 'plain', 'standard');
      insert into "document" ("room", "collectionId", "createdBy", "bytes") values ('doc_a', 'mine', 'ana', 100), ('doc_b', 'shared', 'ben', 2048);
    `)
    const kept = ['user', 'session', 'collection', 'collection_member', 'collection_invite', 'collection_inviter', 'history_default', 'appearance']
    const rows = (table: string) => sqlite.prepare(`select * from "${table}" order by 1, 2`).all()
    const before = Object.fromEntries(kept.map((table) => [table, rows(table)]))

    apply(sqlite, files.find((each) => each.startsWith('0016'))!)

    expect(rows('document')).toEqual([])
    for (const table of kept) expect(rows(table)).toEqual(before[table])
  })
})

describe('the collection history days migration', () => {
  it('gives every collection a number, keeps every row and cascade around it, and refuses a collection without one', () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const file of files.filter((each) => each < '0017')) apply(sqlite, file)
    sqlite.exec(`
      insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values ('ana', 'ana', 'ana@example.com', 1, 0, 0), ('ben', 'ben', 'ben@example.com', 1, 0, 0), ('cy', 'cy', 'cy@example.com', 1, 0, 0);
      insert into "history_default" ("userId", "days") values ('ana', 30), ('cy', 90);
      insert into "collection" ("id", "name", "personalOf", "createdAt", "historyDays") values
        ('ana-own', 'Private', 'ana', 1, null), ('ben-own', 'Private', 'ben', 2, null), ('cy-own', 'Private', 'cy', 3, 7),
        ('unset', 'Household', null, 4, null), ('set', 'Work', null, 5, 12);
      insert into "collection_member" ("collectionId", "userId", "role", "order") values ('ana-own', 'ana', 'editor', null), ('unset', 'ana', 'editor', 'a0'), ('unset', 'ben', 'reader', null), ('set', 'cy', 'editor', 'a1');
      insert into "collection_invite" ("collectionId", "email", "role", "createdAt") values ('unset', 'dee@example.com', 'editor', 5);
      insert into "collection_inviter" ("collectionId", "email", "userId", "invitedAt") values ('unset', 'dee@example.com', 'ana', 6);
      insert into "document" ("room", "collectionId", "createdBy", "bytes") values ('doc_a', 'ana-own', 'ana', 100), ('doc_b', 'unset', 'ben', 2048);
    `)
    const rows = (table: string) => sqlite.prepare(`select * from "${table}" order by 1, 2`).all()
    const tables = ['user', 'history_default', 'collection_member', 'collection_invite', 'collection_inviter', 'document']
    const before = Object.fromEntries(tables.map((table) => [table, rows(table)]))
    const schema = () => sqlite.prepare(`select "type", "name", "sql" from sqlite_master where "tbl_name" != 'collection' order by "name"`).all()
    const schemaBefore = schema()

    apply(sqlite, files.find((each) => each.startsWith('0017'))!)

    expect(sqlite.prepare(`select "id", "name", "personalOf", "createdAt", "historyDays" from "collection" order by "createdAt"`).all()).toEqual([
      { id: 'ana-own', name: 'Private', personalOf: 'ana', createdAt: 1, historyDays: 30 },
      { id: 'ben-own', name: 'Private', personalOf: 'ben', createdAt: 2, historyDays: DEFAULT_HISTORY_DAYS },
      { id: 'cy-own', name: 'Private', personalOf: 'cy', createdAt: 3, historyDays: 7 },
      { id: 'unset', name: 'Household', personalOf: null, createdAt: 4, historyDays: DEFAULT_HISTORY_DAYS },
      { id: 'set', name: 'Work', personalOf: null, createdAt: 5, historyDays: 12 },
    ])
    for (const table of tables) expect(rows(table)).toEqual(before[table])
    expect(schema()).toEqual(schemaBefore)
    expect(sqlite.prepare(`select "table", "from", "to", "on_delete" from pragma_foreign_key_list('collection')`).all()).toEqual([
      { table: 'user', from: 'personalOf', to: 'id', on_delete: 'CASCADE' },
    ])
    expect(sqlite.prepare(`pragma foreign_key_check`).all()).toEqual([])

    expect(() => sqlite.exec(`insert into "collection" ("id", "name", "createdAt") values ('bare', 'Bare', 6)`)).toThrow(/NOT NULL/)
    expect(() => sqlite.exec(`update "collection" set "historyDays" = null where "id" = 'set'`)).toThrow(/NOT NULL/)
    expect(() => sqlite.exec(`insert into "collection" ("id", "name", "personalOf", "createdAt", "historyDays") values ('again', 'Private', 'ana', 6, 1)`)).toThrow(/UNIQUE/)

    sqlite.exec(`delete from "collection" where "id" = 'unset'`)
    for (const table of ['collection_member', 'collection_invite', 'collection_inviter', 'document']) {
      expect(sqlite.prepare(`select count(*) as "n" from "${table}" where "collectionId" = 'unset'`).get()).toEqual({ n: 0 })
    }
    sqlite.exec(`delete from "user" where "id" = 'ana'`)
    expect(sqlite.prepare(`select count(*) as "n" from "collection" where "id" = 'ana-own'`).get()).toEqual({ n: 0 })
    expect(rows('document')).toEqual([])
  })
})

describe('the account names migration', () => {
  it('empties every name that is blank or is the account’s address, and leaves every other name alone', () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const file of files.filter((each) => each < '0018')) apply(sqlite, file)
    sqlite.exec(`
      insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values
        ('ana', 'Ana Lee', 'ana@example.com', 1, 0, 0),
        ('ben', 'ben@example.com', 'ben@example.com', 1, 0, 0),
        ('sam', '  Sam@Example.com ', 'sam@example.com', 1, 0, 0),
        ('cy', '   ', 'cy@example.com', 1, 0, 0),
        ('dee', '', 'dee@example.com', 1, 0, 0),
        ('eve', 'other@example.com', 'eve@example.com', 1, 0, 0),
        ('fay', 'fay', 'fay@example.com', 1, 0, 0);
    `)
    const schema = () => sqlite.prepare(`select "type", "name", "sql" from sqlite_master order by "name"`).all()
    const schemaBefore = schema()

    apply(sqlite, files.find((each) => each.startsWith('0018'))!)

    expect(sqlite.prepare(`select "id", "name", "email" from "user" order by "id"`).all()).toEqual([
      { id: 'ana', name: 'Ana Lee', email: 'ana@example.com' },
      { id: 'ben', name: '', email: 'ben@example.com' },
      { id: 'cy', name: '', email: 'cy@example.com' },
      { id: 'dee', name: '', email: 'dee@example.com' },
      { id: 'eve', name: 'other@example.com', email: 'eve@example.com' },
      { id: 'fay', name: 'fay', email: 'fay@example.com' },
      { id: 'sam', name: '', email: 'sam@example.com' },
    ])
    expect(schema()).toEqual(schemaBefore)
  })
})

describe('the invite ids migration', () => {
  it('gives every invite an id of its own, keeps every invite, inviter and cascade, and refuses an invite without one', () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const file of files.filter((each) => each < '0019')) apply(sqlite, file)
    sqlite.exec(`
      insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values ('ana', 'Ana', 'ana@example.com', 1, 0, 0), ('ben', 'Ben', 'ben@example.com', 1, 0, 0);
      insert into "collection" ("id", "name", "createdAt", "historyDays") values ('c', 'Household', 0, 30), ('d', 'Work', 0, 30);
      insert into "collection_member" ("collectionId", "userId", "role") values ('c', 'ana', 'editor'), ('c', 'ben', 'editor'), ('d', 'ana', 'editor');
      insert into "collection_invite" ("collectionId", "email", "role", "createdAt") values ('c', 'cy@example.com', 'editor', 5), ('c', 'dee@example.com', 'reader', 6), ('d', 'cy@example.com', 'reader', 7);
      insert into "collection_inviter" ("collectionId", "email", "userId", "invitedAt") values ('c', 'cy@example.com', 'ana', 5), ('c', 'cy@example.com', 'ben', 8), ('d', 'cy@example.com', 'ana', 7);
    `)
    const rows = (table: string) => sqlite.prepare(`select * from "${table}" order by 1, 2`).all()
    const inviters = rows('collection_inviter')
    const schema = () => sqlite.prepare(`select "type", "name", "sql" from sqlite_master where "tbl_name" != 'collection_invite' order by "name"`).all()
    const schemaBefore = schema()

    apply(sqlite, files.find((each) => each.startsWith('0019'))!)

    const invites = sqlite.prepare(`select "id", "collectionId", "email", "role", "createdAt" from "collection_invite" order by "createdAt"`).all() as { id: string }[]
    expect(invites.map(({ id: _id, ...rest }) => rest)).toEqual([
      { collectionId: 'c', email: 'cy@example.com', role: 'editor', createdAt: 5 },
      { collectionId: 'c', email: 'dee@example.com', role: 'reader', createdAt: 6 },
      { collectionId: 'd', email: 'cy@example.com', role: 'reader', createdAt: 7 },
    ])
    for (const invite of invites) expect(invite.id).toMatch(/^[0-9a-f]{32}$/)
    expect(new Set(invites.map((invite) => invite.id)).size).toBe(3)
    expect(rows('collection_inviter')).toEqual(inviters)
    expect(schema()).toEqual(schemaBefore)
    expect(sqlite.prepare(`select "name" from sqlite_master where "name" = 'collection_invite_email_idx'`).all()).toEqual([{ name: 'collection_invite_email_idx' }])
    expect(sqlite.prepare(`pragma foreign_key_check`).all()).toEqual([])

    expect(() => sqlite.exec(`insert into "collection_invite" ("collectionId", "email", "role", "createdAt") values ('c', 'eve@example.com', 'reader', 9)`)).toThrow(/NOT NULL/)
    expect(() => sqlite.exec(`insert into "collection_invite" values ('${invites[0]!.id}', 'd', 'eve@example.com', 'reader', 9)`)).toThrow(/UNIQUE/)
    expect(() => sqlite.exec(`insert into "collection_invite" values ('x', 'c', 'eve@example.com', 'owner', 9)`)).toThrow(/CHECK/)

    sqlite.exec(`delete from "collection_invite" where "collectionId" = 'c' and "email" = 'cy@example.com'`)
    expect(sqlite.prepare(`select "collectionId", "userId" from "collection_inviter"`).all()).toEqual([{ collectionId: 'd', userId: 'ana' }])
    sqlite.exec(`delete from "collection" where "id" = 'd'`)
    expect(sqlite.prepare(`select "email" from "collection_invite"`).all()).toEqual([{ email: 'dee@example.com' }])
    expect(sqlite.prepare(`select count(*) as "n" from "collection_inviter"`).get()).toEqual({ n: 0 })
  })
})

describe('the online changes migration', () => {
  it('adds the record of online changes, ordered by an id of its own, which goes with its collection and outlives the accounts it names', () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const file of files.filter((each) => each < '0020')) apply(sqlite, file)
    sqlite.exec(`
      insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values ('ana', 'Ana', 'ana@example.com', 1, 0, 0), ('ben', 'Ben', 'ben@example.com', 1, 0, 0);
      insert into "collection" ("id", "name", "createdAt", "historyDays") values ('c', 'Household', 0, 30), ('d', 'Work', 0, 30);
      insert into "collection_member" ("collectionId", "userId", "role") values ('c', 'ana', 'editor'), ('c', 'ben', 'reader'), ('d', 'ana', 'editor');
    `)
    const schema = () => sqlite.prepare(`select "type", "name", "sql" from sqlite_master where "tbl_name" not in ('online_change', 'sqlite_sequence') order by "name"`).all()
    const schemaBefore = schema()

    apply(sqlite, files.find((each) => each.startsWith('0020'))!)

    expect(schema()).toEqual(schemaBefore)
    sqlite.exec(`
      insert into "online_change" ("collectionId", "at", "writer", "op", "member") values ('c', 5, 'ana', 'make_collection', null), ('d', 5, 'ana', 'make_collection', null), ('c', 5, 'agent:ana', 'change_role', 'ben');
    `)
    expect(sqlite.prepare(`select "id", "collectionId", "held" from "online_change" order by "id"`).all()).toEqual([
      { id: 1, collectionId: 'c', held: '{}' },
      { id: 2, collectionId: 'd', held: '{}' },
      { id: 3, collectionId: 'c', held: '{}' },
    ])
    expect(() => sqlite.exec(`insert into "online_change" ("collectionId", "at", "writer", "op") values ('x', 5, 'ana', 'make_collection')`)).toThrow(/FOREIGN KEY/)
    expect(() => sqlite.exec(`insert into "online_change" ("collectionId", "at", "op") values ('c', 5, 'make_collection')`)).toThrow(/NOT NULL/)

    sqlite.exec(`delete from "user" where "id" = 'ben'`)
    expect(sqlite.prepare(`select "member" from "online_change" where "id" = 3`).get()).toEqual({ member: 'ben' })
    sqlite.exec(`delete from "collection" where "id" = 'c'`)
    expect(sqlite.prepare(`select "id" from "online_change"`).all()).toEqual([{ id: 2 }])
    sqlite.exec(`insert into "online_change" ("collectionId", "at", "writer", "op") values ('d', 6, 'ana', 'rename_collection')`)
    expect(sqlite.prepare(`select max("id") as "id" from "online_change"`).get()).toEqual({ id: 4 })
    expect(sqlite.prepare(`pragma foreign_key_check`).all()).toEqual([])
  })
})
