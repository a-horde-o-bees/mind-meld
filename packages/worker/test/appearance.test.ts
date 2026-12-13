import { describe, expect, it } from 'vitest'
import { DEFAULT_APPEARANCE, readAppearance, setAppearance } from '../src/appearance'
import { addUser, migratedDatabase } from './d1'

describe("an account's appearance", () => {
  it('is the default until the account chooses, and is then what it chose, for that account alone', async () => {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    const ben = await addUser(db, 'ben')
    expect(await readAppearance(db, ana)).toEqual(DEFAULT_APPEARANCE)
    expect(await setAppearance(db, ana, { diffMark: 'blue' })).toEqual({ diffMark: 'blue', palette: 'standard' })
    await setAppearance(db, ana, { diffMark: 'green' })
    expect(await readAppearance(db, ana)).toEqual({ diffMark: 'green', palette: 'standard' })
    expect(await readAppearance(db, ben)).toEqual(DEFAULT_APPEARANCE)
  })

  it('refuses a marking the app does not offer', async () => {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    await expect(setAppearance(db, ana, { diffMark: 'yellow' })).rejects.toThrow('Changes are marked one of')
    await expect(setAppearance(db, ana, {})).rejects.toThrow()
    expect(await readAppearance(db, ana)).toEqual(DEFAULT_APPEARANCE)
  })

  it('changes the palette and the marking each without disturbing the other', async () => {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    await setAppearance(db, ana, { diffMark: 'blue' })
    expect(await setAppearance(db, ana, { palette: 'safe' })).toEqual({ diffMark: 'blue', palette: 'safe' })
    expect(await setAppearance(db, ana, { diffMark: 'green' })).toEqual({ diffMark: 'green', palette: 'safe' })
    await expect(setAppearance(db, ana, { palette: 'neon' })).rejects.toThrow('The palette is one of')
    expect(await readAppearance(db, ana)).toEqual({ diffMark: 'green', palette: 'safe' })
  })

  it('reads a stored value that is not one the app offers as the default', async () => {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    await db.prepare(`insert into "appearance" ("userId", "diffMark") values (?, 'mauve')`).bind(ana).run()
    await db.prepare(`update "appearance" set "palette" = 'neon'`).run()
    expect(await readAppearance(db, ana)).toEqual(DEFAULT_APPEARANCE)
  })

  it('goes with the account when it is deleted', async () => {
    const db = migratedDatabase()
    const ana = await addUser(db, 'ana')
    await setAppearance(db, ana, { diffMark: 'blue' })
    await db.prepare(`delete from "user" where "id" = ?`).bind(ana).run()
    expect(await db.prepare(`select count(*) as "n" from "appearance"`).first<{ n: number }>()).toEqual({ n: 0 })
  })
})
