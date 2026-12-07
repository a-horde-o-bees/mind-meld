import { describe, expect, it } from 'vitest'
import { namesOf } from '../src/history-names'
import { addUser, migratedDatabase } from './d1'

describe('naming the authors of a history', () => {
  it('names each account once, an agent under the person it acted for, and leaves out anyone unknown', async () => {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    const names = await namesOf(db, [ana, `agent:${ben}`, ana, 'unknown'])
    expect(Object.keys(names).sort()).toEqual([ana, ben].sort())
    expect(names[ana]).toBeTruthy()
  })
})
