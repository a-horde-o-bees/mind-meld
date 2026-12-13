import { describe, expect, it } from 'vitest'
import { UNKNOWN_NAME, writerName } from '@mind-meld/core/lib/writers'
import { namesOf } from '../src/history-names'
import { addUser, migratedDatabase } from './d1'

describe('naming the writers of a history', () => {
  it('names each account once, an agent under the person it acted for, and leaves out anyone unknown', async () => {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const names = await namesOf(db, [ana, `agent:${ben}`, ana, 'unknown'])
    expect(Object.keys(names).sort()).toEqual([ana, ben].sort())
    expect(names[ana]).toBe('ana')
  })

  it('names an account that shares no collection with anyone, and never an account with no name by its address', async () => {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    const blank = await addUser(db, 'blank')
    await db.prepare(`update "user" set "name" = '' where "id" = ?`).bind(blank).run()
    const names = await namesOf(db, [ana, blank])
    expect(names).toEqual({ [ana]: 'ana', [blank]: '' })
    expect(writerName(blank, names)).toBe(UNKNOWN_NAME)
    expect(writerName(`agent:${blank}`, names)).toBe('An agent')
  })
})
